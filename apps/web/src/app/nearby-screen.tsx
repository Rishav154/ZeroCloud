"use client";

import { AnimatePresence, LazyMotion, domAnimation, m, useReducedMotion } from "motion/react";
import QRCode from "qrcode";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { TransferProgress } from "../components/DynamicVisuals";
import { IdentityGlyph } from "../components/IdentityGlyph";
import { useNearby } from "../components/nearby/NearbyProvider";
import { useAuthStore } from "../lib/auth/session";
import { useNearbyStore } from "../lib/nearby/nearby-store";
import { requiresUnverifiedInviteConfirmation } from "../lib/nearby/policy";
import { createAlias, loadAlias, saveAlias } from "../lib/nearby/aliases";
import { listWorkspaces, type WorkspaceView } from "../lib/workspaces/api";
import { normalizeNearbyRoomCode } from "@zerocloud/shared";

function Glyph({ seed, size = "large" }: { seed: string; size?: "small" | "large" }): ReactNode {
  return <IdentityGlyph seed={seed} size={size === "small" ? "small" : "default"} />;
}

function deviceOffsets(index: number, count: number): { desktop: [number, number]; mobile: [number, number] } {
  const desktopThree: Array<[number, number]> = [[29, 42], [71, 42], [44, 86]];
  const mobileThree: Array<[number, number]> = [[18, 24], [82, 25], [50, 76]];
  if (count <= 3) {
    return {
      desktop: desktopThree[index] ?? [50, 50],
      mobile: mobileThree[index] ?? [50, 50],
    };
  }
  const angle = -Math.PI / 2 + (index / count) * Math.PI * 2;
  return {
    desktop: [50 + Math.cos(angle) * 38, 50 + Math.sin(angle) * 40],
    mobile: [50 + Math.cos(angle) * 32, 50 + Math.sin(angle) * 18],
  };
}

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)) - 1, units.length - 1);
  return `${(bytes / 1024 ** (unit + 1)).toFixed(1)} ${units[unit]}`;
}

function DeviceState({ state, progress }: { state: string; progress?: number }): string {
  if (progress !== undefined) return `Sending ${Math.round(progress * 100)}%`;
  if (state === "secure") return "Ready";
  if (state === "failed") return "Connection failed";
  if (state === "connecting" || state === "handshaking") return "Connecting";
  if (state === "blocked") return "Blocked";
  return "Nearby";
}

