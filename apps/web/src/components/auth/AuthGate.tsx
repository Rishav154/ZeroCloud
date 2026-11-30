"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useAuthStore } from "../../lib/auth/session";
import { useVaultAccess } from "./VaultAccessProvider";

export function AuthGate({ children, requireIdentity = false }: { children: ReactNode; requireIdentity?: boolean }) {
  const router = useRouter();
  const ready = useAuthStore((state) => state.ready);
  const accessToken = useAuthStore((state) => state.accessToken);
  const vault = useAuthStore((state) => state.vault);
  const hydrate = useAuthStore((state) => state.hydrate);
  const { ensureVaultAccess } = useVaultAccess();
  const [identityReady, setIdentityReady] = useState(!requireIdentity);
  const [identityError, setIdentityError] = useState<string | null>(null);

  useEffect(() => {
    if (!ready) hydrate();
  }, [hydrate, ready]);

  useEffect(() => {
    if (ready && !accessToken) router.replace("/login?returnTo=%2Fworkspaces");
  }, [accessToken, ready, router]);

  useEffect(() => {
    if (!ready || !accessToken || !requireIdentity) return;
    let active = true;
    void ensureVaultAccess().then(() => { if (active) { setIdentityReady(true); setIdentityError(null); } }).catch((caught: unknown) => { if (active) { setIdentityReady(false); setIdentityError(caught instanceof Error ? caught.message : "Could not restore workspace access."); } });
    return () => { active = false; };
  }, [accessToken, ensureVaultAccess, ready, requireIdentity]);

  if (!ready || !accessToken) {
    return (
      <main className="mx-auto max-w-3xl px-6 py-16 text-zinc-400">
        Loading account…
      </main>
    );
  }
  if (requireIdentity && (!vault || !identityReady)) return <main className="mx-auto max-w-3xl px-6 py-16 text-zinc-400"><p>{identityError ?? "Preparing your encrypted workspace access…"}</p><button className="mt-4 text-violet-300" onClick={() => void ensureVaultAccess().then(() => { setIdentityReady(true); setIdentityError(null); }).catch((caught: unknown) => setIdentityError(caught instanceof Error ? caught.message : "Could not restore workspace access."))}>{vault ? "Restore identity" : "Create encryption vault"}</button></main>;
  return children;
}
