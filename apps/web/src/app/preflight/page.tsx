"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { parseServerMessage, generateIdentityKeyPair } from "@zerocloud/shared";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { loadExistingIdentity } from "../../lib/identity/identityStore";
import { useAuthStore } from "../../lib/auth/session";
import { publicConfig } from "../../lib/config";
import { useNearbyStore } from "../../lib/nearby/nearby-store";
import { fetchWorkspaceIceServers } from "../../lib/webrtc/iceServers";
import { classifyRequestFailure, MAX_CHECK_ATTEMPTS, statusClass, statusLabel } from "./checks";

type CheckStatus = "checking" | "green" | "red" | "amber";
type CheckId = "secure" | "crypto" | "indexeddb" | "health" | "websocket" | "ice" | "identity" | "build" | "nearby" | "storage";
type CheckResult = { id: CheckId; title: string; status: CheckStatus; detail: string; measuredAt: number };

const titles: Record<CheckId, string> = {
  secure: "Secure context and WebCrypto",
  crypto: "Identity curve support",
  indexeddb: "IndexedDB and local storage",
  health: "Signal API and database",
  websocket: "WebSocket ping/pong",
  ice: "ICE gathering",
  identity: "Browser identity",
  build: "Build information",
  nearby: "Nearby",
  storage: "Persistent storage",
};

const initialResults = (): Record<CheckId, CheckResult> => Object.fromEntries(
  (Object.keys(titles) as CheckId[]).map((id) => [id, {
    id, title: titles[id], status: "checking", detail: "Waiting to run", measuredAt: Date.now(),
  }]),
) as Record<CheckId, CheckResult>;

export default function PreflightPage() {
  const hydrate = useAuthStore((state) => state.hydrate);
  const [results, setResults] = useState<Record<CheckId, CheckResult>>(initialResults);
  const [running, setRunning] = useState<Set<CheckId>>(new Set());
  const [copyStatus, setCopyStatus] = useState<string | null>(null);

  useEffect(() => { hydrate(); }, [hydrate]);

  const setResult = useCallback((id: CheckId, status: CheckStatus, detail: string): void => {
    setResults((previous) => ({ ...previous, [id]: { id, title: titles[id], status, detail, measuredAt: Date.now() } }));
  }, []);

  const runCheck = useCallback(async (id: CheckId): Promise<void> => {
    setRunning((previous) => new Set(previous).add(id));
    setResult(id, "checking", "Checking…");
    try {
      const result = await runCheckTask(id, (detail) => setResult(id, "amber", detail));
      setResult(id, result.status, result.detail);
    } catch (error) {
      setResult(id, "red", error instanceof Error ? error.message : "Check failed");
    } finally {
      setRunning((previous) => {
        const next = new Set(previous);
        next.delete(id);
        return next;
      });
    }
  }, [setResult]);

  const runAll = useCallback((): void => {
    for (const id of Object.keys(titles) as CheckId[]) void runCheck(id);
  }, [runCheck]);

  useEffect(() => { runAll(); }, [runAll]);

  async function copyReport(): Promise<void> {
    const report = {
      generatedAt: new Date().toISOString(),
      checks: Object.values(results).map(({ id, status, detail }) => ({ id, status, detail })),
      fingerprintShort: results.identity.detail.match(/fingerprint ([a-f0-9]{8})/i)?.[1] ?? null,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setCopyStatus("Report copied");
    } catch {
      setCopyStatus("Clipboard is unavailable in this browser");
    }
  }

  const summary = Object.values(results).every((check) => check.status === "green")
    ? "All preflight checks are green"
    : "Review amber and red checks before the demo";

  return (
    <main className="min-h-screen bg-zinc-950 px-4 py-10 text-zinc-100">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs uppercase tracking-[0.25em] text-violet-300">ZeroCloud</p>
            <h1 className="mt-2 text-3xl font-semibold">Demo preflight</h1>
            <p className="mt-2 text-sm text-zinc-400">{summary}</p>
          </div>
          <div className="flex gap-2">
            <Button onClick={runAll}>Run all</Button>
            <Button variant="outline" onClick={() => void copyReport()}>Copy report</Button>
          </div>
        </header>
        <Card className="border-zinc-800 bg-zinc-900/70">
          <CardHeader><CardTitle>Readiness checks</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {(Object.keys(titles) as CheckId[]).map((id) => {
              const check = results[id];
              return (
                <div key={id} className="flex items-center justify-between gap-4 rounded-lg border border-zinc-800 p-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full border-2 ring-2 ring-offset-2 ring-offset-zinc-900 ${statusColor(check.status)}`} />
                      <h2 className="font-medium">{check.title}</h2>
                      <span className={`ml-1 font-mono text-xs font-semibold ${statusTextColor(check.status)}`}>{statusLabel(check.status)}</span>
                    </div>
                    <p aria-live="polite" className="mt-1 break-words pl-5 text-sm text-zinc-400">
                      {id === "nearby" && !useNearbyStore.getState().enabled
                        ? <>Not checked. <Link href="/" className="text-violet-300 underline">Open Nearby</Link> to see your group id.</>
                        : check.detail}
                    </p>
                  </div>
                  <Button variant="outline" disabled={running.has(id)} onClick={() => void runCheck(id)}>
                    {running.has(id) ? "Checking…" : "Re-run"}
                  </Button>
                </div>
              );
            })}
          </CardContent>
        </Card>
        <p className="text-sm text-zinc-500">Two devices on the same network should show the same group id; if they don&apos;t, check TRUST_PROXY_HOPS.</p>
        {copyStatus && <p role="status" className="text-sm text-zinc-400">{copyStatus}</p>}
      </div>
    </main>
  );
}