export default function NearbyPage() {
  const router = useRouter();
  const { accessToken, hydrate } = useAuthStore();
  const user = useAuthStore((state) => state.user);
  const nearby = useNearby();
  const reducedMotion = useReducedMotion();
  const enabled = useNearbyStore((state) => state.enabled);
  const peersById = useNearbyStore((state) => state.peers);
  const peers = useMemo(() => Object.values(peersById), [peersById]);
  const offers = useNearbyStore((state) => state.offers);
  const transfers = useNearbyStore((state) => state.transfers);
  const receivedItems = offers.filter((offer) => offer.state === "done" && offer.blob);
  const texts = useNearbyStore((state) => state.texts);
  const inviteCards = useNearbyStore((state) => state.inviteCards);
  const inviteStatuses = useNearbyStore((state) => state.inviteStatuses);
  const blocked = useNearbyStore((state) => state.blocked);
  const room = useNearbyStore((state) => state.room);
  const roomMessage = useNearbyStore((state) => state.roomMessage);
  const identity = nearby.identity;
  const [alias, setAlias] = useState("Amber Acorn");
  const [ownedWorkspaces, setOwnedWorkspaces] = useState<WorkspaceView[]>([]);
  const [workspaceId, setWorkspaceId] = useState("");
  const [inviteRole, setInviteRole] = useState<"editor" | "viewer">("editor");
  const [inviteExpiry, setInviteExpiry] = useState<"1h" | "24h">("1h");
  const [showNote, setShowNote] = useState(false);
  const [showOpenPanel, setShowOpenPanel] = useState(false);
  const [siteQr, setSiteQr] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [tabActive, setTabActive] = useState(true);
  const [textTarget, setTextTarget] = useState<string | null>(null);
  const [textValue, setTextValue] = useState("");
  const [textPending, setTextPending] = useState(false);
  const [showRoomSheet, setShowRoomSheet] = useState(false);
  const [roomInput, setRoomInput] = useState("");
  const [joiningRoom, setJoiningRoom] = useState(false);
  const [now, setNow] = useState(Date.now());
  const picker = useRef<HTMLInputElement>(null);
  const targetPeer = useRef<string | null>(null);

  useEffect(() => { hydrate(); }, [hydrate]);
  useEffect(() => {
    const updateVisibility = (): void => setTabActive(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", updateVisibility);
    updateVisibility();
    return () => document.removeEventListener("visibilitychange", updateVisibility);
  }, []);
  useEffect(() => {
    if (!textTarget || !textPending || peersById[textTarget]?.state !== "secure") return;
    const sent = Boolean(textValue.trim() && nearby.sendText(textTarget, textValue.trim()));
    setTextPending(false);
    if (sent) {
      setTextValue("");
      setTextTarget(null);
    }
  }, [nearby, peersById, textPending, textTarget, textValue]);
  useEffect(() => {
    const closeMenusOutside = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      document.querySelectorAll<HTMLDetailsElement>(".zc-menu[open]").forEach((menu) => {
        if (!menu.contains(target)) menu.open = false;
      });
    };
    document.addEventListener("pointerdown", closeMenusOutside);
    return () => document.removeEventListener("pointerdown", closeMenusOutside);
  }, []);
  useEffect(() => { setAlias(loadAlias()); setShowNote(localStorage.getItem("zc-nearby-note-dismissed") !== "1"); }, []);
  useEffect(() => {
    if (!accessToken || !user) { setOwnedWorkspaces([]); return; }
    void listWorkspaces(accessToken, user).then((items) => setOwnedWorkspaces(items.filter((item) => item.role === "owner"))).catch(() => setOwnedWorkspaces([]));
  }, [accessToken, user]);
  useEffect(() => {
    void QRCode.toDataURL(window.location.origin, { width: 144, margin: 1, color: { dark: "#eceee8", light: "#0f1110" } }).then(setSiteQr).catch(() => setSiteQr(null));
  }, []);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  useEffect(() => {
    if (joiningRoom && room && !room.host) {
      setJoiningRoom(false);
      setRoomInput("");
      setShowRoomSheet(false);
    }
  }, [joiningRoom, room]);
  useEffect(() => { if (joiningRoom && roomMessage) setJoiningRoom(false); }, [joiningRoom, roomMessage]);
  useEffect(() => {
    const paste = (event: ClipboardEvent): void => {
      if (event.target !== document.body) return;
      const targetId = textTarget ?? peers.find((peer) => peer.state === "secure")?.peerId;
      if (!targetId) return;
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length) { event.preventDefault(); for (const file of files) nearby.sendFile(targetId, file); return; }
      const pastedText = event.clipboardData?.getData("text/plain") ?? "";
      if (pastedText) { event.preventDefault(); nearby.sendText(targetId, pastedText); }
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, [nearby, peers, textTarget]);

  function updateAlias(value: string): void {
    setAlias(value);
    saveAlias(value);
    if (enabled && value.trim()) { nearby.disable(); window.setTimeout(() => nearby.enable(value.trim()), 0); }
  }
  function selectFiles(peerId: string): void {
    targetPeer.current = peerId;
    picker.current?.click();
  }
  function sendDropped(peerId: string, event: DragEvent<HTMLElement>): void {
    event.preventDefault(); event.stopPropagation(); setDragging(false);
    for (const file of Array.from(event.dataTransfer.files)) nearby.sendFile(peerId, file);
  }
  function downloadOffer(blob: Blob, name: string): void {
    const url = URL.createObjectURL(blob); const link = document.createElement("a"); link.href = url; link.download = name; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function invitePeer(peerId: string): Promise<void> {
    const workspace = ownedWorkspaces.find((item) => item.id === workspaceId);
    if (!workspace) return;
    if (requiresUnverifiedInviteConfirmation(false) && !window.confirm("This peer is unverified. Continue only if you trust the fingerprint shown in Security.")) return;
    if (!window.confirm(`The workspace name “${workspace.name}” will be revealed to this peer. Send the invite?`)) return;
    await nearby.sendInvite(peerId, workspace, inviteRole, inviteExpiry);
  }
  async function acceptNearbyInvite(inviteId: string): Promise<void> {
    try { const destination = await nearby.acceptInvite(inviteId); if (destination) router.replace(`/w/${destination}`); else router.push("/login"); }
    catch (error) { window.alert(error instanceof Error ? error.message : "Could not accept nearby invite"); }
  }
  function sendText(peerId: string): void {
    const message = textValue.trim();
    if (!message) return;
    if (peersById[peerId]?.state !== "secure") {
      setTextPending(true);
      nearby.connect(peerId);
      return;
    }
    if (nearby.sendText(peerId, message)) { setTextValue(""); setTextPending(false); setTextTarget(null); }
  }

  const onPageDragOver = (event: DragEvent<HTMLElement>): void => { event.preventDefault(); setDragging(true); };
  const onPageDrop = (event: DragEvent<HTMLElement>): void => { event.preventDefault(); setDragging(false); };

  return <LazyMotion features={domAnimation}>
    <main className="zc-page zc-nearby" onDragOver={onPageDragOver} onDragLeave={(event) => { if (event.currentTarget === event.target) setDragging(false); }} onDrop={onPageDrop}>
      <h1 className="sr-only">Nearby devices</h1>
      {showNote && <div className="zc-first-note zc-nearby-note"><p>While visible, others on this network can see your alias and key fingerprint.</p><button className="zc-text-button" aria-label="Dismiss privacy note" onClick={() => { setShowNote(false); localStorage.setItem("zc-nearby-note-dismissed", "1"); }}>Dismiss</button></div>}

      <section className="zc-presence-stage" aria-label="Your nearby presence">
        <div className={`zc-you ${enabled ? "is-visible" : ""} ${enabled && tabActive ? "is-active" : ""}`}>
          <div className="zc-you-rings" aria-hidden="true"><i /><i /><i /></div>
          <div className="zc-you-avatar"><Glyph seed={identity?.fingerprint ?? alias} /></div>
          <p className="zc-presence-caption">{enabled ? `Visible as ${alias} on this network` : "You are not visible on this network"}</p>
          <span className="zc-presence-caption">{enabled ? "YOU · VISIBLE" : "YOU · HIDDEN"}</span>
        </div>
        {peers.length > 8 ? <div className="zc-device-grid" data-count={peers.length} aria-label="Nearby devices"><AnimatePresence initial={false}>{peers.map((peer, index) => renderDevice(peer.peerId, peer.alias, peer.fingerprint, peer.state, peer.error, index, peer.candidateType))}</AnimatePresence></div> : <div className="zc-device-orbit" data-count={peers.length} aria-label="Nearby devices"><AnimatePresence initial={false}>{peers.map((peer, index) => renderDevice(peer.peerId, peer.alias, peer.fingerprint, peer.state, peer.error, index, peer.candidateType))}</AnimatePresence></div>}
      </section>

      <div className="zc-nearby-bottom-controls"><div className="zc-nearby-alias"><span className="zc-nearby-alias-title">YOUR ALIAS</span><input aria-label="Your alias" maxLength={24} value={alias} onChange={(event) => setAlias(event.target.value)} onBlur={() => updateAlias(alias)} /><button type="button" className="zc-nearby-alias-change" aria-label="Generate a new alias" onClick={() => updateAlias(createAlias())}>New alias</button></div><button className="zc-text-button zc-room-open" type="button" onClick={() => { setShowRoomSheet(true); if (!room) nearby.createRoom(); }}>Connect another device</button></div>
      <div className={`zc-nearby-network-status${enabled ? " is-visible" : ""}`} aria-live="polite"><i />{enabled ? `VISIBLE AS ${alias} · ${peers.length} DEVICES ON THIS NETWORK` : "NOT VISIBLE ON THIS NETWORK"}</div>
      {room && <div className="zc-nearby-network-status is-visible" aria-live="polite">IN ROOM {room.code.slice(0, 3)} {room.code.slice(3)} · {peers.length + 1} DEVICES <button className="zc-text-button" onClick={nearby.leaveRoom}>Leave</button></div>}
      {roomMessage && <div className="zc-nearby-network-status is-visible" role="status">{roomMessage}</div>}

      <div className="zc-drop-hint"><span aria-hidden="true">↓</span><div><strong>DROP FILES ON A DEVICE</strong><small>or click a nearby device</small></div></div>
      <button className={`zc-nearby-edge-tab${showOpenPanel ? " is-open" : ""}`} type="button" aria-expanded={showOpenPanel} aria-controls="zc-nearby-drawer" onClick={() => setShowOpenPanel((value) => !value)}>
        <span className="zc-nearby-edge-arrow" aria-hidden="true">{showOpenPanel ? "›" : "‹"}</span>
        <span className="zc-nearby-edge-label">Open on another device</span>
      </button>
      <aside id="zc-nearby-drawer" className={`zc-nearby-drawer${showOpenPanel ? " is-open" : ""}`} aria-hidden={!showOpenPanel}>
        <strong>OPEN ON ANOTHER DEVICE</strong>
        <p>Scan this code to open ZeroCloud on your network.</p>
        {siteQr && <img className="zc-drawer-qr" src={siteQr} alt="QR code to open ZeroCloud on this device" width={88} height={88} />}
      </aside>

      <input ref={picker} hidden type="file" multiple onChange={(event) => { const files = Array.from(event.currentTarget.files ?? []); const target = targetPeer.current; if (target) for (const file of files) nearby.sendFile(target, file); event.currentTarget.value = ""; }} />
      {offers.length > 0 && <section className="zc-incoming-list" aria-live="polite" aria-label="Incoming transfers">{offers.filter((offer) => offer.state === "pending" || offer.state === "receiving" || offer.state === "done" || offer.state === "failed").map((offer) => {
        const progress = transfers.find((item) => item.peerId === offer.peerId && item.transferId === offer.transferId)?.progress;
        return <m.article key={`${offer.peerId}:${offer.transferId}`} className="zc-incoming-card" initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: reducedMotion ? 0.12 : 0.22 }}>
        <div className="zc-incoming-avatar"><Glyph seed={offer.fingerprint} size="small" /></div><div className="zc-incoming-content"><div className="zc-incoming-title"><strong>{offer.alias}</strong>{peersById[offer.peerId]?.sources.includes("room") && <span className="zc-room-tag">From room</span>}<span> wants to send a file</span></div><p>{offer.metadata.name} · {fileSize(offer.metadata.size)}</p>{offer.state === "receiving" && <progress className="zc-progress" value={progress} max={1} aria-label={`Receiving ${offer.metadata.name}${progress !== undefined ? ` ${Math.round(progress * 100)}%` : ""}`} />}{offer.error && <p className="zc-error-copy">{offer.error}</p>}
        {offer.state === "pending" && <div className="zc-actions"><Button onClick={() => nearby.acceptOffer(offer.peerId, offer.transferId)}>Accept</Button><Button variant="outline" onClick={() => nearby.declineOffer(offer.peerId, offer.transferId)}>Decline</Button><details className="zc-menu"><summary aria-label={`More actions for ${offer.alias}`}>More</summary><button onClick={() => { nearby.declineOffer(offer.peerId, offer.transferId); nearby.block(offer.fingerprint); }}>Block sender</button></details></div>}
        {offer.state === "receiving" && <Button variant="outline" onClick={() => nearby.cancelFile(offer.peerId, offer.transferId)}>Cancel</Button>}
        {offer.state === "done" && offer.blob && <div className="zc-actions"><Button onClick={() => downloadOffer(offer.blob!, offer.metadata.name)}>Download</Button><Button variant="outline" onClick={() => useNearbyStore.getState().removeOffer(offer.peerId, offer.transferId)}>Dismiss</Button></div>}
        {offer.state === "failed" && <Button variant="outline" onClick={() => useNearbyStore.getState().removeOffer(offer.peerId, offer.transferId)}>Dismiss</Button>}
        </div></m.article>;
      })}</section>}

      {(texts.length > 0 || receivedItems.length > 0) && <details className="zc-recent"><summary>Recent <span>{texts.length + receivedItems.length}</span></summary><div className="zc-recent-items">{texts.map((item) => <p key={item.id}><strong>{item.alias}</strong><span>{item.text}</span></p>)}{receivedItems.map((item) => <p key={`${item.peerId}:${item.transferId}`}><strong>{item.metadata.name}</strong><button className="zc-text-button" onClick={() => item.blob && downloadOffer(item.blob, item.metadata.name)}>Download</button></p>)}</div></details>}

      {inviteCards.length > 0 && <section className="zc-secondary-section" aria-live="polite"><h2>Workspace invitations</h2>{inviteCards.map((invite) => <article key={invite.inviteId} className="zc-incoming-card"><div className="zc-incoming-avatar"><Glyph seed={invite.fingerprint} size="small" /></div><div className="zc-incoming-content"><strong>{invite.alias} invited you to a workspace</strong><p>{invite.workspaceName} · {invite.role}</p>{!invite.verified && <p className="zc-attention-copy">Workspace name is unverified</p>}<div className="zc-actions"><Button onClick={() => void acceptNearbyInvite(invite.inviteId)}>Accept</Button><Button variant="outline" onClick={() => nearby.declineInvite(invite.inviteId)}>Decline</Button></div></div></article>)}</section>}
      {inviteStatuses.length > 0 && <details className="zc-secondary-section zc-recent"><summary>Sent invitations <span>{inviteStatuses.length}</span></summary>{inviteStatuses.map((status) => <p key={status.inviteId}>{status.workspaceName} to {status.alias} · {status.status}</p>)}</details>}
      {blocked.length > 0 && <details className="zc-secondary-section zc-recent"><summary>Blocked devices <span>{blocked.length}</span></summary>{blocked.map((fingerprint) => <p className="zc-blocked-row" key={fingerprint}><span className="zc-mono">{fingerprint.slice(0, 12)}</span><button className="zc-text-button" onClick={() => nearby.unblock(fingerprint)}>Unblock</button></p>)}</details>}

      {dragging && <div className="zc-drop-overlay" role="status"><div>Drop on a device to send</div><p>Choose a nearby device</p></div>}
      <Dialog
        open={textTarget !== null}
        onClose={() => { setTextPending(false); setTextTarget(null); }}
        title={`Send text${peers.find((peer) => peer.peerId === textTarget)?.alias ? ` to ${peers.find((peer) => peer.peerId === textTarget)?.alias}` : ""}`}
      >
        <form className="zc-text-send" onSubmit={(event) => { event.preventDefault(); if (textTarget) sendText(textTarget); }}>
          <label>Message<input autoFocus maxLength={4096} value={textValue} onChange={(event) => setTextValue(event.target.value)} /></label>
          <Button type="submit" disabled={!textValue.trim() || textPending}>Send</Button>
          {textPending && <p className="zc-dialog-copy">Connecting securely… your message will send when ready.</p>}
        </form>
      </Dialog>
      <Dialog open={showRoomSheet} onClose={() => { setShowRoomSheet(false); setJoiningRoom(false); }} title="Connect another device" className="zc-room-dialog">
        <div className="zc-room-panel">
          {room ? <><div className="zc-room-code-row"><p className="zc-room-code">{room.code.slice(0, 3)} {room.code.slice(3)}</p><Button variant="outline" onClick={() => void navigator.clipboard.writeText(`${room.code.slice(0, 3)} ${room.code.slice(3)}`)}>Copy</Button></div><p className="zc-dialog-copy">{peers.length + 1} devices · {Math.floor(Math.max(0, room.expiresAt - now) / 60_000)}:{String(Math.floor((Math.max(0, room.expiresAt - now) % 60_000) / 1000)).padStart(2, "0")} left</p>{room.host && <label className="zc-room-lock">Lock room<input aria-label="Lock room" type="checkbox" checked={room.locked} onChange={(event) => nearby.lockRoom(event.target.checked)} /></label>}</> : <p className="zc-dialog-copy">Creating a room code…</p>}
          <form className="zc-room-join-form" onSubmit={(event) => { event.preventDefault(); if (normalizeNearbyRoomCode(roomInput) && nearby.joinRoom(roomInput)) setJoiningRoom(true); }}><label htmlFor="nearby-room-code">Enter a room code</label><div className="zc-room-join-controls"><input id="nearby-room-code" className="zc-room-code-input" inputMode="text" autoCapitalize="characters" autoComplete="off" maxLength={8} placeholder="K7Q 2MX" value={roomInput} onChange={(event) => setRoomInput(event.target.value.toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1"))} /><Button type="submit" variant="outline" disabled={!normalizeNearbyRoomCode(roomInput) || joiningRoom}>{joiningRoom ? "Joining…" : "Enter"}</Button></div></form>
          {roomMessage && <p className="zc-error-copy" role="status">{roomMessage}</p>}
          <p className="zc-dialog-copy">Only share a code with people you trust. Room peers can see your public IP through the connection.</p>
          {room && <Button variant="outline" onClick={() => { nearby.leaveRoom(); setShowRoomSheet(false); }}>Leave room</Button>}
        </div>
      </Dialog>
    </main>
  </LazyMotion>;

  function renderDevice(peerId: string, peerAlias: string, fingerprint: string, state: string, error?: string | null, index = 0, candidateType: "relay" | "direct" | null = null): ReactNode {
    const peer = peersById[peerId];
    const progress = useNearbyStore.getState().transfers.find((item) => item.peerId === peerId && item.state === "sending")?.progress;
    const secure = state === "secure";
    const offsets = peers.length <= 8 ? deviceOffsets(index, peers.length) : undefined;
    return <m.article layout key={peerId} data-peer-index={index} data-peer-count={peers.length} initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.86 }} animate={{ opacity: 1, scale: 1 }} exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.86 }} transition={reducedMotion ? { duration: 0.12 } : { type: "spring", stiffness: 300, damping: 30 }} className={`zc-device ${secure ? "is-ready" : ""}`} ref={(element) => {
      if (!element || !offsets) return;
      element.style.setProperty("--zc-device-x", `${offsets.desktop[0]}%`);
      element.style.setProperty("--zc-device-y", `${offsets.desktop[1]}%`);
      element.style.setProperty("--zc-device-mobile-x", `${offsets.mobile[0]}%`);
      element.style.setProperty("--zc-device-mobile-y", `${offsets.mobile[1]}%`);
    }} onDragOver={(event) => { event.preventDefault(); event.currentTarget.classList.add("is-drop-target"); }} onDragLeave={(event) => event.currentTarget.classList.remove("is-drop-target")} onDrop={(event) => sendDropped(peerId, event)}>
      <button className="zc-device-main" onClick={() => secure ? selectFiles(peerId) : nearby.connect(peerId)} aria-label={`${secure ? "Choose files to send to" : "Connect to"} ${peerAlias}`}>
        <span className="zc-device-avatar"><Glyph seed={fingerprint} />{progress !== undefined && <TransferProgress progress={progress} />}</span>
        <strong className="zc-device-name">{peerAlias}{peer?.sources.includes("room") && <span className="zc-room-tag">ROOM</span>}{candidateType && peer?.sources.includes("room") && <span className="zc-room-tag">{candidateType === "relay" ? "RELAYED" : "DIRECT"}</span>}</strong><span className="zc-device-status"><i />{DeviceState({ state, ...(progress !== undefined ? { progress } : {}) })}</span>
      </button>
      <details className="zc-menu zc-device-menu" onToggle={(event) => {
        const device = event.currentTarget.closest<HTMLElement>(".zc-device");
        if (device) device.style.zIndex = event.currentTarget.open ? "50" : "1";
      }}><summary aria-label={`More actions for ${peerAlias}`}>More</summary><div className="zc-menu-content">
        <button onClick={(event) => { setTextValue(""); setTextPending(false); setTextTarget(peerId); if (!secure) nearby.connect(peerId); const menu = event.currentTarget.closest("details"); if (menu instanceof HTMLDetailsElement) menu.open = false; }}>Send text</button>
        {accessToken && ownedWorkspaces.length > 0 && <div className="zc-device-invite"><label>Invite to workspace<select aria-label="Workspace to invite to" value={workspaceId} onChange={(event) => setWorkspaceId(event.target.value)}><option value="">Choose workspace</option>{ownedWorkspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}</select></label><div className="zc-invite-options"><select aria-label="Invite role" value={inviteRole} onChange={(event) => setInviteRole(event.target.value as "editor" | "viewer")}><option value="editor">Editor</option><option value="viewer">Viewer</option></select><select aria-label="Invite expiry" value={inviteExpiry} onChange={(event) => setInviteExpiry(event.target.value as "1h" | "24h")}><option value="1h">1 hour</option><option value="24h">24 hours</option></select></div><button disabled={!workspaceId} onClick={() => void invitePeer(peerId)}>Send invite</button></div>}
        <button className="zc-danger-action" onClick={() => nearby.block(fingerprint)}>Block device</button>
      </div></details>
      {error && <span className="zc-error-copy">{error}</span>}{peer?.error && !error && <span className="zc-error-copy">{peer.error}</span>}
    </m.article>;
  }
}
