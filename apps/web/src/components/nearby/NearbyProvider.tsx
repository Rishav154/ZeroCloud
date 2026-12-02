"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { normalizeNearbyRoomCode, parseServerMessage, type NearbyControlPayload, type ServerSignalMessage } from "@zerocloud/shared";
import { useAnonymousNearbySocket } from "../../hooks/use-anonymous-nearby-socket";
import { useAuthStore } from "../../lib/auth/session";
import { loadVerifiedFingerprints, subscribeVerifiedPeersChanged, type StoredIdentity } from "../../lib/identity/identityStore";
import { getAnonymousIdentity } from "../../lib/nearby/anonymousIdentityStore";
import { loadAlias } from "../../lib/nearby/aliases";
import { NearbyManager } from "../../lib/nearby/NearbyManager";
import { useNearbyStore } from "../../lib/nearby/nearby-store";
import { publicConfig } from "../../lib/config";
import { acceptInvite, createNearbyWorkspaceInvite, fetchInvite, revokeWorkspaceInvite, type WorkspaceView } from "../../lib/workspaces/api";
import { loadBlockedFingerprints, saveBlockedFingerprints } from "../../lib/nearby/blockList";
import { useVaultAccess } from "../auth/VaultAccessProvider";

type NearbyContextValue = { identity: StoredIdentity | null; connect: (peerId: string) => void; enable: (alias: string) => boolean; disable: () => void; sendFile: (peerId: string, file: File) => boolean; sendText: (peerId: string, text: string) => boolean; acceptOffer: (peerId: string, transferId: number) => void; declineOffer: (peerId: string, transferId: number, block?: boolean) => void; cancelFile: (peerId: string, transferId: number) => void; createRoom: () => void; joinRoom: (input: string) => boolean; leaveRoom: () => void; lockRoom: (locked: boolean) => void; sendInvite: (peerId: string, workspace: WorkspaceView, role: "editor" | "viewer", expiresIn: "1h" | "24h") => Promise<void>; acceptInvite: (inviteId: string) => Promise<string | null>; declineInvite: (inviteId: string) => void; block: (fingerprint: string) => void; unblock: (fingerprint: string) => void };
const NearbyContext = createContext<NearbyContextValue | null>(null);

