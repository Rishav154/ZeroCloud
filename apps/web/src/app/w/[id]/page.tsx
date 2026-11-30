"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import QRCode from "qrcode";
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { formatFingerprint } from "@zerocloud/shared";
import { AuthGate } from "../../../components/auth/AuthGate";
import WorkspacePeerPanel, { type WorkspaceMemberSummary } from "../../../components/workspaces/WorkspacePeerPanel";
import FilesTab, { type FilesTabHandle, type WorkspaceFileStats } from "../../../components/workspaces/FilesTab";
import { Button } from "../../../components/ui/button";
import { ActivityBar } from "../../../components/DynamicVisuals";
import { Dialog } from "../../../components/ui/dialog";
import { ApiError, loadLocalIdentity, type LocalIdentity } from "../../../lib/auth/api";
import { useAuthStore } from "../../../lib/auth/session";
import { usePeerStore } from "../../../lib/peer-store";
import { useSignalStore } from "../../../lib/signal-store";
import {
  changeWorkspaceMemberRole,
  createWorkspaceInvite,
  listWorkspaceInvites,
  loadWorkspace,
  removeWorkspaceMember,
  rotateWorkspaceKey,
  leaveWorkspace,
  revokeWorkspaceInvite,
  type InviteRecord,
  type WorkspaceView,
} from "../../../lib/workspaces/api";
import { workspaceKeyring } from "../../../lib/workspaces/keyring";
import { confirmWorkspaceMemberKeyPinUpdate, loadVerifiedFingerprints, saveVerifiedFingerprint, subscribeVerifiedPeersChanged } from "../../../lib/identity/identityStore";

type RemovalReview = {
  memberName: string;
  recipients: WorkspaceView["members"];
};

