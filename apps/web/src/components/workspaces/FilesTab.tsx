"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useImperativeHandle,
  type Ref,
} from "react";
import { MAX_FILE_SIZE, MAX_FILES_PER_WORKSPACE } from "@zerocloud/shared";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import {
  deleteLocalFile,
  readBlob,
  readLibrary,
  saveLocalFile,
  type LibraryItem,
} from "../../lib/store/fileLibraryDb";
import {
  publishLocalFileChange,
  requestFileRetry,
  requestViewerForgery,
} from "../../lib/sync/syncEvents";
import { useSyncStore } from "../../lib/sync/sync-store";
import { usePeerStore } from "../../lib/peer-store";

type PendingConflict = { file: File; existing: LibraryItem["entry"] };

export type WorkspaceFileStats = {
  count: number;
  localBytes: number;
  syncedCount: number;
  syncTotal: number;
  pullingCount: number;
  waitingCount: number;
  changes: number[];
  storage: { used: number; quota: number } | null;
};

export type FilesTabHandle = { openPicker: () => void };

type FilesTabProps = {
  workspaceId: string;
  role: "owner" | "editor" | "viewer";
  fingerprint: string;
  displayName: string;
  droppedFiles?: File[] | null;
  onDropHandled?: () => void;
  onStatsChange?: (stats: WorkspaceFileStats) => void;
  showDeleted?: boolean;
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function relativeTime(timestamp: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

function hashToHex(digest: ArrayBuffer): string {
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function FilesTab({
  workspaceId,
  role,
  fingerprint,
  displayName,
  droppedFiles,
  onDropHandled,
  onStatsChange,
  showDeleted = false,
  ref,
}: FilesTabProps & { ref?: Ref<FilesTabHandle> }) {
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [preparing, setPreparing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [usage, setUsage] = useState<{ used: number; quota: number } | null>(
    null,
  );
  const [simulateQuotaFailure, setSimulateQuotaFailure] = useState(false);
  const [conflict, setConflict] = useState<PendingConflict | null>(null);
  const [queuedFiles, setQueuedFiles] = useState<File[]>([]);
  const [replaceFileId, setReplaceFileId] = useState<string | null>(null);
  const [simulationRunning, setSimulationRunning] = useState(false);
  const simulationCancelled = useRef(false);
  const syncFiles = useSyncStore((state) => state.files);
  const peers = usePeerStore((state) => state.peers);
  const stableFileStatuses = Object.entries(syncFiles)
    .filter(([, file]) => file.status !== "pulling")
    .map(([fileId, file]) => `${fileId}:${file.status}`)
    .sort()
    .join("|");
  const pickerRef = useRef<HTMLInputElement>(null);
  const replacementRef = useRef<HTMLInputElement>(null);
  const uploadFilesRef = useRef(uploadFiles);
  uploadFilesRef.current = uploadFiles;
  useImperativeHandle(ref, () => ({ openPicker: () => pickerRef.current?.click() }), []);
  const canWrite = role === "owner" || role === "editor";

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const library = await readLibrary(workspaceId);
      setItems(library.items);
      if (navigator.storage?.estimate) {
        const estimate = await navigator.storage.estimate();
        if (estimate.usage !== undefined && estimate.quota !== undefined) {
          setUsage({ used: estimate.usage, quota: estimate.quota });
        }
      }
      setError(null);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not read local files",
      );
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    return () => {
      simulationCancelled.current = true;
    };
  }, []);

  useEffect(() => {
    if (stableFileStatuses) void refresh();
  }, [refresh, stableFileStatuses]);

  const dropHandledRef = useRef(onDropHandled);
  dropHandledRef.current = onDropHandled;
  useEffect(() => {
    if (!droppedFiles?.length) return;
    void uploadFilesRef.current(droppedFiles).finally(() => dropHandledRef.current?.());
  }, [droppedFiles]);

  useEffect(() => {
    const liveItems = items.filter((item) => !item.entry.deleted);
    const pullingCount = liveItems.filter((item) => item.status === "missing" && syncFiles[item.entry.fileId]?.status === "pulling").length;
    const connectedPeers = Object.values(peers).filter((peer) => peer.dataChannelState === "open" && peer.workspaceState === "verified").length;
    const waitingCount = connectedPeers === 0
      ? liveItems.filter((item) => item.status === "missing" && syncFiles[item.entry.fileId]?.status !== "failed").length
      : liveItems.filter((item) => item.status === "missing" && syncFiles[item.entry.fileId]?.status === "queued").length;
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - 6);
    const changes = Array.from({ length: 7 }, () => 0);
    for (const item of items) {
      const day = new Date(item.entry.modifiedAt);
      day.setHours(0, 0, 0, 0);
      const index = Math.round((day.getTime() - start.getTime()) / 86_400_000);
      if (index >= 0 && index < changes.length) changes[index] = (changes[index] ?? 0) + 1;
    }
    onStatsChange?.({
      count: liveItems.length,
      localBytes: liveItems.reduce((sum, item) => sum + (item.status === "present" ? item.entry.size : 0), 0),
      syncedCount: liveItems.filter((item) => item.status === "present").length,
      syncTotal: liveItems.length,
      pullingCount,
      waitingCount,
      changes,
      storage: usage,
    });
  }, [items, onStatsChange, peers, syncFiles, usage]);

  const visibleItems = useMemo(() => {
    const shown = items.filter((item) => showDeleted || !item.entry.deleted);
    const liveNameCounts = new Map<string, number>();
    for (const item of items) {
      if (!item.entry.deleted) {
        liveNameCounts.set(
          item.entry.name,
          (liveNameCounts.get(item.entry.name) ?? 0) + 1,
        );
      }
    }
    return shown.map((item) => ({
      ...item,
      displayName:
        !item.entry.deleted && (liveNameCounts.get(item.entry.name) ?? 0) > 1
          ? `${item.entry.name} (from ${item.entry.authorName})`
          : item.entry.name,
    }));
  }, [items, showDeleted]);

  async function storeFile(
    file: File,
    mode: "create" | "replace",
    fileId?: string,
  ): Promise<void> {
    if (!canWrite) {
      setError("Viewers cannot change workspace files");
      return;
    }
    if (file.size > MAX_FILE_SIZE) {
      setError(`${file.name} exceeds the 500 MB limit`);
      return;
    }
    setPreparing(file.name);
    setError(null);
    try {
      const sha256 = hashToHex(
        await crypto.subtle.digest("SHA-256", await file.arrayBuffer()),
      );
      const entry = await saveLocalFile(
        {
          workspaceId,
          role,
          mode,
          metadata: {
            fileId: fileId ?? crypto.randomUUID(),
            name: file.name,
            size: file.size,
            sha256,
            author: fingerprint,
            authorName: displayName,
            modifiedAt: Date.now(),
          },
          blob: file,
        },
        process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_DEV_TOOLS === "true" && simulateQuotaFailure
          ? {
              afterBlobPut: () => {
                throw new DOMException(
                  "Simulated browser storage quota",
                  "QuotaExceededError",
                );
              },
            }
          : {},
      );
      publishLocalFileChange(workspaceId, entry);
      await refresh();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : `Could not save ${file.name}`,
      );
    } finally {
      setPreparing(null);
    }
  }

  async function uploadFiles(
    files: File[],
    explicitFileId?: string,
  ): Promise<void> {
    if (!canWrite) {
      setError("Viewers cannot change workspace files");
      return;
    }
    try {
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        if (!file) continue;
        const latestItems = (await readLibrary(workspaceId)).items;
        setItems(latestItems);
        const existing = explicitFileId
          ? latestItems.find((item) => item.entry.fileId === explicitFileId)
              ?.entry
          : latestItems.find(
              (item) => !item.entry.deleted && item.entry.name === file.name,
            )?.entry;
        if (explicitFileId && existing) {
          await storeFile(file, "replace", existing.fileId);
          continue;
        }
        if (existing) {
          setConflict({ file, existing });
          setQueuedFiles(files.slice(index + 1));
          return;
        }
        await storeFile(file, "create");
      }
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not prepare selected files",
      );
    }
  }

  async function resolveConflict(choice: "replace" | "keep"): Promise<void> {
    if (!conflict) return;
    const pending = conflict;
    const rest = queuedFiles;
    setConflict(null);
    setQueuedFiles([]);
    await storeFile(
      pending.file,
      choice === "replace" ? "replace" : "create",
      choice === "replace" ? pending.existing.fileId : undefined,
    );
    if (rest.length) await uploadFiles(rest);
  }

  async function download(item: LibraryItem): Promise<void> {
    try {
      const blob = await readBlob(
        workspaceId,
        item.entry.fileId,
        item.entry.sha256,
      );
      if (!blob) {
        await refresh();
        setError(
          "This file is missing locally. It will be available after sync is added.",
        );
        return;
      }
      downloadBlob(blob, item.entry.name);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not download this file",
      );
    }
  }

  async function remove(item: LibraryItem): Promise<void> {
    if (
      !canWrite ||
      !window.confirm(
        `Delete “${item.entry.name}” from this workspace library?`,
      )
    )
      return;
    try {
      const entry = await deleteLocalFile(
        workspaceId,
        item.entry.fileId,
        role,
        {
          author: fingerprint,
          authorName: displayName,
          modifiedAt: Date.now(),
        },
      );
      publishLocalFileChange(workspaceId, entry);
      await refresh();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not delete this file",
      );
    }
  }

  async function simulateRandomOps(): Promise<void> {
    if (!canWrite || simulationRunning) return;
    simulationCancelled.current = false;
    setSimulationRunning(true);
    setError(null);
    const deadline = Date.now() + 60_000;
    try {
      while (!simulationCancelled.current && Date.now() < deadline) {
        const library = await readLibrary(workspaceId);
        const live = library.items.filter(
          (item) => !item.entry.deleted && item.status === "present",
        );
        const op = Math.random();
        let changed: LibraryItem["entry"] | null = null;
        if (op < 0.35 && library.items.length < MAX_FILES_PER_WORKSPACE) {
          const file = new File(
            [`random sync sample ${crypto.randomUUID()}\n`],
            `sample-${crypto.randomUUID().slice(0, 8)}.txt`,
            { type: "text/plain", lastModified: Date.now() },
          );
          const sha256 = hashToHex(
            await crypto.subtle.digest("SHA-256", await file.arrayBuffer()),
          );
          changed = await saveLocalFile({
            workspaceId,
            role,
            mode: "create",
            metadata: {
              fileId: crypto.randomUUID(),
              name: file.name,
              size: file.size,
              sha256,
              author: fingerprint,
              authorName: displayName,
              modifiedAt: Date.now(),
            },
            blob: file,
          });
        } else if (live.length > 0 && op < 0.68) {
          const target = live[Math.floor(Math.random() * live.length)];
          if (target) {
            changed = await deleteLocalFile(
              workspaceId,
              target.entry.fileId,
              role,
              {
                author: fingerprint,
                authorName: displayName,
                modifiedAt: Date.now(),
              },
            );
          }
        } else if (live.length > 0) {
          const target = live[Math.floor(Math.random() * live.length)];
          if (target) {
            const file = new File(
              [`replacement ${crypto.randomUUID()}\n`],
              target.entry.name,
              { type: "text/plain", lastModified: Date.now() },
            );
            const sha256 = hashToHex(
              await crypto.subtle.digest("SHA-256", await file.arrayBuffer()),
            );
            changed = await saveLocalFile({
              workspaceId,
              role,
              mode: "replace",
              metadata: {
                fileId: target.entry.fileId,
                name: file.name,
                size: file.size,
                sha256,
                author: fingerprint,
                authorName: displayName,
                modifiedAt: Date.now(),
              },
              blob: file,
            });
          }
        }
        if (changed) publishLocalFileChange(workspaceId, changed);
        await new Promise<void>((resolve) => window.setTimeout(resolve, 1000));
      }
      if (!simulationCancelled.current) await refresh();
    } catch (caught) {
      if (!simulationCancelled.current) {
        setError(
          caught instanceof Error
            ? caught.message
            : "Random sync simulation failed",
        );
      }
    } finally {
      if (!simulationCancelled.current) setSimulationRunning(false);
    }
  }

  const liveCount = items.filter((item) => !item.entry.deleted).length;
  const totalBytes = items.filter((item) => !item.entry.deleted).reduce((sum, item) => sum + item.entry.size, 0);

  return (
    <section className="zc-files-card" aria-labelledby="files-title">
      <header className="zc-files-card-header">
        <h2 id="files-title">Files</h2>
        <p className="zc-mono">{liveCount} FILES · {formatSize(totalBytes)}</p>
      </header>

      {error && <p role="alert" className="zc-inline-error">{error}</p>}
      {preparing && <p role="status" className="zc-files-progress-copy">Preparing {preparing}…</p>}

      <input
        ref={pickerRef}
        data-workspace-file-picker
        className="hidden"
        type="file"
        multiple
        onChange={(event) => {
          const selected = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          void uploadFiles(selected);
        }}
      />
      <input
        ref={replacementRef}
        className="hidden"
        type="file"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          const id = replaceFileId;
          event.currentTarget.value = "";
          setReplaceFileId(null);
          if (file && id) void uploadFiles([file], id);
        }}
      />

      <Dialog open={conflict !== null} onClose={() => { setConflict(null); setQueuedFiles([]); }} title="File name conflict">
        <p className="zc-dialog-copy">“{conflict?.file.name}” already exists. Replace the existing file or keep both?</p>
        <div className="zc-actions">
          <Button onClick={() => void resolveConflict("replace")}>Replace existing</Button>
          <Button variant="outline" onClick={() => void resolveConflict("keep")}>Keep both</Button>
          <Button variant="outline" onClick={() => { setConflict(null); setQueuedFiles([]); }}>Cancel</Button>
        </div>
      </Dialog>

      {(process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_DEV_TOOLS === "true") && <div className="zc-file-dev-tools">
        {process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_DEV_TOOLS === "true" && canWrite && (
          <Button variant="outline" disabled={simulationRunning} onClick={() => void simulateRandomOps()}>
            {simulationRunning ? "Simulating…" : "Simulate random ops"}
          </Button>
        )}
        {process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_DEV_TOOLS === "true" &&
          role === "viewer" && process.env.NEXT_PUBLIC_DEBUG_FORGE_VIEWER === "true" && (
            <Button variant="outline" onClick={() => requestViewerForgery(workspaceId)}>Forge viewer delta</Button>
          )}
        {process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_DEV_TOOLS === "true" && (
          <label className="zc-dev-toggle">
            <input type="checkbox" checked={simulateQuotaFailure} onChange={(event) => setSimulateQuotaFailure(event.currentTarget.checked)} />
            Simulate quota failure
          </label>
        )}
      </div>}

      <div className="zc-file-list" role="list">
        {loading && Array.from({ length: 4 }, (_, index) => (
          <div className="zc-file-skeleton" key={index} aria-hidden="true"><i /><span /><b /></div>
        ))}
        {!loading && visibleItems.map((item) => {
          const fileSync = syncFiles[item.entry.fileId];
          const fileIsMissing = item.status === "missing";
          const pulling = fileIsMissing && fileSync?.status === "pulling";
          const failed = fileIsMissing && fileSync?.status === "failed";
          const extension = item.entry.name.includes(".") ? item.entry.name.split(".").pop()?.slice(0, 4).toUpperCase() ?? "FILE" : "FILE";
          const status = item.entry.deleted
            ? "Deleted"
            : item.status === "present"
              ? "On this device"
              : pulling
              ? "Pulling " + Math.round(fileSync.progress * 100) + "%"
              : fileIsMissing && fileSync?.status === "queued"
                ? "Queued"
                : failed
                  ? "Failed"
                  : "Not on this device";
          return (
            <article className="zc-file-row" role="listitem" key={item.entry.fileId}>
              <span className="zc-file-type" aria-hidden="true">{extension}</span>
              <div className="zc-file-main">
                <strong title={item.displayName}>{item.displayName}</strong>
                <p className="zc-mono">{item.entry.authorName} · {relativeTime(item.entry.modifiedAt)} · {formatSize(item.entry.size)}</p>
              </div>
              <div className={"zc-file-status" + (failed ? " is-failed" : "")}>
                {pulling ? (
                  <>
                    <span>{status}</span>
                    <progress value={Math.max(0, Math.min(100, fileSync?.progress ?? 0) * 100)} max={100} aria-label={"Sync progress for " + item.entry.name} />
                  </>
                ) : failed ? (
                  <>
                    <span>{status}</span>
                    <button type="button" onClick={() => requestFileRetry(workspaceId, item.entry.fileId)}>Retry</button>
                  </>
                ) : (
                  <span>{status === "On this device" ? <><i aria-hidden="true">✓</i> {status}</> : status === "Not on this device" ? <>— {status}</> : status}</span>
                )}
              </div>
              <details className="zc-file-menu">
                <summary aria-label={"Actions for " + item.entry.name}>More</summary>
                <div className="zc-file-menu-content">
                  {!item.entry.deleted && <button type="button" onClick={() => void download(item)}>Download</button>}
                  {!item.entry.deleted && canWrite && (
                    <button type="button" disabled={preparing !== null} onClick={() => { setReplaceFileId(item.entry.fileId); replacementRef.current?.click(); }}>Replace</button>
                  )}
                  {!item.entry.deleted && canWrite && <button type="button" className="is-danger" onClick={() => void remove(item)}>Delete</button>}
                </div>
              </details>
            </article>
          );
        })}
        {!loading && visibleItems.length === 0 && (
          <div className="zc-files-empty">
            <p>{showDeleted ? "No deleted files to show." : "No files yet. Add files to share them with this workspace."}</p>
            {canWrite && <Button onClick={() => pickerRef.current?.click()}>Add files</Button>}
          </div>
        )}
      </div>
    </section>
  );
}
