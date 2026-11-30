import { createHash, randomInt } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { nearbyGroupKey, deriveClientIp, withinWindow } from "./nearby.js";
import { issueIceServers, type IceConfig, type IceServerSet, stunIceServers } from "./iceServers.js";
import { AnonymousIceQuota } from "./iceQuota.js";

const uuid = z.string().uuid();
const roomCode = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{6}$/);
const alias = z.string().min(1).max(24).regex(/^[A-Za-z0-9 _-]+$/);
const signal = z.union([
  z.object({ kind: z.enum(["offer", "answer"]), sdp: z.string().max(24_000) }).strict(),
  z.object({ kind: z.literal("ice"), candidate: z.object({ candidate: z.string().max(4000), sdpMid: z.string().nullable().optional(), sdpMLineIndex: z.number().nullable().optional(), usernameFragment: z.string().nullable().optional() }).strict() }).strict(),
  z.object({ kind: z.literal("connect-request") }).strict(),
]);
const enable = z.object({ type: z.literal("nearby-enable"), peerId: uuid, alias, publicKey: z.string(), keyAlg: z.enum(["X25519", "P-256"]) }).strict();
const disable = z.object({ type: z.literal("nearby-disable") }).strict();
const relay = z.object({ type: z.literal("nearby-signal"), to: uuid, data: signal }).strict();
const createRoom = z.object({ type: z.literal("room-create") }).strict();
const joinRoom = z.object({ type: z.literal("room-join"), code: z.string().max(16) }).strict();
const leaveRoomMessage = z.object({ type: z.literal("room-leave") }).strict();
const lockRoom = z.object({ type: z.literal("room-lock"), locked: z.boolean() }).strict();
const refreshRoomIce = z.object({ type: z.literal("room-ice-refresh") }).strict();
const roomAlphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const normalizeCode = (input: string): string | null => { const value = input.toUpperCase().replace(/[ -]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1"); return roomCode.safeParse(value).success ? value : null; };
type Peer = { peerId: string; alias: string; fingerprint: string; keyAlg: "X25519" | "P-256" };
type State = { socket: WebSocket; ip: string; peer: Peer | null; group: string | null; roomCode: string | null; joinedAt: number; enableTimes: number[]; signalTimes: number[]; missedPongs: number };
type Room = { code: string; createdAt: number; expiresAt: number; creatorIp: string; hostPeerId: string; locked: boolean; members: Map<string, State>; timer: ReturnType<typeof setTimeout>; ice: IceServerSet; refreshes: number; refreshing: boolean; refreshTimer: ReturnType<typeof setTimeout> | null };

export type AnonymousNearbyConfig = { ALLOWED_ORIGIN: string; TRUST_PROXY_HOPS: number; NEARBY_SECRET: string; NEARBY_MAX_SOCKETS?: number; NEARBY_MAX_PAYLOAD_BYTES?: number; NEARBY_MAX_SOCKETS_PER_IP?: number; NEARBY_NEW_CONNECTIONS_PER_MINUTE?: number; NEARBY_GROUP_CAP?: number; NEARBY_ENABLES_PER_MINUTE?: number; NEARBY_SIGNALS_PER_MINUTE?: number; NEARBY_ENABLE_TIMEOUT_MS?: number; ICE_MODE?: IceConfig["ICE_MODE"]; ICE_STUN_URLS?: string; CLOUDFLARE_TURN_KEY_ID?: string | undefined; CLOUDFLARE_TURN_API_TOKEN?: string | undefined; TURN_URLS?: string; TURN_USERNAME?: string | undefined; TURN_CREDENTIAL?: string | undefined; NEARBY_ALLOW_STATIC_TURN?: boolean; NEARBY_TURN_DAILY_ISSUES?: number; ICE_FETCH?: typeof fetch };

/** In-memory anonymous relay. Deliberately imports no database, auth, or workspace modules. */
export function attachAnonymousNearby(server: Server, config: AnonymousNearbyConfig): { close: (done?: () => void) => void; counts: () => { sockets: number; enabled: number; groups: number } } {
  const maxSockets = config.NEARBY_MAX_SOCKETS ?? 2000;
  const maxPayload = config.NEARBY_MAX_PAYLOAD_BYTES ?? 32 * 1024;
  const maxSocketsPerIp = config.NEARBY_MAX_SOCKETS_PER_IP ?? 10;
  const newConnectionsPerMinute = config.NEARBY_NEW_CONNECTIONS_PER_MINUTE ?? 20;
  const groupCap = config.NEARBY_GROUP_CAP ?? 30;
  const enablesPerMinute = config.NEARBY_ENABLES_PER_MINUTE ?? 6;
  const signalsPerMinute = config.NEARBY_SIGNALS_PER_MINUTE ?? 120;
  const wss = new WebSocketServer({ noServer: true, maxPayload });
  const states = new Map<WebSocket, State>();
  const groups = new Map<string, Map<string, State>>();
  const newConnections = new Map<string, number[]>();
  const socketsPerIp = new Map<string, number>();
  const rooms = new Map<string, Room>();
  const roomCredentialQuota = new AnonymousIceQuota();
  const issueRoomIce = async (ip: string): Promise<IceServerSet> => {
    const iceConfig: IceConfig = { ICE_MODE: config.ICE_MODE ?? "disabled", ICE_STUN_URLS: config.ICE_STUN_URLS ?? "stun:stun.l.google.com:19302", TURN_URLS: config.TURN_URLS ?? "", ...(config.CLOUDFLARE_TURN_KEY_ID ? { CLOUDFLARE_TURN_KEY_ID: config.CLOUDFLARE_TURN_KEY_ID } : {}), ...(config.CLOUDFLARE_TURN_API_TOKEN ? { CLOUDFLARE_TURN_API_TOKEN: config.CLOUDFLARE_TURN_API_TOKEN } : {}), ...(config.TURN_USERNAME ? { TURN_USERNAME: config.TURN_USERNAME } : {}), ...(config.TURN_CREDENTIAL ? { TURN_CREDENTIAL: config.TURN_CREDENTIAL } : {}) };
    const stunOnly = (): IceServerSet => ({ iceServers: stunIceServers(iceConfig), ttlSeconds: 0, relayAvailable: false });
    if (iceConfig.ICE_MODE === "disabled") return stunOnly();
    if (iceConfig.ICE_MODE === "static") return config.NEARBY_ALLOW_STATIC_TURN ? issueIceServers(iceConfig) : stunOnly();
    const now = Date.now();
    if (!roomCredentialQuota.consume(ip, now, 20, config.NEARBY_TURN_DAILY_ISSUES ?? 500)) return stunOnly();
    try { return await issueIceServers(iceConfig, config.ICE_FETCH ?? fetch, 900); } catch { roomCredentialQuota.releaseDailyIssue(); return stunOnly(); }
  };
  const createTimes = new Map<string, number[]>(); const joinTimes = new Map<string, number[]>(); const failures = new Map<string, { count: number; blockedUntil: number }>();
  const validBase64 = (value: string): Uint8Array | null => {
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return null;
    return Uint8Array.from(Buffer.from(value, "base64"));
  };
  const send = (socket: WebSocket, value: unknown): void => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value)); };
  const sharedSources = (left: State, right: State): ("network" | "room")[] => [...(left.group && left.group === right.group ? ["network" as const] : []), ...(left.roomCode && left.roomCode === right.roomCode ? ["room" as const] : [])];
  const listings = (entries: Iterable<State>, recipient: State) => [...entries].filter((entry) => entry !== recipient && entry.peer).flatMap((entry) => { const sources = sharedSources(recipient, entry); return entry.peer && sources.length ? [{ ...entry.peer, sources }] : []; });
  const removeNetwork = (state: State): void => {
    if (state.group && state.peer) {
      const group = groups.get(state.group);
      group?.delete(state.peer.peerId);
      if (group) for (const other of group.values()) send(other.socket, { type: "nearby-peer-left", peerId: state.peer.peerId, source: "network" });
      if (!group?.size) groups.delete(state.group);
    }
    state.group = null;
  };
  const roomSnapshot = (room: Room, recipient: State): void => { send(recipient.socket, { type: "room-joined", peers: listings(room.members.values(), recipient), locked: room.locked, host: recipient.peer?.peerId === room.hostPeerId, expiresAt: room.expiresAt, iceServers: room.ice.iceServers, ttlSeconds: room.ice.ttlSeconds, relayAvailable: room.ice.relayAvailable }); };
  const deleteRoom = (room: Room, reason: string): void => { clearTimeout(room.timer); if (room.refreshTimer) clearTimeout(room.refreshTimer); rooms.delete(room.code); for (const member of room.members.values()) { member.roomCode = null; if (reason) send(member.socket, { type: "room-closed", reason }); } room.members.clear(); };
  const refreshIceForRoom = async (room: Room): Promise<void> => {
    if (room.refreshes >= 8 || room.refreshing || !rooms.has(room.code) || (config.ICE_MODE ?? "disabled") !== "provider") return;
    room.refreshing = true;
    room.refreshes += 1;
    try { room.ice = await issueRoomIce(room.creatorIp); } finally { room.refreshing = false; }
    if (!rooms.has(room.code)) return;
    for (const member of room.members.values()) send(member.socket, { type: "room-ice-refreshed", iceServers: room.ice.iceServers, ttlSeconds: room.ice.ttlSeconds, relayAvailable: room.ice.relayAvailable });
    if (room.ice.ttlSeconds > 0 && room.refreshes < 8) {
      room.refreshTimer = setTimeout(() => { void refreshIceForRoom(room); }, Math.max(30_000, (room.ice.ttlSeconds - 120) * 1000)); room.refreshTimer.unref();
    }
  };
  const leaveRoom = (state: State): void => {
    const room = state.roomCode ? rooms.get(state.roomCode) : undefined; if (!room || !state.peer) { state.roomCode = null; return; }
    const leavingPeerId = state.peer.peerId; room.members.delete(leavingPeerId); state.roomCode = null;
    for (const member of room.members.values()) send(member.socket, { type: "nearby-peer-left", peerId: leavingPeerId, source: "room" });
    if (!room.members.size) { deleteRoom(room, ""); return; }
    if (room.hostPeerId === leavingPeerId) { const next = [...room.members.values()].sort((a, b) => a.joinedAt - b.joinedAt)[0]; if (next?.peer) room.hostPeerId = next.peer.peerId; }
    for (const member of room.members.values()) roomSnapshot(room, member);
  };
  const remove = (state: State): void => {
    leaveRoom(state); removeNetwork(state); state.peer = null;
  };
  const release = (state: State): void => {
    remove(state); states.delete(state.socket);
    const count = Math.max(0, (socketsPerIp.get(state.ip) ?? 1) - 1);
    if (count) socketsPerIp.set(state.ip, count); else socketsPerIp.delete(state.ip);
  };
  server.on("upgrade", (request, socket, head) => {
    if (request.url !== "/ws/nearby" || request.headers.origin !== config.ALLOWED_ORIGIN) {
      if (request.url === "/ws/nearby") { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); socket.destroy(); }
      return;
    }
    const ip = deriveClientIp(request.headers["x-forwarded-for"], request.socket.remoteAddress, config.TRUST_PROXY_HOPS);
    const ipCount = socketsPerIp.get(ip) ?? 0;
    const times = withinWindow(newConnections.get(ip) ?? [], Date.now(), 60_000);
    if (ipCount >= maxSocketsPerIp || times.length >= newConnectionsPerMinute) { socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n"); socket.destroy(); return; }
    newConnections.set(ip, [...times, Date.now()]); socketsPerIp.set(ip, ipCount + 1);
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request, ip));
  });
  wss.on("connection", (socket: WebSocket, _request: IncomingMessage, ip: string) => {
    const state: State = { socket, ip, peer: null, group: null, roomCode: null, joinedAt: Date.now(), enableTimes: [], signalTimes: [], missedPongs: 0 };
    states.set(socket, state);
    socket.on("pong", () => { state.missedPongs = 0; });
    if (states.size > maxSockets) { socket.close(4425, "Nearby global capacity reached (NEARBY_MAX_SOCKETS)"); return; }
    const authTimer = setTimeout(() => { if (!state.peer) socket.close(4408, "Nearby enable timeout"); }, config.NEARBY_ENABLE_TIMEOUT_MS ?? 15_000);
    socket.on("message", (data, isBinary) => {
      if (isBinary) { socket.close(1003, "Text messages required"); return; }
      let value: unknown; try { value = JSON.parse(data.toString()); } catch { socket.close(1007, "Invalid JSON"); return; }
      if (Buffer.byteLength(data.toString()) > maxPayload) { socket.close(1009, "Payload too large"); return; }
      const enabled = enable.safeParse(value);
      if (enabled.success) {
        state.enableTimes = withinWindow(state.enableTimes, Date.now(), 60_000);
        if (state.enableTimes.length >= enablesPerMinute) { send(socket, { type: "error", code: "RATE_LIMITED", message: "Nearby enable limit reached" }); return; }
        if (state.peer) { send(socket, { type: "error", code: "NOT_ENABLED", message: "Nearby already enabled" }); return; }
        state.enableTimes.push(Date.now());
        const raw = validBase64(enabled.data.publicKey);
        if (!raw || (enabled.data.keyAlg === "X25519" ? raw.length !== 32 : raw.length !== 65 || raw[0] !== 4)) { send(socket, { type: "error", code: "INVALID_KEY", message: "Invalid public key" }); return; }
        const fingerprint = createHash("sha256").update(raw).digest("hex");
        const key = nearbyGroupKey(config.NEARBY_SECRET, ip);
        let group = groups.get(key); if (!group) { group = new Map(); groups.set(key, group); }
        if (group.has(enabled.data.peerId)) { send(socket, { type: "error", code: "DUPLICATE_PEER", message: "Nearby peer ID is already in use" }); return; }
        if (group.size >= groupCap) { send(socket, { type: "error", code: "GROUP_FULL", message: "Nearby group is full" }); return; }
        const peer: Peer = { peerId: enabled.data.peerId, alias: enabled.data.alias, fingerprint, keyAlg: enabled.data.keyAlg };
        state.peer = peer; state.group = key; group.set(peer.peerId, state); clearTimeout(authTimer);
        const networkPeers = listings(group.values(), state);
        send(socket, { type: "nearby-peers", peers: networkPeers });
        send(socket, { type: "nearby-group-info", groupId: key.slice(0, 6) });
        for (const other of group.values()) if (other !== state) send(other.socket, { type: "nearby-peer-joined", peer, source: "network" });
        return;
      }
      if (value && typeof value === "object" && "type" in value && value.type === "nearby-enable") { send(socket, { type: "error", code: "INVALID_MESSAGE", message: "Nearby enable message is invalid" }); return; }
      if (disable.safeParse(value).success) {
        state.enableTimes = withinWindow(state.enableTimes, Date.now(), 60_000);
        if (state.enableTimes.length >= enablesPerMinute) { send(socket, { type: "error", code: "RATE_LIMITED", message: "Nearby enable limit reached" }); return; }
        state.enableTimes.push(Date.now()); remove(state); return;
      }
      if (createRoom.safeParse(value).success) {
        if (!state.peer) { send(socket, { type: "error", code: "NOT_ENABLED", message: "Enable Nearby first" }); return; }
        if (state.roomCode) { send(socket, { type: "error", code: "ROOM_EXISTS", message: "Leave the current room first" }); return; }
        const times = withinWindow(createTimes.get(ip) ?? [], Date.now(), 60_000);
        if (times.length >= 5) { send(socket, { type: "error", code: "RATE_LIMITED", message: "Room create limit reached" }); return; }
        if ([...rooms.values()].filter((room) => room.creatorIp === ip).length >= 3) { send(socket, { type: "error", code: "ROOM_LIMIT", message: "Room limit reached" }); return; }
        createTimes.set(ip, [...times, Date.now()]);
        let code = ""; do { code = Array.from({ length: 6 }, () => roomAlphabet[randomInt(roomAlphabet.length)]).join(""); } while (rooms.has(code));
        const createdAt = Date.now(); const baseIce: IceServerSet = { iceServers: stunIceServers({ ICE_STUN_URLS: config.ICE_STUN_URLS ?? "stun:stun.l.google.com:19302" }), ttlSeconds: 0, relayAvailable: false }; const room: Room = { code, createdAt, expiresAt: createdAt + 2 * 60 * 60_000, creatorIp: ip, hostPeerId: state.peer.peerId, locked: false, members: new Map([[state.peer.peerId, state]]), timer: setTimeout(() => deleteRoom(room, "This room has expired"), 2 * 60 * 60_000), ice: baseIce, refreshes: 0, refreshing: false, refreshTimer: null };
        room.timer.unref(); rooms.set(code, room); state.roomCode = code; state.joinedAt = createdAt;
        send(socket, { type: "room-created", code, expiresAt: room.expiresAt }); roomSnapshot(room, state);
        void issueRoomIce(ip).then((ice) => { if (!rooms.has(room.code)) return; room.ice = ice; for (const member of room.members.values()) send(member.socket, { type: "room-ice-refreshed", iceServers: ice.iceServers, ttlSeconds: ice.ttlSeconds, relayAvailable: ice.relayAvailable }); if (ice.ttlSeconds > 0 && ice.relayAvailable) { room.refreshTimer = setTimeout(() => { void refreshIceForRoom(room); }, Math.max(30_000, (ice.ttlSeconds - 120) * 1000)); room.refreshTimer.unref(); } }); return;
      }
      const joining = joinRoom.safeParse(value);
      if (joining.success) {
        if (!state.peer) { send(socket, { type: "error", code: "NOT_ENABLED", message: "Enable Nearby first" }); return; }
        const now = Date.now(); const failed = failures.get(ip);
        if (failed && failed.blockedUntil > now) { send(socket, { type: "error", code: "RATE_LIMITED", message: "Room join limit reached" }); return; }
        const times = withinWindow(joinTimes.get(ip) ?? [], now, 60_000);
        if (times.length >= 10) { send(socket, { type: "error", code: "RATE_LIMITED", message: "Room join limit reached" }); return; }
        joinTimes.set(ip, [...times, now]);
        const code = normalizeCode(joining.data.code); const room = code ? rooms.get(code) : undefined;
        if (!room || room.expiresAt <= now || room.locked || room.members.size >= 8 || state.roomCode || room.members.has(state.peer.peerId)) {
          const nextCount = (failed?.count ?? 0) + 1; failures.set(ip, { count: nextCount >= 5 ? 0 : nextCount, blockedUntil: nextCount >= 5 ? now + 5 * 60_000 : 0 });
          send(socket, { type: "error", code: "ROOM_NOT_FOUND", message: "That code doesn't match an open room" }); return;
        }
        failures.delete(ip); const previousMembers = [...room.members.values()]; state.roomCode = room.code; state.joinedAt = now; room.members.set(state.peer.peerId, state);
        roomSnapshot(room, state);
        for (const member of previousMembers) { send(member.socket, { type: "nearby-peer-joined", peer: state.peer, source: "room" }); send(member.socket, { type: "nearby-room-notification", alias: state.peer.alias }); roomSnapshot(room, member); }
        return;
      }
      if (leaveRoomMessage.safeParse(value).success) { leaveRoom(state); return; }
      if (refreshRoomIce.safeParse(value).success) { const room = state.roomCode ? rooms.get(state.roomCode) : undefined; if (room) void refreshIceForRoom(room); return; }
      const locking = lockRoom.safeParse(value);
      if (locking.success) {
        const room = state.roomCode ? rooms.get(state.roomCode) : undefined;
        if (!room || !state.peer || room.hostPeerId !== state.peer.peerId) { send(socket, { type: "error", code: "FORBIDDEN", message: "Only the room host can change the lock" }); return; }
        room.locked = locking.data.locked; for (const member of room.members.values()) send(member.socket, { type: "room-locked", locked: room.locked }); return;
      }
      const signaled = relay.safeParse(value);
      if (signaled.success) {
        state.signalTimes = withinWindow(state.signalTimes, Date.now(), 60_000);
        if (state.signalTimes.length >= signalsPerMinute) { send(socket, { type: "error", code: "RATE_LIMITED", message: "Nearby signal limit reached" }); return; }
        state.signalTimes.push(Date.now());
        const networkTarget = state.group ? groups.get(state.group)?.get(signaled.data.to) : undefined;
        const roomTarget = state.roomCode ? rooms.get(state.roomCode)?.members.get(signaled.data.to) : undefined;
        const target = networkTarget ?? roomTarget;
        if (state.peer && target?.peer) send(target.socket, { type: "nearby-signal", from: state.peer.peerId, data: signaled.data.data });
      }
    });
    socket.on("close", () => { clearTimeout(authTimer); release(state); });
    socket.on("error", () => { clearTimeout(authTimer); release(state); });
  });
  const heartbeat = setInterval(() => { for (const socket of wss.clients) { const state = states.get(socket); if (!state || socket.readyState !== WebSocket.OPEN) continue; if (state.missedPongs >= 2) { socket.terminate(); continue; } state.missedPongs += 1; socket.ping(); } }, 20_000);
  heartbeat.unref();
  return { close: (done) => { clearInterval(heartbeat); for (const socket of wss.clients) socket.close(1001, "Server shutting down"); wss.close(done); }, counts: () => ({ sockets: states.size, enabled: [...states.values()].filter((state) => state.peer !== null).length, groups: groups.size }) };
}
