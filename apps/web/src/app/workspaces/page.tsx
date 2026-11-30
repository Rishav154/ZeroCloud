"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AuthGate } from "../../components/auth/AuthGate";
import { Button } from "../../components/ui/button";
import { Dialog } from "../../components/ui/dialog";
import { useAuthStore } from "../../lib/auth/session";
import { readLibrary } from "../../lib/store/fileLibraryDb";
import { createWorkspace, listWorkspaces, type WorkspaceView } from "../../lib/workspaces/api";
import { useVaultAccess } from "../../components/auth/VaultAccessProvider";
import { GOOGLE_WORKSPACE_VAULT_NOTICE, shouldShowGoogleVaultNotice } from "../../lib/workspaces/emptyState";

type LocalFiles = { count: number; bytes: number };

function WorkspaceList() {
  const router = useRouter();
  const accessToken = useAuthStore((state) => state.accessToken);
  const user = useAuthStore((state) => state.user);
  const vault = useAuthStore((state) => state.vault);
  const { ensureVaultAccess } = useVaultAccess();
  const [workspaces, setWorkspaces] = useState<WorkspaceView[]>([]);
  const [localFiles, setLocalFiles] = useState<Record<string, LocalFiles>>({});
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);

  const refresh = useCallback(async (): Promise<void> => {
    if (!accessToken || !user) return;
    setLoading(true);
    try {
      if (vault && user?.authProvider === "google") await ensureVaultAccess();
      const next = await listWorkspaces(accessToken, user);
      setWorkspaces(next);
      setError(null);
      const snapshots = await Promise.all(next.map(async (workspace) => {
        try {
          const library = await readLibrary(workspace.id);
          const live = library.items.filter((item) => !item.entry.deleted);
          return [workspace.id, {
            count: live.length,
            bytes: live.reduce((sum, item) => sum + (item.status === "present" ? item.entry.size : 0), 0),
          }] as const;
        } catch {
          return [workspace.id, { count: 0, bytes: 0 }] as const;
        }
      }));
      setLocalFiles(Object.fromEntries(snapshots));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load workspaces");
    } finally {
      setLoading(false);
    }
  }, [accessToken, ensureVaultAccess, user, vault]);

  useEffect(() => { void refresh(); }, [refresh]);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!accessToken || !user || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await ensureVaultAccess(async () => {
        const current = useAuthStore.getState();
        if (!current.accessToken || !current.user) throw new Error("Sign in to continue.");
        const id = await createWorkspace(current.accessToken, current.user, name.trim());
        setShowCreate(false);
        router.push(`/w/${id}`);
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create workspace");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="zc-page zc-workspaces-page">
      <header className="zc-page-heading zc-workspaces-heading">
        <div>
          <p className="zc-eyebrow zc-mono">WORKSPACES</p>
          <h1>Your workspaces</h1>
        </div>
        <Button onClick={() => setShowCreate(true)}>New workspace</Button>
      </header>

      {error && !showCreate && <p role="alert" className="zc-inline-error">{error}</p>}
      <section className="zc-workspace-list" aria-label="Workspace list" aria-busy={loading}>
        {loading && Array.from({ length: 3 }, (_, index) => <div className="zc-workspace-list-skeleton" key={index} aria-hidden="true"><i /><span /><b /></div>)}
        {!loading && workspaces.length === 0 && (
          <div className="zc-workspaces-empty">
            <p>No workspaces yet. Create one to share files with your team.</p>
            {shouldShowGoogleVaultNotice(user, workspaces.length) && <p>{GOOGLE_WORKSPACE_VAULT_NOTICE}</p>}
            <Button onClick={() => setShowCreate(true)}>New workspace</Button>
          </div>
        )}
        {!loading && workspaces.map((workspace) => {
          const files = localFiles[workspace.id] ?? { count: 0, bytes: 0 };
          return (
            <Link className="zc-workspace-list-row" key={workspace.id} href={`/w/${workspace.id}`}>
              <div className="zc-workspace-list-name"><h2>{workspace.name}</h2><span className="zc-mono">{workspace.role.toUpperCase()}</span></div>
              <div className="zc-workspace-list-meta"><span>{workspace.members.length} {workspace.members.length === 1 ? "member" : "members"}</span><span>{files.count} {files.count === 1 ? "file" : "files"} on this device</span><span>{formatSize(files.bytes)}</span></div>
              <span className="zc-workspace-row-arrow" aria-hidden="true">→</span>
            </Link>
          );
        })}
      </section>

      <Dialog open={showCreate} onClose={() => setShowCreate(false)} title="New workspace">
        <form className="zc-create-workspace-form" onSubmit={(event) => void submit(event)}>
          <p>Workspace names are encrypted in your browser before the server receives them.</p>
          <label htmlFor="workspace-name">Workspace name</label>
          <input id="workspace-name" autoFocus value={name} onChange={(event) => setName(event.currentTarget.value)} maxLength={120} required />
          {error && <p role="alert" className="zc-inline-error">{error}</p>}
          <div className="zc-actions"><Button type="button" variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button><Button type="submit" disabled={busy || !name.trim()}>{busy ? "Creating…" : "Create workspace"}</Button></div>
        </form>
      </Dialog>
    </main>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function WorkspacesPage() {
  return <AuthGate><WorkspaceList /></AuthGate>;
}