export function NearbyProvider({ children }: Readonly<{ children: React.ReactNode }>) {
  const { accessToken, user, hydrate } = useAuthStore();
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;
  const { ensureVaultAccess } = useVaultAccess();
  const nearbyEnabled = useNearbyStore((state) => state.enabled);
  const [identity, setIdentity] = useState<StoredIdentity | null>(null);
  const [pendingAlias, setPendingAlias] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const visibleAliasRef = useRef<string | null>(null);
  const defaultNearbyStarted = useRef(false);
  const roomCodeRef = useRef<string | null>(null);
  const roomToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const roomIceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const managerRef = useRef<NearbyManager | null>(null);
  const sendRef = useRef<((message: unknown) => boolean) | null>(null);
  const pendingSecretsRef = useRef(new Map<string, Extract<NearbyControlPayload, { type: "workspace-invite" }>>());
  const pendingRedeemRef = useRef<string | null>(null);
  const nearbyReadyRef = useRef(false);
  const queuedRoomActionRef = useRef<{ type: "create" } | { type: "join"; code: string } | null>(null);
  const previousTokenRef = useRef<string | null>(null);
  const expiryTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const verifiedRef = useRef<Set<string>>(new Set());
  const blockedRef = useRef<Set<string>>(new Set());
  const declineInviteRef = useRef<(inviteId: string) => void>(() => {});
  useEffect(() => { hydrate(); }, [hydrate]);
  useEffect(() => {
    if (previousTokenRef.current && !accessToken) {
      pendingRedeemRef.current = null; pendingSecretsRef.current.clear();
      for (const timer of expiryTimersRef.current.values()) clearTimeout(timer);
      expiryTimersRef.current.clear(); useNearbyStore.getState().reset();
    }
    previousTokenRef.current = accessToken;
  }, [accessToken]);
  useEffect(() => { void getAnonymousIdentity().then(setIdentity); }, []);
  useEffect(() => { blockedRef.current = loadBlockedFingerprints(); useNearbyStore.getState().setBlocked([...blockedRef.current]); }, []);
  useEffect(() => {
    let active = true;
    const refresh = (): void => { void loadVerifiedFingerprints().then((items) => {
      if (!active) return;
      verifiedRef.current = items;
      const store = useNearbyStore.getState();
      for (const invite of store.inviteCards) store.setInviteCard({ ...invite, verified: items.has(invite.fingerprint) });
    }).catch(() => undefined); };
    refresh();
    const unsubscribe = subscribeVerifiedPeersChanged(refresh);
    return () => { active = false; unsubscribe(); };
  }, []);

  const onMessage = useCallback((message: ServerSignalMessage) => {
    const manager = managerRef.current;
    const store = useNearbyStore.getState();
    const isSelf = (peer: { peerId: string; fingerprint: string }): boolean => peer.peerId === manager?.localPeerId || peer.fingerprint === identity?.fingerprint;
    if (message.type === "nearby-peers") {
      const peers = message.peers.filter((peer) => !isSelf(peer)); store.setPeers(peers); manager?.updateDirectory(peers);
      nearbyReadyRef.current = true;
      const queued = queuedRoomActionRef.current;
      if (queued) {
        queuedRoomActionRef.current = null;
        sendRef.current?.(queued.type === "create" ? { type: "room-create" } : { type: "room-join", code: queued.code });
      }
    }
    else if (message.type === "nearby-peer-joined" && !isSelf(message.peer)) { store.addPeerSource(message.peer, message.source); manager?.updateDirectory(Object.values(useNearbyStore.getState().peers)); }
    else if (message.type === "nearby-peer-left") { if (store.removePeerSource(message.peerId, message.source)) { manager?.remove(message.peerId); for (const offer of useNearbyStore.getState().offers.filter((item) => item.peerId === message.peerId && (item.state === "pending" || item.state === "receiving"))) useNearbyStore.getState().setOffer({ ...offer, state: "cancelled", error: "Peer left Nearby" }); } manager?.updateDirectory(Object.values(useNearbyStore.getState().peers)); }
    else if (message.type === "nearby-signal") void manager?.handleSignal(message.from, message.data);
    else if (message.type === "nearby-group-info") store.setGroupId(message.groupId);
    else if (message.type === "room-created") { roomCodeRef.current = message.code; store.setRoom({ code: message.code, expiresAt: message.expiresAt, host: true, locked: false }); store.setRoomMessage(null); }
    else if (message.type === "room-joined") { const roomCode = roomCodeRef.current; if (!roomCode) return; const before = Object.values(store.peers); const listed = message.peers.filter((entry) => !isSelf(entry)); store.setPeersForSource(listed, "room"); const peers = Object.values(useNearbyStore.getState().peers); for (const previous of before) if (!peers.some((entry) => entry.peerId === previous.peerId)) manager?.remove(previous.peerId); manager?.updateDirectory(peers); const roomIce = message.iceServers.map((server) => ({ urls: server.urls, ...(server.username ? { username: server.username } : {}), ...(server.credential ? { credential: server.credential } : {}) })); manager?.updateRoomIceServers(peers.filter((peer) => peer.sources.includes("room")).map((peer) => peer.peerId), roomIce); store.setRoom({ code: roomCode, expiresAt: message.expiresAt, host: message.host, locked: message.locked }); if (roomIceTimer.current) clearTimeout(roomIceTimer.current); if (message.ttlSeconds > 0) roomIceTimer.current = setTimeout(() => sendRef.current?.({ type: "room-ice-refresh" }), Math.max(30_000, (message.ttlSeconds - 60) * 1000)); }
    else if (message.type === "room-ice-refreshed") { const peers = Object.values(useNearbyStore.getState().peers); const roomIce = message.iceServers.map((server) => ({ urls: server.urls, ...(server.username ? { username: server.username } : {}), ...(server.credential ? { credential: server.credential } : {}) })); manager?.updateRoomIceServers(peers.filter((peer) => peer.sources.includes("room")).map((peer) => peer.peerId), roomIce); if (roomIceTimer.current) clearTimeout(roomIceTimer.current); if (message.ttlSeconds > 0) roomIceTimer.current = setTimeout(() => sendRef.current?.({ type: "room-ice-refresh" }), Math.max(30_000, (message.ttlSeconds - 60) * 1000)); }
    else if (message.type === "room-locked") { const room = useNearbyStore.getState().room; if (room) store.setRoom({ ...room, locked: message.locked }); }
    else if (message.type === "room-closed") { roomCodeRef.current = null; if (roomIceTimer.current) clearTimeout(roomIceTimer.current); const before = Object.values(store.peers); for (const peer of before) store.removePeerSource(peer.peerId, "room"); const remaining = Object.values(useNearbyStore.getState().peers); for (const peer of before) if (!remaining.some((entry) => entry.peerId === peer.peerId)) manager?.remove(peer.peerId); manager?.updateDirectory(remaining); store.setRoom(null); store.setRoomMessage("The room has closed"); }
    else if (message.type === "nearby-room-notification") { store.setRoomMessage(`${message.alias} joined the room`); if (roomToastTimer.current) clearTimeout(roomToastTimer.current); roomToastTimer.current = setTimeout(() => store.setRoomMessage(null), 3500); }
    else if (message.type === "error" && message.code === "ROOM_NOT_FOUND") { roomCodeRef.current = null; store.setRoom(null); store.setRoomMessage(message.message); }
    else if (message.type === "error" && ["ROOM_EXISTS", "ROOM_LIMIT", "RATE_LIMITED", "NOT_ENABLED"].includes(message.code)) store.setRoomMessage(message.message);
  }, [identity]);
  const onOpen = useCallback(() => {
    nearbyReadyRef.current = false;
    const alias = pendingAlias ?? visibleAliasRef.current;
    if (!alias || !identity || !managerRef.current || !sendRef.current) return;
    const peerId = crypto.randomUUID(); managerRef.current.localPeerId = peerId;
    if (sendRef.current({ type: "nearby-enable", peerId, alias, publicKey: btoa(String.fromCharCode(...identity.publicKeyRaw)), keyAlg: identity.algorithm })) {
      managerRef.current.enable([]);
      useNearbyStore.getState().setEnabled(true);
      if (roomCodeRef.current && !queuedRoomActionRef.current) queuedRoomActionRef.current = { type: "join", code: roomCodeRef.current };
    }
    setPendingAlias(null);
  }, [pendingAlias, identity]);
  const onDisconnect = useCallback(() => { nearbyReadyRef.current = false; managerRef.current?.disable(); useNearbyStore.getState().reset(true); }, []);
  const { send } = useAnonymousNearbySocket((value) => {
    const parsed = parseServerMessage(JSON.stringify(value));
    if (parsed.success) onMessage(parsed.data);
  }, onOpen, visible || pendingAlias !== null || nearbyEnabled, onDisconnect);
  sendRef.current = send;

  useEffect(() => {
    if (!identity) return;
    const iceServers: RTCIceServer[] = publicConfig.NEXT_PUBLIC_STUN_URLS.split(",").map((value) => value.trim()).filter(Boolean).map((urls) => ({ urls }));
    // Network-only peers keep the public STUN fallback; room peers receive server-issued ICE separately.
    const manager = new NearbyManager(identity, (message) => send(message), iceServers);
    manager.events.on("peer", useNearbyStore.getState().setPeer);
    manager.events.on("unreachable", ({ peerId }) => useNearbyStore.getState().removePeer(peerId));
    manager.events.on("dropped", ({ count }) => { for (let i = 0; i < count; i += 1) useNearbyStore.getState().countDrop(); });
    manager.setBlockedFingerprints(blockedRef.current);
    manager.events.on("offer", (offer) => useNearbyStore.getState().setOffer({ ...offer, state: "pending" }));
    manager.events.on("transfer", (transfer) => useNearbyStore.getState().setTransfer(transfer));
    manager.events.on("fileRejected", ({ reason }) => useNearbyStore.getState().setRoomMessage(reason));
    manager.events.on("text", (message) => useNearbyStore.getState().addText({ id: message.payload.id, peerId: message.peerId, alias: message.alias, fingerprint: message.fingerprint, text: message.payload.text }));
    manager.events.on("invite", ({ peerId, payload }) => {
      manager.takeInvite(payload.inviteId);
      const peer = useNearbyStore.getState().peers[peerId];
      if (!peer || Date.parse(payload.expiresAt) <= Date.now()) { manager.sendControl(peerId, { type: "invite-ack", inviteId: payload.inviteId, declined: true }); return; }
      pendingSecretsRef.current.set(payload.inviteId, payload);
      useNearbyStore.getState().setInviteCard({ type: payload.type, inviteId: payload.inviteId, workspaceName: payload.workspaceName, role: payload.role, expiresAt: payload.expiresAt, peerId, alias: peer.alias, fingerprint: peer.fingerprint, verified: verifiedRef.current.has(peer.fingerprint) });
      const timer = setTimeout(() => declineInviteRef.current(payload.inviteId), Math.min(15 * 60_000, Math.max(0, Date.parse(payload.expiresAt) - Date.now())));
      expiryTimersRef.current.set(payload.inviteId, timer);
    });
    manager.events.on("inviteAck", ({ payload }) => {
      const status = useNearbyStore.getState().inviteStatuses.find((item) => item.inviteId === payload.inviteId);
      if (!status || status.status !== "sent") return;
      const timer = expiryTimersRef.current.get(payload.inviteId); if (timer) clearTimeout(timer);
      expiryTimersRef.current.delete(payload.inviteId);
      const nextStatus = payload.declined ? "declined" : "accepted";
      useNearbyStore.getState().setInviteStatus({ ...status, status: nextStatus });
      const currentAccessToken = accessTokenRef.current;
      if (payload.declined && currentAccessToken) void revokeWorkspaceInvite(currentAccessToken, status.workspaceId, status.inviteId).catch(() => undefined);
    });
    managerRef.current = manager;
    return () => { manager.disable(); if (roomIceTimer.current) clearTimeout(roomIceTimer.current); if (managerRef.current === manager) managerRef.current = null; useNearbyStore.getState().reset(true); };
  }, [identity, send]);

  const enable = useCallback((alias: string): boolean => {
    if (!identity) return false;
    visibleAliasRef.current = alias;
    setVisible(true);
    setPendingAlias(alias);
    return true;
  }, [identity]);
  useEffect(() => {
    if (!identity || defaultNearbyStarted.current) return;
    defaultNearbyStarted.current = true;
    enable(loadAlias());
  }, [enable, identity]);
  const disable = useCallback((): void => { visibleAliasRef.current = null; setVisible(false); sendRef.current?.({ type: "room-leave" }); sendRef.current?.({ type: "nearby-disable" }); if (roomIceTimer.current) clearTimeout(roomIceTimer.current); roomCodeRef.current = null; managerRef.current?.disable(); useNearbyStore.getState().reset(true); setPendingAlias(null); }, []);
  const createRoom = useCallback((): void => { if (nearbyReadyRef.current) sendRef.current?.({ type: "room-create" }); else queuedRoomActionRef.current = { type: "create" }; }, []);
  const leaveRoom = useCallback((): void => { sendRef.current?.({ type: "room-leave" }); if (roomIceTimer.current) clearTimeout(roomIceTimer.current); roomCodeRef.current = null; const before = Object.values(useNearbyStore.getState().peers); for (const peer of before) useNearbyStore.getState().removePeerSource(peer.peerId, "room"); const remaining = Object.values(useNearbyStore.getState().peers); for (const peer of before) if (!remaining.some((entry) => entry.peerId === peer.peerId)) managerRef.current?.remove(peer.peerId); managerRef.current?.updateDirectory(remaining); useNearbyStore.getState().setRoom(null); }, []);
  const joinRoom = useCallback((input: string): boolean => { const code = normalizeNearbyRoomCode(input); if (!code) return false; if (roomCodeRef.current) leaveRoom(); if (nearbyReadyRef.current) { if (!sendRef.current?.({ type: "room-join", code })) return false; } else queuedRoomActionRef.current = { type: "join", code }; roomCodeRef.current = code; useNearbyStore.getState().setRoomMessage(null); return true; }, [leaveRoom]);
  const lockRoom = useCallback((locked: boolean): void => { sendRef.current?.({ type: "room-lock", locked }); }, []);
  const connect = useCallback((peerId: string): void => managerRef.current?.connect(peerId), []);
  const sendFile = useCallback((peerId: string, file: File): boolean => managerRef.current?.sendFile(peerId, file) ?? false, []);
  const sendText = useCallback((peerId: string, text: string): boolean => managerRef.current?.sendText(peerId, text) ?? false, []);
  const acceptOffer = useCallback((peerId: string, transferId: number): void => managerRef.current?.acceptOffer(peerId, transferId), []);
  const declineOffer = useCallback((peerId: string, transferId: number): void => managerRef.current?.declineOffer(peerId, transferId), []);
  const cancelFile = useCallback((peerId: string, transferId: number): void => managerRef.current?.cancelFile(peerId, transferId), []);
  const declineInvite = useCallback((inviteId: string): void => {
    if (pendingRedeemRef.current === inviteId) pendingRedeemRef.current = null;
    const payload = pendingSecretsRef.current.get(inviteId);
    const card = useNearbyStore.getState().inviteCards.find((item) => item.inviteId === inviteId);
    if (payload && card) managerRef.current?.sendControl(card.peerId, { type: "invite-ack", inviteId, declined: true });
    pendingSecretsRef.current.delete(inviteId);
    const timer = expiryTimersRef.current.get(inviteId); if (timer) clearTimeout(timer);
    expiryTimersRef.current.delete(inviteId); useNearbyStore.getState().removeInviteCard(inviteId);
  }, []);
  declineInviteRef.current = declineInvite;
  const acceptNearbyInvite = useCallback(async (inviteId: string): Promise<string | null> => {
    const payload = pendingSecretsRef.current.get(inviteId);
    const card = useNearbyStore.getState().inviteCards.find((item) => item.inviteId === inviteId);
    if (!payload || !card) return null;
    if (!accessToken || !user) { pendingRedeemRef.current = inviteId; return null; }
    const timer = expiryTimersRef.current.get(inviteId); if (timer) clearTimeout(timer);
    let acceptedWorkspaceId: string | null = null;
    await ensureVaultAccess(async () => {
      const current = useAuthStore.getState();
      if (!current.accessToken || !current.user) throw new Error("Sign in to continue.");
      const invite = await fetchInvite(current.accessToken, inviteId);
      await acceptInvite(current.accessToken, current.user, invite, payload.secret);
      acceptedWorkspaceId = invite.workspaceId;
      managerRef.current?.sendControl(card.peerId, { type: "invite-ack", inviteId, declined: false });
      pendingSecretsRef.current.delete(inviteId); expiryTimersRef.current.delete(inviteId); useNearbyStore.getState().removeInviteCard(inviteId);
    });
    return acceptedWorkspaceId;
  }, [accessToken, ensureVaultAccess, user]);
  useEffect(() => {
    const inviteId = pendingRedeemRef.current;
    if (!inviteId || !accessToken || !user) return;
    pendingRedeemRef.current = null;
    void acceptNearbyInvite(inviteId).catch(() => { pendingRedeemRef.current = inviteId; });
  }, [accessToken, user, acceptNearbyInvite]);
  const sendInvite = useCallback(async (peerId: string, workspace: WorkspaceView, role: "editor" | "viewer", expiresIn: "1h" | "24h"): Promise<void> => {
    if (!accessToken) throw new Error("Sign in before inviting a nearby peer");
    const result = await createNearbyWorkspaceInvite(accessToken, workspace, role, expiresIn);
    const payload = { type: "workspace-invite" as const, inviteId: result.invite.inviteId, secret: result.secret, workspaceName: workspace.name, role, expiresAt: result.invite.expiresAt };
    if (!managerRef.current?.sendControl(peerId, payload)) {
      await revokeWorkspaceInvite(accessToken, workspace.id, result.invite.inviteId);
      throw new Error("Nearby connection closed before the invite could be sent");
    }
    const peer = useNearbyStore.getState().peers[peerId];
    const status = { inviteId: result.invite.inviteId, workspaceId: workspace.id, peerId, alias: peer?.alias ?? "Nearby peer", workspaceName: workspace.name, role, expiresAt: result.invite.expiresAt, status: "sent" as const };
    useNearbyStore.getState().setInviteStatus(status);
    const timer = setTimeout(() => {
      expiryTimersRef.current.delete(status.inviteId);
      const current = useNearbyStore.getState().inviteStatuses.find((item) => item.inviteId === status.inviteId);
      if (!current || current.status !== "sent") return;
      useNearbyStore.getState().setInviteStatus({ ...current, status: "expired" });
      void revokeWorkspaceInvite(accessToken, workspace.id, result.invite.inviteId).catch(() => undefined);
    }, Math.max(0, Date.parse(result.invite.expiresAt) - Date.now()));
    expiryTimersRef.current.set(result.invite.inviteId, timer);
  }, [accessToken]);
  const block = useCallback((fingerprint: string): void => { blockedRef.current.add(fingerprint); managerRef.current?.block(fingerprint); saveBlockedFingerprints(blockedRef.current); useNearbyStore.getState().setBlocked([...blockedRef.current]); }, []);
  const unblock = useCallback((fingerprint: string): void => { blockedRef.current.delete(fingerprint); managerRef.current?.unblock(fingerprint); saveBlockedFingerprints(blockedRef.current); useNearbyStore.getState().setBlocked([...blockedRef.current]); }, []);
  useEffect(() => () => { if (roomToastTimer.current) clearTimeout(roomToastTimer.current); }, []);
  return <NearbyContext.Provider value={{ identity, connect, enable, disable, sendFile, sendText, acceptOffer, declineOffer, cancelFile, createRoom, joinRoom, leaveRoom, lockRoom, sendInvite, acceptInvite: acceptNearbyInvite, declineInvite, block, unblock }}>{children}<NearbyTextInbox /></NearbyContext.Provider>;
}

