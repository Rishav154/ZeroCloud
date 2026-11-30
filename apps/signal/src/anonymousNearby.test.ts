import { createServer } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { attachAnonymousNearby } from "./anonymousNearby.js";

vi.mock("./db/pool.js", () => { throw new Error("Anonymous Nearby must never load database code"); });

const config = { ALLOWED_ORIGIN: "http://localhost:3000", TRUST_PROXY_HOPS: 0, NEARBY_SECRET: "x".repeat(32), NEARBY_MAX_SOCKETS: 20 };
let closeCurrent: (() => Promise<void>) | null = null;
afterEach(async () => { if (closeCurrent) await closeCurrent(); closeCurrent = null; });

describe("anonymous Nearby endpoint", () => {
  it("merges network and room presence sources and removes only the departed source", async () => {
    const server = createServer();
    const nearby = attachAnonymousNearby(server, { ...config, TRUST_PROXY_HOPS: 1, ICE_MODE: "static", ICE_STUN_URLS: "stun:stun.example.test", TURN_URLS: "turn:turn.example.test", TURN_USERNAME: "private-user", TURN_CREDENTIAL: "private-password" });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Missing test address");
    closeCurrent = async () => { await new Promise<void>((resolve) => nearby.close(resolve)); await new Promise<void>((resolve) => server.close(() => resolve())); };
    const url = `ws://127.0.0.1:${address.port}/ws/nearby`;
    const connect = async (peerId: string, name: string, ip = "198.51.100.1") => {
      const socket = new WebSocket(url, { origin: config.ALLOWED_ORIGIN, headers: { "x-forwarded-for": ip } }); const received: Record<string, unknown>[] = [];
      socket.on("message", (message) => received.push(JSON.parse(message.toString()) as Record<string, unknown>));
      await new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
      socket.send(JSON.stringify({ type: "nearby-enable", peerId, alias: name, publicKey: Buffer.alloc(32, peerId.endsWith("1") ? 7 : 8).toString("base64"), keyAlg: "X25519" }));
      await new Promise((resolve) => setTimeout(resolve, 25));
      return { socket, received };
    };
    const wait = async (received: Record<string, unknown>[], type: string): Promise<Record<string, unknown>> => {
      for (let attempt = 0; attempt < 40; attempt += 1) { const found = received.find((value) => value.type === type); if (found) return found; await new Promise((resolve) => setTimeout(resolve, 10)); }
      throw new Error(`Timed out waiting for ${type}`);
    };
    const a = await connect("00000000-0000-4000-8000-000000000001", "First");
    a.socket.send(JSON.stringify({ type: "room-create" }));
    const created = await wait(a.received, "room-created");
    const b = await connect("00000000-0000-4000-8000-000000000002", "Second");
    b.socket.send(JSON.stringify({ type: "room-join", code: "WRONG0" }));
    const wrongCodeError = await wait(b.received, "error");
    expect(wrongCodeError).toEqual({ type: "error", code: "ROOM_NOT_FOUND", message: "That code doesn't match an open room" });
    b.socket.send(JSON.stringify({ type: "room-join", code: created.code }));
    const joined = await wait(b.received, "room-joined");
    expect(joined).toMatchObject({ relayAvailable: false, ttlSeconds: 0, iceServers: [{ urls: "stun:stun.example.test" }] });
    expect(JSON.stringify(joined)).not.toContain("private-password");
    expect(joined.peers).toEqual([expect.objectContaining({ peerId: "00000000-0000-4000-8000-000000000001", sources: ["network", "room"] })]);
    a.socket.send(JSON.stringify({ type: "room-lock", locked: true }));
    const c = await connect("00000000-0000-4000-8000-000000000003", "Third");
    c.socket.send(JSON.stringify({ type: "room-join", code: "WRONG0" }));
    const wrongCodeError2 = await wait(c.received, "error");
    expect(wrongCodeError2).toEqual(wrongCodeError);
    c.socket.send(JSON.stringify({ type: "room-join", code: created.code }));
    const lockedError = await wait(c.received, "error");
    expect(lockedError).toEqual(wrongCodeError2);
    a.socket.send(JSON.stringify({ type: "room-lock", locked: false }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    c.socket.send(JSON.stringify({ type: "room-join", code: created.code }));
    await wait(c.received, "room-joined");
    a.socket.close();
    for (let attempt = 0; attempt < 40; attempt += 1) { if (b.received.some((value) => value.type === "room-joined" && value.host === true)) break; await new Promise((resolve) => setTimeout(resolve, 10)); }
    expect(b.received.some((value) => value.type === "room-joined" && value.host === true)).toBe(true);
    const extraMembers = [];
    for (let index = 4; index <= 9; index += 1) {
      const member = await connect(`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, `Member ${index}`, `198.51.100.${index}`);
      member.socket.send(JSON.stringify({ type: "room-join", code: created.code }));
      await wait(member.received, "room-joined");
      extraMembers.push(member);
    }
    const ninth = await connect("00000000-0000-4000-8000-000000000010", "Ninth", "198.51.100.10");
    ninth.socket.send(JSON.stringify({ type: "room-join", code: created.code }));
    expect(await wait(ninth.received, "error")).toEqual(wrongCodeError);
    b.socket.send(JSON.stringify({ type: "room-leave" }));
    let departed: Record<string, unknown> | undefined;
    for (let attempt = 0; attempt < 40; attempt += 1) { departed = c.received.find((value) => value.type === "nearby-peer-left" && value.peerId === "00000000-0000-4000-8000-000000000002"); if (departed) break; await new Promise((resolve) => setTimeout(resolve, 10)); }
    if (!departed) throw new Error("Timed out waiting for the room source to leave");
    expect(departed).toEqual({ type: "nearby-peer-left", peerId: "00000000-0000-4000-8000-000000000002", source: "room" });
    b.socket.close();
    c.socket.send(JSON.stringify({ type: "room-leave" }));
    for (const member of extraMembers) member.socket.send(JSON.stringify({ type: "room-leave" }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    const previousErrorCount = c.received.filter((value) => value.type === "error").length;
    c.socket.send(JSON.stringify({ type: "room-join", code: created.code }));
    for (let attempt = 0; attempt < 40 && c.received.filter((value) => value.type === "error").length === previousErrorCount; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    const closedRoomError = c.received.filter((value) => value.type === "error")[previousErrorCount];
    expect(closedRoomError).toEqual(wrongCodeError);
    for (let index = 0; index < 4; index += 1) {
      const errorCount = c.received.filter((value) => value.type === "error").length;
      c.socket.send(JSON.stringify({ type: "room-join", code: "WRONG0" }));
      for (let attempt = 0; attempt < 40 && c.received.filter((value) => value.type === "error").length === errorCount; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
      expect(c.received.filter((value) => value.type === "error")[errorCount]).toEqual(wrongCodeError);
    }
    const errorCount = c.received.filter((value) => value.type === "error").length;
    c.socket.send(JSON.stringify({ type: "room-join", code: "WRONG0" }));
    for (let attempt = 0; attempt < 40 && c.received.filter((value) => value.type === "error").length === errorCount; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(c.received.filter((value) => value.type === "error")[errorCount]).toMatchObject({ type: "error", code: "RATE_LIMITED" });
    expect(nearby.counts().enabled).toBe(8);
    c.socket.close(); ninth.socket.close(); for (const member of extraMembers) member.socket.close();
  });

  it("delivers cached provider ICE only to room members and refreshes the room cache", async () => {
    const server = createServer();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ iceServers: [{ urls: ["turn:turn.example.test:3478"], username: "short-lived", credential: "room-secret" }] }), { status: 201 }));
    const nearby = attachAnonymousNearby(server, { ...config, TRUST_PROXY_HOPS: 1, ICE_MODE: "provider", ICE_STUN_URLS: "stun:stun.example.test", CLOUDFLARE_TURN_KEY_ID: "key", CLOUDFLARE_TURN_API_TOKEN: "server-token", ICE_FETCH: fetcher });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Missing test address");
    closeCurrent = async () => { await new Promise<void>((resolve) => nearby.close(resolve)); await new Promise<void>((resolve) => server.close(() => resolve())); };
    const url = `ws://127.0.0.1:${address.port}/ws/nearby`;
    const connect = async (peerId: string, ip: string) => {
      const socket = new WebSocket(url, { origin: config.ALLOWED_ORIGIN, headers: { "x-forwarded-for": ip } }); const received: Record<string, unknown>[] = [];
      socket.on("message", (message) => received.push(JSON.parse(message.toString()) as Record<string, unknown>));
      await new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
      socket.send(JSON.stringify({ type: "nearby-enable", peerId, alias: "Room peer", publicKey: Buffer.alloc(32, 7).toString("base64"), keyAlg: "X25519" }));
      await new Promise((resolve) => setTimeout(resolve, 20)); return { socket, received };
    };
    const wait = async (received: Record<string, unknown>[], type: string) => { for (let attempt = 0; attempt < 60; attempt += 1) { const found = received.find((value) => value.type === type); if (found) return found; await new Promise((resolve) => setTimeout(resolve, 10)); } throw new Error(`Timed out waiting for ${type}`); };
    const host = await connect("00000000-0000-4000-8000-000000000021", "198.51.100.21");
    const outside = await connect("00000000-0000-4000-8000-000000000022", "198.51.100.22");
    host.socket.send(JSON.stringify({ type: "room-create" }));
    const created = await wait(host.received, "room-created");
    const issued = await wait(host.received, "room-ice-refreshed");
    expect(issued).toMatchObject({ relayAvailable: true, ttlSeconds: 900, iceServers: [{ urls: "stun:stun.example.test" }, { urls: ["turn:turn.example.test:3478"], username: "short-lived", credential: "room-secret" }] });
    const member = await connect("00000000-0000-4000-8000-000000000023", "198.51.100.23");
    member.socket.send(JSON.stringify({ type: "room-join", code: String(created.code) }));
    const joined = await wait(member.received, "room-joined");
    expect(joined).toMatchObject({ relayAvailable: true, iceServers: [{ urls: "stun:stun.example.test" }, { credential: "room-secret" }] });
    expect(outside.received.some((value) => value.type === "room-ice-refreshed" || value.type === "room-joined")).toBe(false);
    for (let count = 2; count <= 9; count += 1) {
      host.socket.send(JSON.stringify({ type: "room-ice-refresh" }));
      for (let attempt = 0; attempt < 60 && host.received.filter((value) => value.type === "room-ice-refreshed").length < count; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(host.received.filter((value) => value.type === "room-ice-refreshed")).toHaveLength(9);
    expect(fetcher).toHaveBeenCalledTimes(9);
    host.socket.send(JSON.stringify({ type: "room-ice-refresh" }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(host.received.filter((value) => value.type === "room-ice-refreshed")).toHaveLength(9);
    host.socket.close(); outside.socket.close(); member.socket.close();
  });

  it("excludes itself from its peer list and drops workspace messages", async () => {
    const server = createServer();
    const nearby = attachAnonymousNearby(server, config);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Missing test address");
    closeCurrent = async () => { await new Promise<void>((resolve) => nearby.close(resolve)); await new Promise<void>((resolve) => server.close(() => resolve())); };
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws/nearby`, { origin: config.ALLOWED_ORIGIN });
    const received: unknown[] = [];
    socket.on("message", (message) => received.push(JSON.parse(message.toString()) as unknown));
    await new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    const publicKey = new Uint8Array(32).fill(7);
    socket.send(JSON.stringify({ type: "nearby-enable", peerId: "00000000-0000-4000-8000-000000000001", alias: "Amber Acorn", publicKey: Buffer.from(publicKey).toString("base64"), keyAlg: "X25519" }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(received).toContainEqual({ type: "nearby-peers", peers: [] });
    socket.send(JSON.stringify({ type: "join", workspaceId: "00000000-0000-4000-8000-000000000002", peerId: "00000000-0000-4000-8000-000000000003" }));
    socket.send(JSON.stringify({ type: "sync", workspaceId: "00000000-0000-4000-8000-000000000002" }));
    socket.send(JSON.stringify({ type: "auth", token: "invalid" }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(nearby.counts()).toEqual({ sockets: 1, enabled: 1, groups: 1 });
    expect(received.some((value) => JSON.stringify(value).includes("workspace"))).toBe(false);
    socket.close();
  });

  it("rejects malformed public keys and unknown algorithms", async () => {
    const server = createServer();
    const nearby = attachAnonymousNearby(server, config);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Missing test address");
    closeCurrent = async () => { await new Promise<void>((resolve) => nearby.close(resolve)); await new Promise<void>((resolve) => server.close(() => resolve())); };
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws/nearby`, { origin: config.ALLOWED_ORIGIN });
    const messages: unknown[] = []; socket.on("message", (message) => messages.push(JSON.parse(message.toString()) as unknown));
    await new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    socket.send(JSON.stringify({ type: "nearby-enable", peerId: "00000000-0000-4000-8000-000000000001", alias: "Bad", publicKey: Buffer.alloc(31).toString("base64"), keyAlg: "X25519" }));
    socket.send(JSON.stringify({ type: "nearby-enable", peerId: "00000000-0000-4000-8000-000000000002", alias: "Bad", publicKey: Buffer.concat([Buffer.from([3]), Buffer.alloc(64)]).toString("base64"), keyAlg: "P-256" }));
    socket.send(JSON.stringify({ type: "nearby-enable", peerId: "00000000-0000-4000-8000-000000000003", alias: "Bad", publicKey: "%%%", keyAlg: "X25519" }));
    socket.send(JSON.stringify({ type: "nearby-enable", peerId: "00000000-0000-4000-8000-000000000004", alias: "Bad", publicKey: Buffer.alloc(32).toString("base64"), keyAlg: "unknown" }));
    socket.send(JSON.stringify({ type: "nearby-enable", peerId: "00000000-0000-4000-8000-000000000005", alias: "Bad", publicKey: Buffer.alloc(32).toString("base64"), keyAlg: "X25519", fingerprint: "0".repeat(64) }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(messages.filter((message) => JSON.stringify(message).includes("Invalid public key"))).toHaveLength(3);
    expect(messages.filter((message) => JSON.stringify(message).includes("Nearby enable message is invalid"))).toHaveLength(2);
    expect(nearby.counts().enabled).toBe(0);
    socket.close();
  });
});