async function runCheckTask(id: CheckId, onSlow: (detail: string) => void): Promise<{ status: CheckStatus; detail: string }> {
  if (id === "nearby") {
    if (!useNearbyStore.getState().enabled) return { status: "amber", detail: "Not checked. Open Nearby to see your group id. /" };
    const nearby = useNearbyStore.getState();
    if (!nearby.groupId) return { status: "amber", detail: `Nearby registration is pending; reconnecting. ${Object.keys(nearby.peers).length} device(s)` };
    return { status: "green", detail: `Group ${(nearby.groupId ?? "pending").slice(0, 6)}; ${Object.keys(nearby.peers).length} device(s)` };
  }
  if (id === "secure") {
    const secure = window.isSecureContext && Boolean(globalThis.crypto?.subtle);
    return secure
      ? { status: "green", detail: "Secure context and WebCrypto are available" }
      : { status: "red", detail: "Use HTTPS or localhost; WebCrypto requires a secure context" };
  }
  if (id === "crypto") {
    if (!window.isSecureContext || !globalThis.crypto?.subtle) return { status: "red", detail: "WebCrypto unavailable in this context" };
    const identity = await generateIdentityKeyPair();
    return { status: "green", detail: `${identity.algorithm} is available${identity.algorithm === "P-256" ? " (X25519 fallback)" : ""}` };
  }
  if (id === "indexeddb") return testIndexedDb();
  if (id === "storage") {
    const persisted = await navigator.storage?.persisted().catch(() => false) ?? false;
    return persisted
      ? { status: "green", detail: "Persistent storage: granted" }
      : { status: "amber", detail: "Persistent storage: not granted. The browser may clear local data when space is low." };
  }
  if (id === "health") return testHealth(onSlow);
  if (id === "websocket") return testWebSocket(onSlow);
  if (id === "ice") return testIce();
  if (id === "identity") {
    const identity = await loadExistingIdentity();
    if (!identity) return { status: "amber", detail: "No identity yet. Sign in to load one" };
    return { status: "green", detail: `${identity.algorithm}; fingerprint ${identity.fingerprint.slice(0, 8)}` };
  }
  const health = await fetchHealthWithRetry(onSlow);
  const webSha = process.env.NEXT_PUBLIC_BUILD_SHA ?? "local";
  const webTime = process.env.NEXT_PUBLIC_BUILD_TIME ?? "unknown";
  const signalSha = typeof health.build?.sha === "string" ? health.build.sha : "unknown";
  const signalTime = typeof health.build?.time === "string" ? health.build.time : "unknown";
  const status = webSha !== "local" && signalSha !== "unknown" ? "green" : "amber";
  return { status, detail: `Web ${webSha.slice(0, 8)} (${webTime}); signal ${signalSha.slice(0, 8)} (${signalTime})` };
}