function NearbyTextInbox() {
  const texts = useNearbyStore((state) => state.texts);
  if (!texts.length) return null;
  return <aside aria-label="Nearby messages" className="fixed bottom-4 right-4 z-50 max-h-[70vh] w-[min(24rem,calc(100vw-2rem))] space-y-3 overflow-auto">{texts.map((item) => { const url = safeHttpUrl(item.text); return <article key={item.id} className="rounded-xl border border-zinc-700 bg-zinc-950 p-4 text-zinc-100 shadow-xl"><p className="text-xs text-zinc-400">{item.alias} · {item.fingerprint.slice(0, 12)}</p><pre className="my-3 whitespace-pre-wrap break-words font-sans text-sm">{item.text}</pre>{url && <p className="mb-3 text-xs text-zinc-300">Link host: <strong>{url.hostname}</strong></p>}<div className="flex gap-2"><button className="rounded border border-zinc-700 px-3 py-1 text-sm" onClick={() => void navigator.clipboard.writeText(item.text)}>Copy</button>{url && <button className="rounded border border-zinc-700 px-3 py-1 text-sm" onClick={() => window.open(url.href, "_blank", "noopener,noreferrer")}>Open link</button>}<button className="rounded border border-zinc-700 px-3 py-1 text-sm" onClick={() => useNearbyStore.getState().removeText(item.id)}>Dismiss</button></div></article>; })}</aside>;
}

function safeHttpUrl(text: string): URL | null {
  const value = text.trim(); if (!value || value.length > 2048) return null;
  try { const url = new URL(value); return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password ? url : null; } catch { return null; }
}

export function useNearby(): NearbyContextValue {
  const value = useContext(NearbyContext);
  if (!value) throw new Error("useNearby must be used within NearbyProvider");
  return value;
}
