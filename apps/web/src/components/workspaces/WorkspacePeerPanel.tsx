"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { MAX_FILE_SIZE, formatFingerprint } from "@zerocloud/shared";
import { usePeerSession } from "../../hooks/use-peer-session";
import { usePeerStore } from "../../lib/peer-store";
import { useSignalStore } from "../../lib/signal-store";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { IdentityGlyph } from "../IdentityGlyph";
import type { PeerSnapshot } from "../../lib/webrtc/PeerManager";

export type WorkspaceMemberSummary = {
  userId: string;
  displayName: string;
  role: "owner" | "editor" | "viewer";
  fingerprint: string;
  publicKey: string;
  pinStatus: "match" | "mismatch" | "missing" | "invalid";
  verified: boolean;
};

export default function WorkspacePeerPanel({
  workspaceId,
  role,
  userId,
  members,
  keyVersion,
  mobileSection,
  onChangeRole,
  onRemoveMember,
  onReviewKey,
  onRetryReady,
}: {
  workspaceId: string;
  role: "owner" | "editor" | "viewer";
  userId: string;
  members: WorkspaceMemberSummary[];
  keyVersion: number;
  mobileSection: "files" | "members" | "chat";
  onChangeRole: (userId: string, role: "editor" | "viewer") => void;
  onRemoveMember: (userId: string) => void;
  onReviewKey: (userId: string) => void;
  onRetryReady: (retry: () => void) => void;
}) {
  const {
    peerId,
    activeWorkspaceId,
    isJoined,
    joinWorkspace,
    retrySignal,
    sendChat,
    sendFile,
    acceptTransfer,
    declineTransfer,
    cancelTransfer,
    identity,
    verifyPeer,
  } = usePeerSession(workspaceId, role);
  const signalStatus = useSignalStore((state) => state.status);
  const peersById = usePeerStore((state) => state.peers);
  const chatMessages = usePeerStore((state) => state.messages);
  const peers = useMemo(() => Object.values(peersById), [peersById]);
  const lastError = usePeerStore((state) => state.lastError);
  const transfers = usePeerStore((state) => state.transfers);
  const incomingOffers = usePeerStore((state) => state.incomingOffers);
  const [chatText, setChatText] = useState("");
  const [fileTarget, setFileTarget] = useState("all");
  const [peerToVerify, setPeerToVerify] = useState<PeerSnapshot | null>(null);
  const [openTransfers, setOpenTransfers] = useState(false);

  useEffect(() => {
    if (activeWorkspaceId !== workspaceId && peerId && identity && signalStatus === "connected") {
      joinWorkspace();
    }
  }, [activeWorkspaceId, identity, joinWorkspace, peerId, signalStatus, workspaceId]);

  useEffect(() => { onRetryReady(retrySignal); }, [onRetryReady, retrySignal]);

  useEffect(() => {
    if (incomingOffers.length > 0) setOpenTransfers(true);
  }, [incomingOffers.length]);

  const verifiedPeers = peers.filter((peer) => peer.workspaceState === "verified");
  const onlineMembers = useMemo(() => {
    const connectedUsers = new Set(
      peers
        .filter((peer) => peer.dataChannelState === "open" && peer.workspaceState === "verified")
        .map((peer) => peer.userId)
        .filter((id): id is string => Boolean(id)),
    );
    if (isJoined && activeWorkspaceId === workspaceId && userId) connectedUsers.add(userId);
    return connectedUsers;
  }, [activeWorkspaceId, isJoined, peers, userId, workspaceId]);
  const orderedMembers = [...members].sort((a, b) =>
    Number(onlineMembers.has(b.userId)) - Number(onlineMembers.has(a.userId)) ||
    a.displayName.localeCompare(b.displayName),
  );

  const submitChat = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (sendChat(chatText)) setChatText("");
  };

  const queueFiles = (files: FileList | File[]): void => {
    if (role === "viewer") return;
    for (const file of Array.from(files)) {
      if (file.size > MAX_FILE_SIZE) {
        usePeerStore.getState().setError(`${file.name} exceeds the 500 MB limit`);
        continue;
      }
      sendFile(file, fileTarget);
    }
  };

  const submitFiles = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const input = event.currentTarget.elements.namedItem("direct-files");
    if (input instanceof HTMLInputElement && input.files) queueFiles(input.files);
    event.currentTarget.reset();
  };

  const downloadTransfer = (key: string, name: string, blob?: Blob): void => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    usePeerStore.getState().clearTransferBlob(key);
  };

  const peerForMessage = (peerIdValue: string): PeerSnapshot | undefined => peersById[peerIdValue];

  return (
    <aside className={`zc-workspace-side zc-mobile-${mobileSection}`} aria-label="Workspace members and chat">
      <details className="zc-transfer-details" open={openTransfers} onToggle={(event) => setOpenTransfers(event.currentTarget.open)}>
        <summary>Direct transfers{incomingOffers.length + transfers.length ? ` · ${incomingOffers.length + transfers.length}` : ""}</summary>
        {role === "viewer" ? <p>Viewer access can receive files but cannot send them.</p> : (
          <form className="zc-transfer-send" onSubmit={submitFiles}>
            <label>Send to
              <select name="target" value={fileTarget} onChange={(event) => setFileTarget(event.currentTarget.value)} disabled={!isJoined}>
                <option value="all">All connected members</option>
                {peers.filter((peer) => peer.dataChannelState === "open" && peer.handshakeState === "secure" && peer.workspaceState === "verified").map((peer) => <option key={peer.peerId} value={peer.peerId}>{peer.displayName ?? "Member"}</option>)}
              </select>
            </label>
            <label className="zc-transfer-file">Choose files
              <input name="direct-files" type="file" multiple disabled={!isJoined || verifiedPeers.length === 0} />
            </label>
            <Button type="submit" disabled={!isJoined || verifiedPeers.length === 0}>Send files</Button>
          </form>
        )}
        {incomingOffers.map(({ peerId: from, transferId, metadata }) => (
          <article className="zc-incoming-offer" key={`${from}:${transferId}`}>
            <div><strong>{metadata.name}</strong><p>{formatSize(metadata.size)} · from {peersById[from]?.displayName ?? "Member"}</p>{!peersById[from]?.verified && <p className="zc-attention-copy">Peer not verified</p>}</div>
            <div className="zc-actions">
              <Button onClick={() => acceptTransfer(from, transferId)}>Accept</Button>
              <Button variant="outline" onClick={() => declineTransfer(from, transferId)}>Decline</Button>
            </div>
          </article>
        ))}
        {transfers.map((transfer) => (
          <article className="zc-transfer-row" key={transfer.key}>
            <div><strong>{transfer.direction === "outgoing" ? "↑ " : "↓ "}{transfer.name}</strong><p>{formatSize(transfer.size)} · {transfer.state}{transfer.error ? ` · ${transfer.error}` : ""}</p></div>
            {transfer.direction === "incoming" && transfer.state === "done" && transfer.blob ? <Button onClick={() => downloadTransfer(transfer.key, transfer.name, transfer.blob)}>Download</Button> : !["done", "failed", "cancelled", "rejected"].includes(transfer.state) ? <Button variant="outline" onClick={() => cancelTransfer(transfer.peerId, transfer.transferId, transfer.direction)}>Cancel</Button> : null}
            <progress value={Math.max(0, Math.min(100, transfer.progress * 100))} max={100} aria-label={`Transfer progress for ${transfer.name}`} />
          </article>
        ))}
      </details>

      <section className="zc-members-card" aria-labelledby="members-title">
        <header className="zc-side-card-header">
          <h2 id="members-title">Members</h2>
          <span className="zc-mono">{onlineMembers.size} ONLINE</span>
        </header>
        <div className="zc-member-list">
          {orderedMembers.map((member) => {
            const peer = peers.find((item) => item.userId === member.userId);
            const connected = member.userId === userId
              ? isJoined && activeWorkspaceId === workspaceId
              : peer?.dataChannelState === "open";
            const verified = member.verified || peer?.verified === true;
            const hasMemberActions = member.userId !== userId && (
              (peer?.handshakeState === "secure" && Boolean(peer.fingerprint)) ||
              (role === "owner" && member.role !== "owner") ||
              member.pinStatus === "mismatch"
            );
            return (
              <article className={`zc-member-row${connected ? " is-online" : " is-offline"}`} key={member.userId}>
                <span className="zc-member-glyph" aria-hidden="true"><IdentityGlyph seed={member.fingerprint} size="small" /></span>
                <div className="zc-member-main">
                  <strong>{member.displayName}{member.userId === userId ? " (you)" : ""}</strong>
                  <span className="zc-mono">{member.fingerprint.slice(0, 16).match(/.{1,4}/g)?.join(" ")}</span>
                </div>
                <div className="zc-member-meta">
                  <span className="zc-mono">{member.role.toUpperCase()}</span>
                  {member.userId === userId
                    ? <span className="zc-mono">YOU</span>
                    : !connected
                      ? <span className="zc-mono">OFFLINE</span>
                      : verified
                        ? <span className="zc-verified-label">✓ VERIFIED</span>
                        : <span className="zc-mono">UNVERIFIED</span>}
                </div>
                {hasMemberActions && <details className="zc-member-menu">
                    <summary aria-label={`Actions for ${member.displayName}`}>More</summary>
                    <div className="zc-menu-content">
                      {peer?.handshakeState === "secure" && peer.fingerprint && (
                        <button type="button" onClick={() => setPeerToVerify(peer)}>{peer.verified ? "View verification" : "Verify"}</button>
                      )}
                      {role === "owner" && member.role !== "owner" && (
                        <label className="zc-member-role-control">Change role
                          <select aria-label={`Role for ${member.displayName}`} value={member.role} onChange={(event) => onChangeRole(member.userId, event.currentTarget.value as "editor" | "viewer")}>
                            <option value="editor">Editor</option>
                            <option value="viewer">Viewer</option>
                          </select>
                        </label>
                      )}
                      {member.pinStatus === "mismatch" && <button type="button" onClick={() => onReviewKey(member.userId)}>Review changed key</button>}
                      {role === "owner" && member.role !== "owner" && <button type="button" className="is-danger" onClick={() => onRemoveMember(member.userId)}>Remove and rotate key</button>}
                    </div>
                  </details>}
              </article>
            );
          })}
        </div>
        <footer className="zc-mono zc-member-security">END-TO-END ENCRYPTED · KEY v{keyVersion}</footer>
      </section>

      <section className="zc-chat-card" aria-labelledby="chat-title">
        <header className="zc-side-card-header"><h2 id="chat-title">Chat</h2></header>
        <div className="zc-chat-log" aria-live="polite">
          {chatMessages.length === 0 ? (
            <p className="zc-chat-empty">Messages go directly to members who are online and aren’t stored.</p>
          ) : chatMessages.map((entry) => {
            const author = entry.direction === "sent" ? "You" : peerForMessage(entry.peerId)?.displayName ?? "Member";
            return (
              <article className="zc-chat-message" key={entry.id}>
                <header><strong>{author}</strong><time className="zc-mono">{new Date(entry.message.ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time></header>
                <p>{entry.message.text}</p>
              </article>
            );
          })}
        </div>
        {lastError && <p role="alert" className="zc-inline-error">{lastError}</p>}
        <form className="zc-chat-compose" onSubmit={submitChat}>
          <input
            value={chatText}
            onChange={(event) => setChatText(event.currentTarget.value)}
            disabled={!isJoined || verifiedPeers.length === 0}
            maxLength={4000}
            aria-label="Message online members"
            placeholder="Message online members"
          />
          <Button type="submit" variant="outline" className={chatText.trim() ? "has-text" : ""} aria-label="Send message" disabled={!chatText.trim() || !isJoined || verifiedPeers.length === 0}>↑</Button>
        </form>
      </section>

      <Dialog open={peerToVerify !== null} onClose={() => setPeerToVerify(null)} title="Verify member">
        {peerToVerify && identity ? (
          <div className="zc-verification-content">
            <p>Compare both fingerprints through a trusted channel before verifying this member.</p>
            <section><h3>Your identity · {identity.algorithm}</h3><code>{formatFingerprint(identity.fingerprint)}</code></section>
            <section><h3>{peerToVerify.displayName ?? "Member"} · {peerToVerify.algorithm}</h3><code>{formatFingerprint(peerToVerify.fingerprint ?? "")}</code></section>
            <Button onClick={() => { void verifyPeer(peerToVerify.peerId); setPeerToVerify(null); }}>Mark as verified</Button>
          </div>
        ) : <p>Preparing identity details…</p>}
      </Dialog>
    </aside>
  );
}
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