async function testIndexedDb(): Promise<{ status: CheckStatus; detail: string }> {
  if (!("indexedDB" in window)) return { status: "red", detail: "IndexedDB is unavailable" };
  const databaseName = `zc-preflight-${crypto.randomUUID()}`;
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(databaseName, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("check");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? new Error("IndexedDB open failed"));
  });
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction("check", "readwrite");
    const store = transaction.objectStore("check");
    store.put("ok", "probe");
    const read = store.get("probe");
    read.onsuccess = () => {
      if (read.result !== "ok") {
        transaction.abort();
        reject(new Error("IndexedDB read verification failed"));
        return;
      }
      store.delete("probe");
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
  });
  database.close();
  await new Promise<void>((resolve, reject) => {
    const deletion = indexedDB.deleteDatabase(databaseName);
    deletion.onsuccess = () => resolve();
    deletion.onerror = () => reject(deletion.error ?? new Error("IndexedDB cleanup failed"));
  });
  const estimate = await navigator.storage?.estimate().catch(() => undefined);
  if (!estimate) return { status: "amber", detail: "IndexedDB read/write/delete passed; storage quota estimate unavailable" };
  const used = estimate.usage ?? 0;
  const quota = estimate.quota ?? 0;
  const percent = quota ? Math.round((used / quota) * 100) : 0;
  return { status: "green", detail: `IndexedDB write/read/delete passed; storage ${percent}% used (${formatBytes(used)} of ${formatBytes(quota)})` };
}

type HealthPayload = {
  db?: unknown;
  region?: unknown;
  _latencyMs?: number;
  _slowFirstMs?: number;
  build?: { sha?: unknown; time?: unknown };
};

async function fetchHealthWithRetry(onSlow: (detail: string) => void = () => undefined): Promise<HealthPayload> {
  const origin = new URL(publicConfig.NEXT_PUBLIC_API_URL).origin;
  let lastError: unknown;
  let slowFirstMs: number | undefined;
  for (let attempt = 0; attempt < MAX_CHECK_ATTEMPTS; attempt += 1) {
    const started = performance.now();
    try {
      const response = await fetch(`${origin}/api/status`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
      const elapsed = Math.round(performance.now() - started);
      if (elapsed > 3000) {
        slowFirstMs ??= elapsed;
        onSlow(`Slow response (${elapsed} ms), possibly a cold start. Re-measuring once…`);
        if (attempt < 2) { await sleep(1000 * 2 ** attempt); continue; }
      }
      const body: unknown = await response.json();
      if (!body || typeof body !== "object") throw new Error("Health response was invalid");
      const value = body as HealthPayload;
      if (response.status >= 400) throw new Error(classifyRequestFailure({ corsProbeResolved: false, websocketReachable: false, httpStatus: response.status }));
      if (value.db === "up" || value.db === "down") return { ...value, _latencyMs: elapsed, ...(slowFirstMs ? { _slowFirstMs: slowFirstMs } : {}) };
      if (value.db === "waking") lastError = new Error("Database is waking up");
      else return { ...value, _latencyMs: elapsed, ...(slowFirstMs ? { _slowFirstMs: slowFirstMs } : {}) };
    } catch (error) {
      lastError = error;
      if (error instanceof TypeError) break;
    }
    if (attempt < 2) await sleep(1000 * 2 ** attempt);
  }
    if (lastError instanceof Error && (lastError.name === "TimeoutError" || lastError.name === "AbortError")) {
      throw new Error(classifyRequestFailure({ corsProbeResolved: false, websocketReachable: false, timedOut: true }));
    }
  if (lastError instanceof TypeError) {
    const probe = await fetch(`${origin}/api/status`, { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(3000) }).then(() => true, () => false);
    const wsReachable = probe ? false : await pingWebSocket().then(() => true, () => false);
    throw new Error(classifyRequestFailure({ corsProbeResolved: probe, websocketReachable: wsReachable }));
  }
  throw lastError instanceof Error ? lastError : new Error("Signal API request failed");
}

async function testHealth(onSlow: (detail: string) => void): Promise<{ status: CheckStatus; detail: string }> {
  const started = performance.now();
  const health = await fetchHealthWithRetry(onSlow);
  const latency = Math.round(performance.now() - started);
  const db = health.db;
  const dbStatus = db === "up" ? "green" : db === "waking" ? "amber" : "red";
  const state = db === "up" ? "database up" : `database ${String(db)}`;
  const region = typeof health.region === "string" ? `; region ${health.region}` : "";
  const cold = typeof (health as HealthPayload & { _slowFirstMs?: number })._slowFirstMs === "number" ? `; first request was slow (cold start)` : "";
  const warmLatency = typeof (health as HealthPayload & { _latencyMs?: number })._latencyMs === "number"
    ? (health as HealthPayload & { _latencyMs: number })._latencyMs
    : latency;
  return { status: dbStatus, detail: `/api/status ${warmLatency} ms; ${state}${region}${cold}` };
}

async function testWebSocket(onSlow: (detail: string) => void): Promise<{ status: CheckStatus; detail: string }> {
  let latency: number;
  try { latency = await pingWebSocket(); }
  catch (error) { throw error instanceof Error ? error : new Error("WebSocket ping failed"); }
  if (latency > 3000) {
    onSlow(`Slow response (${latency} ms), possibly a cold start. Re-measuring once…`);
    const warm = await pingWebSocket();
    return { status: warm > 3000 ? "amber" : "green", detail: `Ping/pong ${warm} ms${warm <= 3000 ? "; first request was slow (cold start)" : "; still slow"}` };
  }
  return { status: "green", detail: `Ping/pong ${latency} ms` };
}

function pingWebSocket(): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(publicConfig.NEXT_PUBLIC_SIGNAL_URL);
    const timestamp = Date.now();
    let settled = false;
    const timeout = setTimeout(() => finish(new Error("WebSocket ping timed out")), 10_000);
    function finish(error?: Error, latency?: number): void {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      socket.close();
      if (error) reject(error);
      else resolve(latency ?? 0);
    }
    socket.addEventListener("open", () => socket.send(JSON.stringify({ type: "ping", ts: timestamp })));
    socket.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (typeof event.data !== "string") return;
      const parsed = parseServerMessage(event.data);
      if (parsed.success && parsed.data.type === "pong" && parsed.data.ts === timestamp) {
        finish(undefined, Math.round(performance.now() - started));
      }
    });
    socket.addEventListener("error", () => finish(new Error("Could not connect to the signalling WebSocket")));
    socket.addEventListener("close", () => { if (!settled) finish(new Error("WebSocket closed before pong")); });
    const started = performance.now();
  });
}