function WorkspaceDetail() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const token = useAuthStore((state) => state.accessToken);
  const user = useAuthStore((state) => state.user);
  const [workspace, setWorkspace] = useState<WorkspaceView | null>(null);
  const [invites, setInvites] = useState<InviteRecord[]>([]);
  const [inviteRole, setInviteRole] = useState<"editor" | "viewer">("editor");
  const [expiry, setExpiry] = useState<"1h" | "24h" | "7d">("24h");
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [qrData, setQrData] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [activeTab, setActiveTab] = useState<"files" | "members" | "chat">("files");
  const [seenChatCount, setSeenChatCount] = useState(() => usePeerStore.getState().messages.length);
  const [showInviteDialog, setShowInviteDialog] = useState(false);
  const [showSecurityDialog, setShowSecurityDialog] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [droppedFiles, setDroppedFiles] = useState<File[] | null>(null);
  const [fileStats, setFileStats] = useState<WorkspaceFileStats | null>(null);
  const [securityIdentity, setSecurityIdentity] = useState<LocalIdentity | null>(null);
  const [securityIdentityError, setSecurityIdentityError] = useState<string | null>(null);
  const [securityCopied, setSecurityCopied] = useState(false);
  const [removalReview, setRemovalReview] = useState<RemovalReview | null>(null);
  const filesRef = useRef<FilesTabHandle>(null);
  const resolveRemovalRef = useRef<((confirmed: boolean) => void) | null>(null);
  const retrySignalRef = useRef<(() => void) | null>(null);
  const peers = usePeerStore((state) => state.peers);
  const isJoined = usePeerStore((state) => state.isJoined);
  const activeWorkspaceId = usePeerStore((state) => state.activeWorkspaceId);
  const liveMembers = usePeerStore((state) => state.members);
  const chatMessages = usePeerStore((state) => state.messages);
  const removedMemberIds = usePeerStore((state) => state.removedMemberIds);
  const setMembers = usePeerStore((state) => state.setMembers);
  const initializedMembersFor = useRef<string | null>(null);
  const signalStatus = useSignalStore((state) => state.status);

  useEffect(() => {
    if (activeTab === "chat") setSeenChatCount(chatMessages.length);
  }, [activeTab, chatMessages.length]);

  useEffect(() => {
    if (!workspace || initializedMembersFor.current === workspace.id) return;
    initializedMembersFor.current = workspace.id;
    setMembers(workspace.members);
  }, [setMembers, workspace]);

  useEffect(() => {
    if (!workspace || initializedMembersFor.current !== workspace.id) return;
    const role = user?.id ? liveMembers[user.id]?.role : undefined;
    if (role && role !== workspace.role) {
      setWorkspace((current) => (current ? { ...current, role } : current));
    }
  }, [liveMembers, user?.id, workspace]);

  const panelMembers: WorkspaceMemberSummary[] = workspace
    ? workspace.members
        .filter((member) => !removedMemberIds[member.userId])
        .map((member) => {
          const live = liveMembers[member.userId];
          return {
            ...member,
            displayName: live?.displayName ?? member.displayName,
            role: live?.role ?? member.role,
            pinStatus: member.pinStatus === "pinned" ? "missing" : member.pinStatus,
          };
        })
    : [];

  const load = useCallback(async (): Promise<void> => {
    if (!token || !user || !params.id) return;
    try {
      const loaded = await loadWorkspace(token, user, params.id);
      setWorkspace(loaded);
      setError(null);
      if (loaded.role === "owner")
        setInvites(await listWorkspaceInvites(token, loaded.id));
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not load workspace",
      );
    }
  }, [params.id, token, user]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => subscribeVerifiedPeersChanged(() => {
    void loadVerifiedFingerprints().then((fingerprints) => {
      setWorkspace((current) => current ? {
        ...current,
        members: current.members.map((member) => ({ ...member, verified: fingerprints.has(member.fingerprint) })),
      } : current);
    }).catch(() => undefined);
  }), []);

  useEffect(() => {
    const onUpdated = (event: Event): void => {
      const updated = (event as CustomEvent<WorkspaceView>).detail;
      if (updated?.id === params.id) setWorkspace(updated);
    };
    const onRotationNeeded = (event: Event): void => {
      const eventWorkspaceId = (event as CustomEvent<string>).detail;
      if (eventWorkspaceId === params.id) setWorkspace((current) => current ? { ...current, needsRotation: true } : current);
    };
    const onKicked = (event: Event): void => {
      const eventWorkspaceId = (event as CustomEvent<string>).detail;
      if (eventWorkspaceId === params.id) router.push("/workspaces");
    };
    window.addEventListener("zerocloud:workspace-updated", onUpdated);
    window.addEventListener("zerocloud:rotation-needed", onRotationNeeded);
    window.addEventListener("zerocloud:workspace-kicked", onKicked);
    return () => {
      window.removeEventListener("zerocloud:workspace-updated", onUpdated);
      window.removeEventListener("zerocloud:rotation-needed", onRotationNeeded);
      window.removeEventListener("zerocloud:workspace-kicked", onKicked);
    };
  }, [params.id, router]);

  async function makeInvite(): Promise<void> {
    if (!token || !workspace || !user) return;
    setBusy(true);
    try {
      const result = await createWorkspaceInvite(
        token,
        workspace,
        inviteRole,
        expiry,
      );
      setInviteLink(result.link);
      setQrData(
        await QRCode.toDataURL(result.link, {
          margin: 1,
          width: 180,
          color: { dark: "#eceee8", light: "#0f1110" },
        }),
      );
      setInvites((current) => [result.invite, ...current]);
      setError(null);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not create invite",
      );
    } finally {
      setBusy(false);
    }
  }

  async function revoke(inviteId: string): Promise<void> {
    if (!token || !workspace || !user) return;
    try {
      await revokeWorkspaceInvite(token, workspace.id, inviteId);
      setInvites((current) =>
        current.filter((item) => item.inviteId !== inviteId),
      );
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not revoke invite",
      );
    }
  }

  async function copyInviteLink(): Promise<void> {
    if (!inviteLink) return;
    try {
      await navigator.clipboard.writeText(inviteLink);
      setError(null);
    } catch {
      setError("Could not copy invite link");
    }
  }

  async function changeRole(
    userId: string,
    role: "editor" | "viewer",
  ): Promise<void> {
    if (!token || !workspace) return;
    try {
      await changeWorkspaceMemberRole(token, workspace.id, userId, role);
      setWorkspace((current) =>
        current
          ? {
              ...current,
              members: current.members.map((member) =>
                member.userId === userId ? { ...member, role } : member,
              ),
            }
          : current,
      );
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not change member role",
      );
    }
  }

  async function removeMember(userId: string): Promise<void> {
    if (!token || !workspace || !user) return;
    try {
      await removeWorkspaceMember(token, user, workspace, userId, async (latest) => {
        const target = latest.members.find((member) => member.userId === userId);
        const recipients = latest.members.filter((member) => member.userId !== userId);
        return new Promise<boolean>((resolve) => {
          resolveRemovalRef.current = resolve;
          setRemovalReview({ memberName: target?.displayName ?? "this member", recipients });
        });
      });
      await load();
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === "ROTATION_CANCELLED") return;
      setError(
        caught instanceof Error ? caught.message : "Could not remove member",
      );
    }
  }

  function finishRemoval(confirmed: boolean): void {
    const resolve = resolveRemovalRef.current;
    resolveRemovalRef.current = null;
    setRemovalReview(null);
    resolve?.(confirmed);
  }

  function confirmRemoval(): void {
    if (!removalReview) return;
    if (
      removalReview.recipients.some((member) => !member.verified) &&
      !window.confirm("One or more recipients are unverified. Compare each listed fingerprint through a trusted channel before proceeding.")
    ) return;
    finishRemoval(true);
  }

  async function rotateKey(): Promise<void> {
    if (!token || !workspace || !user) return;
    if (workspace.members.some((member) => member.pinStatus === "mismatch" || member.pinStatus === "invalid")) {
      setError("A member key changed: possible server tampering. Rotation is blocked.");
      return;
    }
    setBusy(true);
    try {
      await rotateWorkspaceKey(token, user, workspace, async (latest) => {
        const latestSummary = latest.members.map((member) => `${member.displayName}: ${member.verified ? "Verified" : "Unverified"} · ${formatFingerprint(member.fingerprint)}`).join("\n");
        if (!window.confirm(`Rotate the workspace key for these members?\n${latestSummary}`)) return false;
        return !latest.members.some((member) => !member.verified) || window.confirm("One or more members are unverified. Compare each listed fingerprint through a trusted channel before proceeding.");
      });
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not rotate workspace key");
    } finally {
      setBusy(false);
    }
  }

  async function leave(): Promise<void> {
    if (!token || !workspace || !window.confirm("Leave this workspace? The owner will need to rotate its key.")) return;
    try {
      await leaveWorkspace(token, workspace.id);
      workspaceKeyring.clearWorkspace(workspace.id);
      router.push("/workspaces");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not leave workspace");
    }
  }

  async function updateMemberPin(userId: string): Promise<void> {
    if (!workspace) return;
    const member = workspace.members.find((entry) => entry.userId === userId);
    if (!member || !window.confirm(`The key for ${member.displayName} changed. Verify this fingerprint out of band before replacing the saved pin:\n${formatFingerprint(member.fingerprint)}\n\nProceed with the pin update?`)) return;
    try {
      await confirmWorkspaceMemberKeyPinUpdate({ workspaceId: workspace.id, userId, fingerprint: member.fingerprint, publicKey: member.publicKey });
      await saveVerifiedFingerprint(member.fingerprint);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update the member key pin");
    }
  }

  const registerRetry = useCallback((retry: () => void): void => {
    retrySignalRef.current = retry;
  }, []);

  useEffect(() => {
    if (!showSecurityDialog) return;
    let active = true;
    setSecurityIdentity(null);
    setSecurityIdentityError(null);
    void loadLocalIdentity()
      .then((identity) => { if (active) setSecurityIdentity(identity); })
      .catch(() => { if (active) setSecurityIdentityError("Could not load this browser’s identity."); });
    return () => { active = false; };
  }, [showSecurityDialog]);

  useEffect(() => () => { resolveRemovalRef.current?.(false); }, []);

  async function copySecurityFingerprint(): Promise<void> {
    if (!securityIdentity) return;
    try {
      await navigator.clipboard.writeText(securityIdentity.fingerprint);
      setSecurityCopied(true);
      window.setTimeout(() => setSecurityCopied(false), 1500);
    } catch {
      setSecurityIdentityError("Could not copy the fingerprint.");
    }
  }

  function captureDrop(event: DragEvent<HTMLElement>): void {
    if (!Array.from(event.dataTransfer.types).includes("Files")) return;
    event.preventDefault();
    setDragging(true);
  }

  function dropFiles(event: DragEvent<HTMLElement>): void {
    if (!Array.from(event.dataTransfer.types).includes("Files")) return;
    event.preventDefault();
    setDragging(false);
    if (event.target instanceof Element && event.target.closest("[data-files-drop-zone]")) return;
    if (workspace && (workspace.role === "owner" || workspace.role === "editor")) {
      setDroppedFiles(Array.from(event.dataTransfer.files));
    }
  }

  const onlineCount = panelMembers.filter((member) =>
    member.userId === user?.id
      ? isJoined && activeWorkspaceId === workspace?.id
      : Object.values(peers).some((peer) => peer.userId === member.userId && peer.dataChannelState === "open" && peer.workspaceState === "verified"),
  ).length;
  const connectionLabel = signalStatus === "disconnected" ? "Offline" : isJoined ? "Connected" : "Connecting";

  if (!user?.fingerprint || !user.keyAlg) {
    return <main className="mx-auto max-w-3xl px-6 py-16 text-zinc-400">Workspace access requires an encryption vault.</main>;
  }

  return (
    <main
      className={"zc-page zc-workspace-page" + (dragging ? " is-dragging" : "")}
      onDragOver={captureDrop}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={dropFiles}
    >
      <nav className="zc-workspace-breadcrumb" aria-label="Breadcrumb">
        <Link href="/workspaces">WORKSPACES</Link><span>/</span><span>{workspace?.role.toUpperCase() ?? "WORKSPACE"}</span>
      </nav>

      {error && <p role="alert" className="zc-inline-error zc-workspace-error">{error}</p>}
      {!workspace && !error && (
        <section className="zc-workspace-skeleton" aria-label="Loading workspace" aria-busy="true">
          <i /><i /><i /><i /><span />
        </section>
      )}

      {workspace && user && (
        <>
          <header className="zc-workspace-heading">
            <div className="zc-workspace-title">
              <h1>{workspace.name}</h1>
              <div className="zc-workspace-connection" aria-live="polite">
                <span className={"zc-status-dot" + (connectionLabel === "Connected" ? " is-online" : "")} />
                <span>{connectionLabel}</span>
                {connectionLabel === "Offline" && <button type="button" onClick={() => retrySignalRef.current?.()}>Retry</button>}
              </div>
              {connectionLabel === "Offline" && <p className="zc-offline-note">Offline. Changes will sync when you reconnect.</p>}
              {workspace.needsRotation && <p role="status" className="zc-inline-attention">Key rotation needed to protect new content.</p>}
            </div>
            <div className="zc-workspace-actions">
              {workspace.role === "owner" && <Button variant="outline" onClick={() => setShowInviteDialog(true)}>Invite</Button>}
              {(workspace.role === "owner" || workspace.role === "editor") && <Button onClick={() => filesRef.current?.openPicker()}>Add files</Button>}
              <details className="zc-workspace-overflow" onToggle={(event) => {
                const details = event.currentTarget;
                if (!details.open || window.matchMedia("(min-width: 761px)").matches) return;
                const trigger = details.querySelector("summary");
                const panel = details.querySelector<HTMLElement>(".zc-menu-content");
                if (!trigger || !panel) return;
                const rect = trigger.getBoundingClientRect();
                const panelHeight = Math.min(panel.scrollHeight, window.innerHeight - 100);
                const belowTop = rect.bottom + 6;
                const top = belowTop + panelHeight <= window.innerHeight - 80
                  ? belowTop
                  : Math.max(12, rect.top - panelHeight - 6);
                details.style.setProperty("--zc-menu-top", `${top}px`);
                details.style.setProperty("--zc-menu-right", `${Math.max(12, window.innerWidth - rect.right)}px`);
              }}>
                <summary aria-label="Workspace options">More</summary>
                <div className="zc-menu-content">
                  <button type="button" onClick={() => setShowSecurityDialog(true)}>Security</button>
                  {workspace.role === "owner" && <button type="button" disabled={busy} onClick={() => void rotateKey()}>Rotate key</button>}
                  <button type="button" onClick={() => setShowDeleted((value) => !value)}>{showDeleted ? "Hide deleted" : "Show deleted"}</button>
                  {workspace.role !== "owner" && <button type="button" className="is-danger" onClick={() => void leave()}>Leave workspace</button>}
                </div>
              </details>
            </div>
          </header>

          <WorkspaceStats
            stats={fileStats}
            onlineCount={onlineCount}
            memberCount={panelMembers.length}
          />

          <nav className="zc-workspace-segments" aria-label="Workspace sections">
            {(["files", "members", "chat"] as const).map((section) => (
              <button
                key={section}
                type="button"
                aria-pressed={activeTab === section}
                className={activeTab === section ? "is-active" : ""}
                onClick={() => setActiveTab(section)}
              >
                {section === "files" ? "Files" : section === "members" ? "Members" : "Chat"}
                {section === "chat" && activeTab !== "chat" && chatMessages.slice(seenChatCount).some((entry) => entry.direction === "received") && <span className="zc-unread-dot" aria-label="Unread messages" />}
              </button>
            ))}
          </nav>

          <div className={"zc-workspace-layout zc-show-" + activeTab}>
            <section className="zc-workspace-files-column" aria-label="Workspace files">
              <FilesTab
                ref={filesRef}
                workspaceId={workspace.id}
                role={workspace.role}
                fingerprint={user.fingerprint}
                displayName={user.displayName}
                droppedFiles={droppedFiles}
                onDropHandled={() => setDroppedFiles(null)}
                onStatsChange={setFileStats}
                showDeleted={showDeleted}
              />
            </section>
            <WorkspacePeerPanel
              workspaceId={workspace.id}
              role={workspace.role}
              userId={user.id}
              members={panelMembers}
              keyVersion={workspace.currentKeyVersion}
              mobileSection={activeTab}
              onChangeRole={(memberId, nextRole) => void changeRole(memberId, nextRole)}
              onRemoveMember={(memberId) => void removeMember(memberId)}
              onReviewKey={(memberId) => void updateMemberPin(memberId)}
              onRetryReady={registerRetry}
            />
          </div>
        </>
      )}

      {dragging && workspace && (workspace.role === "owner" || workspace.role === "editor") && (
        <div className="zc-workspace-drop-overlay" aria-hidden="true">Drop files to add them to this workspace</div>
      )}

      <Dialog open={showInviteDialog} onClose={() => setShowInviteDialog(false)} title="Invite to workspace">
        <p className="zc-dialog-copy">Invite links keep their secret in the URL fragment; it is never sent to the server.</p>
        <div className="zc-invite-form">
          <label>Role
            <select aria-label="Invite role" value={inviteRole} onChange={(event) => setInviteRole(event.currentTarget.value as "editor" | "viewer")}>
              <option value="editor">Editor</option><option value="viewer">Viewer</option>
            </select>
          </label>
          <label>Expires
            <select aria-label="Invite expiry" value={expiry} onChange={(event) => setExpiry(event.currentTarget.value as "1h" | "24h" | "7d")}>
              <option value="1h">1 hour</option><option value="24h">24 hours</option><option value="7d">7 days</option>
            </select>
          </label>
          <Button disabled={busy} onClick={() => void makeInvite()}>{busy ? "Creating…" : "Create invite"}</Button>
        </div>
        {inviteLink && (
          <div className="zc-created-invite">
            <div><p className="zc-mono zc-invite-link">{inviteLink}</p><Button variant="outline" onClick={() => void copyInviteLink()}>Copy link</Button></div>
            {qrData && <img alt="Invite QR code" src={qrData} width={120} height={120} />}
          </div>
        )}
        <section className="zc-pending-invites" aria-label="Pending invites">
          <h3>Pending invites</h3>
          {invites.length === 0 ? <p className="zc-mono">No pending invites</p> : invites.map((invite) => (
            <div key={invite.inviteId}>
              <span>{invite.role.toUpperCase()} · expires {new Date(invite.expiresAt).toLocaleString()}</span>
              <button type="button" onClick={() => void revoke(invite.inviteId)}>Revoke</button>
            </div>
          ))}
        </section>
      </Dialog>

      <Dialog open={showSecurityDialog} onClose={() => setShowSecurityDialog(false)} title="Workspace security" className="zc-security-dialog">
        <section className="zc-security-section">
          <h3>My identity</h3>
          {securityIdentity ? <>
            <p>{securityIdentity.algorithm}</p>
            <code className="zc-mono">{formatFingerprint(securityIdentity.fingerprint)}</code>
            <Button variant="outline" onClick={() => void copySecurityFingerprint()}>{securityCopied ? "Copied" : "Copy fingerprint"}</Button>
          </> : <p role={securityIdentityError ? "alert" : "status"}>{securityIdentityError ?? "Loading identity…"}</p>}
        </section>
        <section className="zc-security-section">
          <h3>Key version</h3><p className="zc-mono">KEY v{workspace?.currentKeyVersion}</p>
        </section>
        <section className="zc-security-section">
          <h3>Member fingerprints</h3>
          {panelMembers.map((member) => <div className="zc-security-member" key={member.userId}><strong>{member.displayName} · {member.role}</strong><code className="zc-mono">{formatFingerprint(member.fingerprint)}</code><span className={member.verified ? "zc-verified-label" : "zc-mono"}>{member.verified ? "VERIFIED" : "UNVERIFIED"}</span></div>)}
        </section>
        <section className="zc-security-section">
          <h3>Browser storage</h3>
          {fileStats?.storage ? <>
            <p>{formatSize(fileStats.storage.used)} of {formatSize(fileStats.storage.quota)} used</p>
            <progress max={100} value={fileStats.storage.quota ? fileStats.storage.used / fileStats.storage.quota * 100 : 0} aria-label="Browser storage used" />
            {fileStats.storage.quota > 0 && fileStats.storage.used / fileStats.storage.quota > 0.8 && <p className="zc-storage-warning">Browser storage is above 80%.</p>}
          </> : <p>Storage usage is unavailable.</p>}
        </section>
      </Dialog>

      <Dialog open={removalReview !== null} onClose={() => finishRemoval(false)} title={"Remove " + (removalReview?.memberName ?? "member") + "?"} className="zc-removal-dialog">
        <p className="zc-removal-explanation">Removed members keep files they already received but cannot decrypt anything new.</p>
        <p className="zc-dialog-copy">The workspace key will rotate for these remaining members:</p>
        <div className="zc-removal-recipients">
          {removalReview?.recipients.map((member) => <p key={member.userId}><strong>{member.displayName}</strong><span>{member.verified ? "VERIFIED" : "UNVERIFIED"}</span><code>{formatFingerprint(member.fingerprint)}</code></p>)}
        </div>
        <div className="zc-actions">
          <Button variant="outline" onClick={() => finishRemoval(false)}>Cancel</Button>
          <Button onClick={confirmRemoval}>Remove and rotate key</Button>
        </div>
      </Dialog>
    </main>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function WorkspaceStats({ stats, onlineCount, memberCount }: {
  stats: WorkspaceFileStats | null;
  onlineCount: number;
  memberCount: number;
}) {
  const changeCounts = stats?.changes ?? Array.from({ length: 7 }, () => 0);
  const maxChanges = Math.max(1, ...changeCounts);
  const percentSynced = stats?.syncTotal ? stats.syncedCount / stats.syncTotal * 100 : 0;
  const changeTotal = changeCounts.reduce((sum, count) => sum + count, 0);
  const syncSubline = stats?.pullingCount
    ? `${stats.pullingCount} PULLING`
    : stats?.waitingCount
      ? `${stats.waitingCount} WAITING FOR A PEER`
      : stats && stats.syncedCount === stats.syncTotal
        ? "UP TO DATE"
        : stats
          ? `${Math.max(0, stats.syncTotal - stats.syncedCount)} NOT UP TO DATE`
          : "LOADING";
  return (
    <section className="zc-workspace-stats" aria-label="Workspace overview">
      <article><p className="zc-mono">FILES</p><strong>{stats ? stats.count : "—"}</strong><span className="zc-stat-subline">{stats ? formatSize(stats.localBytes).toUpperCase() + " ON THIS DEVICE" : "LOADING"}</span></article>
      <article><p className="zc-mono">ONLINE</p><strong>{onlineCount}/{memberCount}</strong><span className="zc-stat-subline">MEMBERS CONNECTED</span></article>
      <article><p className="zc-mono">SYNCED</p><strong>{stats ? stats.syncedCount + "/" + stats.syncTotal : "—"}</strong><div className="zc-stat-subline zc-sync-subline"><span>{syncSubline}</span><progress max={100} value={percentSynced} aria-label="Files synced" /></div></article>
      <article className={changeTotal === 0 ? "is-no-changes" : ""}><p className="zc-mono">CHANGES · 7 DAYS</p><strong>{stats ? changeTotal : "—"}</strong><div className="zc-stat-subline zc-change-subline"><span>{changeTotal === 0 ? "NO CHANGES IN 7 DAYS" : "CHANGES IN 7 DAYS"}</span><div className="zc-change-bars" role="img" aria-label={"Changes across the last seven days: " + changeCounts.join(", ")}>{changeCounts.map((count, index) => <ActivityBar key={index} value={count} maximum={maxChanges} today={index === changeCounts.length - 1} />)}</div></div></article>
    </section>
  );
}

export default function WorkspacePage() {
  return (
    <AuthGate requireIdentity>
      <WorkspaceDetail />
    </AuthGate>
  );
}
