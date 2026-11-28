"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/button";
import { loadLocalIdentity, type LocalIdentity } from "../../../lib/auth/api";
import { useAuthStore } from "../../../lib/auth/session";
import { resetIdentity } from "../../../lib/identity/identityStore";

function formatFingerprint(value: string): string {
  return value.match(/.{1,4}/g)?.join(" ") ?? value;
}

export default function SecuritySettingsPage() {
  const router = useRouter();
  const clearSession = useAuthStore((state) => state.clearSession);
  const [identity, setIdentity] = useState<LocalIdentity | null>(null);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [storage, setStorage] = useState<string>("Checking browser storage…");
  const [copied, setCopied] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const copyTimer = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    void loadLocalIdentity()
      .then((value) => { if (active) setIdentity(value); })
      .catch(() => { if (active) setIdentityError("Could not load this browser’s identity."); });
    void (async () => {
      try {
        const estimate = await navigator.storage?.estimate();
        const persistent = await navigator.storage?.persisted?.();
        if (!active) return;
        if (!estimate) setStorage("Storage status is unavailable in this browser.");
        else setStorage(`${persistent ? "Persistent storage enabled" : "Browser-managed storage"} · ${formatBytes(estimate.usage ?? 0)} used`);
      } catch {
        if (active) setStorage("Storage status is unavailable in this browser.");
      }
    })();
    return () => {
      active = false;
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  async function copyFingerprint(): Promise<void> {
    if (!identity) return;
    try {
      await navigator.clipboard.writeText(identity.fingerprint);
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setIdentityError("Could not copy the fingerprint. Select and copy it instead.");
    }
  }

  async function removeIdentity(): Promise<void> {
    const confirmed = window.confirm("Remove this browser identity? Accounts and workspaces bound to it will no longer be accessible from this browser. This cannot be undone.");
    if (!confirmed) return;
    try {
      await resetIdentity();
      clearSession();
      router.replace("/login");
    } catch {
      setResetError("Could not remove the identity. Try again.");
    }
  }

  return (
    <main className="min-h-screen px-4 py-10 sm:py-14">
      <div className="mx-auto max-w-2xl">
        <Link href="/" className="text-sm text-zinc-400 hover:text-zinc-200">← ZeroCloud</Link>
        <header className="mb-8 mt-8 border-b border-zinc-800 pb-5">
          <p className="text-sm text-zinc-500">Settings</p>
          <h1 className="mt-1 text-2xl font-semibold">Security</h1>
          <p className="mt-2 text-sm text-zinc-400">Identity and storage for this browser.</p>
        </header>

        <section aria-labelledby="identity-heading" className="border-b border-zinc-800 py-6">
          <h2 id="identity-heading" className="text-base font-medium">Browser identity</h2>
          {identity ? <>
            <p className="mt-4 text-sm text-zinc-400">Algorithm</p>
            <p className="mt-1 text-sm">{identity.algorithm}</p>
            <p className="mt-4 text-sm text-zinc-400">Fingerprint</p>
            <p className="mt-1 break-all font-mono text-xs leading-6 text-violet-200">{formatFingerprint(identity.fingerprint)}</p>
            <Button type="button" variant="outline" className="mt-3 min-h-11" onClick={() => void copyFingerprint()}>{copied ? "Copied" : "Copy fingerprint"}</Button>
          </> : <p role={identityError ? "alert" : undefined} className="mt-3 text-sm text-zinc-400">{identityError ?? "Loading identity…"}</p>}
        </section>

        <section aria-labelledby="recovery-heading" className="border-b border-zinc-800 py-6">
          <h2 id="recovery-heading" className="text-base font-medium">Recovery</h2>
          <p className="mt-2 text-sm text-amber-200">Not available. This identity is stored only in this browser; clearing site data can lock you out of bound workspaces.</p>
        </section>

        <section aria-labelledby="storage-heading" className="border-b border-zinc-800 py-6">
          <h2 id="storage-heading" className="text-base font-medium">Persistent storage</h2>
          <p className="mt-2 text-sm text-zinc-400">{storage}</p>
        </section>

        <section aria-labelledby="password-heading" className="border-b border-zinc-800 py-6">
          <h2 id="password-heading" className="text-base font-medium">Password</h2>
          <p className="mt-2 text-sm text-zinc-400">Password changes are not available yet.</p>
        </section>

        <section aria-labelledby="remove-heading" className="py-6">
          <h2 id="remove-heading" className="text-base font-medium">Remove identity from this browser</h2>
          <p className="mt-2 text-sm text-zinc-400">This removes the identity and pinned verification fingerprints saved here.</p>
          {resetError && <p role="alert" className="mt-3 text-sm text-rose-300">{resetError}</p>}
          <Button type="button" variant="outline" className="mt-4 min-h-11 border-rose-900 text-rose-200 hover:bg-rose-950" onClick={() => void removeIdentity()}>Remove identity</Button>
        </section>

        <footer className="border-t border-zinc-800 pt-5 text-sm text-zinc-400">
          <Link href="/preflight" className="text-violet-300 hover:text-violet-200">Diagnostics</Link>
        </footer>
      </div>
    </main>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
