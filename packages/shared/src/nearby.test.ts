import { describe, expect, it } from "vitest";
import { connectRequestSchema, nearbyControlPayloadSchema, nearbyPeerJoinedSchema, nearbyPeerLeftSchema, nearbyPeerListingSchema, nearbyRoomJoinSchema, nearbyRelaySchema, nearbyRoomJoinedSchema, nearbyRoomIceRefreshSchema, normalizeNearbyRoomCode } from "./index.js";

describe("nearby signaling schemas", () => {
  it("accepts a fieldless connect request and rejects extensions", () => {
    expect(connectRequestSchema.safeParse({ kind: "connect-request" }).success).toBe(true);
    expect(connectRequestSchema.safeParse({ kind: "connect-request", fingerprint: "secret" }).success).toBe(false);
  });
  it("accepts connect requests as nearby signal payloads", () => {
    expect(nearbyRelaySchema.safeParse({ type: "nearby-signal", to: "00000000-0000-4000-8000-000000000001", data: { kind: "connect-request" } }).success).toBe(true);
  });
  it("rejects extra fields in file and invite controls", () => {
    expect(nearbyControlPayloadSchema.safeParse({ type: "nearby-file-accept", transferId: 1, extra: true }).success).toBe(false);
    expect(nearbyControlPayloadSchema.safeParse({ type: "workspace-invite", inviteId: "00000000-0000-4000-8000-000000000001", secret: "a".repeat(43), workspaceName: "Private", role: "editor", expiresAt: new Date().toISOString(), extra: true }).success).toBe(false);
  });
  it("normalizes room codes and validates strict source events", () => {
    expect(normalizeNearbyRoomCode("k7q-2mx")).toBe("K7Q2MX");
    expect(normalizeNearbyRoomCode("o1l 2mx")).toBe("0112MX");
    expect(normalizeNearbyRoomCode("K7Q 2M! ")).toBeNull();
    expect(nearbyRoomJoinSchema.safeParse({ type: "room-join", code: "K7Q 2MX" }).success).toBe(true);
    expect(nearbyRoomJoinSchema.safeParse({ type: "room-join", code: "K7Q2MX", extra: true }).success).toBe(false);
    const peer = { peerId: "00000000-0000-4000-8000-000000000001", alias: "Test", fingerprint: "a".repeat(64), keyAlg: "X25519" };
    expect(nearbyPeerListingSchema.safeParse({ ...peer, sources: ["network", "room"] }).success).toBe(true);
    expect(nearbyPeerJoinedSchema.safeParse({ type: "nearby-peer-joined", peer, source: "room" }).success).toBe(true);
    expect(nearbyPeerLeftSchema.safeParse({ type: "nearby-peer-left", peerId: peer.peerId, source: "network" }).success).toBe(true);
  });
  it("keeps room ICE refresh as a strict signalling message", () => {
    expect(nearbyRoomIceRefreshSchema.safeParse({ type: "room-ice-refresh" }).success).toBe(true);
    expect(nearbyRoomIceRefreshSchema.safeParse({ type: "room-ice-refresh", token: "secret" }).success).toBe(false);
    expect(nearbyRoomJoinedSchema.safeParse({ type: "room-joined", peers: [], locked: false, host: true, expiresAt: 1, iceServers: [{ urls: "stun:stun.example.test" }], ttlSeconds: 0, relayAvailable: false }).success).toBe(true);
  });
});