async function testIce(): Promise<{ status: CheckStatus; detail: string }> {
  const iceServers: RTCIceServer[] = publicConfig.NEXT_PUBLIC_STUN_URLS
    .split(",").map((urls) => urls.trim()).filter(Boolean).map((urls) => ({ urls }));
  const accessToken = useAuthStore.getState().accessToken;
  if (accessToken) {
    try { iceServers.push(...(await fetchWorkspaceIceServers(accessToken)).iceServers); } catch { /* STUN gathering can still report connectivity */ }
  }
  const connection = new RTCPeerConnection({
    iceServers,
    ...(publicConfig.NEXT_PUBLIC_FORCE_RELAY === "true" ? { iceTransportPolicy: "relay" as const } : {}),
  });
  const candidates = new Set<RTCIceCandidateType>();
  connection.createDataChannel("preflight");
  const gathered = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 15_000);
    connection.addEventListener("icecandidate", (event) => {
      if (event.candidate?.type) candidates.add(event.candidate.type);
      if (!event.candidate) { clearTimeout(timer); resolve(); }
    });
  });
  const offer = await connection.createOffer();
  await connection.setLocalDescription(offer);
  await gathered;
  connection.close();
  const shown = ["host", "srflx", "relay"].filter((value) => candidates.has(value as RTCIceCandidateType));
  if (!candidates.has("srflx") && !candidates.has("relay")) return { status: "red", detail: `No server-reflexive or relay candidate; gathered ${shown.join(", ") || "none"}` };
  if (!candidates.has("relay")) return { status: "amber", detail: `Gathered ${shown.join(", ")}; no relay candidate` };
  return { status: "green", detail: `Gathered ${shown.join(", ")}; relay is available` };
}

function statusColor(status: CheckStatus): string { return statusClass(status); }
function statusTextColor(status: CheckStatus): string { return status === "green" ? "text-emerald-300" : status === "red" ? "text-rose-300" : "text-amber-300"; }

function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(1)} ${units[index]}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
