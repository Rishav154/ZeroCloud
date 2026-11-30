"use client";

import { createContext, useCallback, useContext, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { useAuthStore } from "../../lib/auth/session";
import { createGoogleVault, restoreGoogleVault } from "../../lib/auth/api";
import { loadIdentityByFingerprint, saveIdentity, setActiveIdentity } from "../../lib/identity/identityStore";
import { validatePassword } from "../../lib/auth/passwordPolicy";
import { isRestoreThrottled, recordRestoreFailure, resetRestoreThrottle } from "../../lib/auth/restoreThrottle";
import { runVaultContinuations } from "../../lib/auth/vaultContinuation";

type VaultContextValue = { ensureVaultAccess: (continueAction?: () => void | Promise<void>) => Promise<void> };
const VaultContext = createContext<VaultContextValue | null>(null);

export function VaultAccessProvider({ children }: { children: ReactNode }) {
  const accessToken = useAuthStore((state) => state.accessToken);
  const user = useAuthStore((state) => state.user);
  const vault = useAuthStore((state) => state.vault);
  const setSession = useAuthStore((state) => state.setSession);
  const callbacks = useRef<Array<() => void | Promise<void>>>([]);
  const activeRequest = useRef<Promise<void> | null>(null);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);

  const finish = useCallback(async (): Promise<void> => {
    setOpen(false);
    setPassword("");
    const queued = callbacks.current.splice(0);
    try {
      await runVaultContinuations(queued);
      pendingSettlement.current?.resolve();
    } catch (caught) {
      pendingSettlement.current?.reject(caught instanceof Error ? caught : new Error("The action could not be completed."));
    } finally {
      pendingSettlement.current = null;
      activeRequest.current = null;
    }
  }, []);

  const ensureVaultAccess = useCallback(async (continueAction?: () => void | Promise<void>): Promise<void> => {
    const state = useAuthStore.getState();
    const currentUser = state.user;
    const token = state.accessToken;
    if (!currentUser || !token) throw new Error("Sign in to continue.");
    if (currentUser.fingerprint && currentUser.keyAlg) {
      const local = await loadIdentityByFingerprint(currentUser.fingerprint);
      if (local) {
        const { setActiveIdentity } = await import("../../lib/identity/identityStore");
        await setActiveIdentity(currentUser.fingerprint);
        await continueAction?.();
        return;
      }
      if (currentUser.authProvider !== "google") throw new Error("This browser’s identity is unavailable. Sign in again to restore it.");
    } else if (currentUser.authProvider !== "google") {
      throw new Error("This account has no encryption vault.");
    }
    if (continueAction) callbacks.current.push(continueAction);
    if (!activeRequest.current) {
      activeRequest.current = new Promise<void>((resolve, reject) => {
        const settle = { resolve, reject };
        // The dialog owns the pending operation; settlement happens after setup/restore.
        pendingSettlement.current = settle;
      });
      setError(null);
      setOpen(true);
    }
    return activeRequest.current;
  }, []);

  const pendingSettlement = useRef<{ resolve: () => void; reject: (error: Error) => void } | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!accessToken || !user || busy) return;
    const policyError = validatePassword(password);
    if (policyError) { setError(policyError); return; }
    const settingUp = !vault;
    if (!settingUp && isRestoreThrottled()) { setError("Could not restore this identity. Wait 30 seconds before trying again."); return; }
    setBusy(true); setError(null);
    setProgress(settingUp ? "Securing your account…" : "Restoring your identity…");
    try {
      if (settingUp) {
        const { session, identity } = await createGoogleVault({ accessToken, user, password });
        setSession(session);
        await saveIdentity(identity);
        await setActiveIdentity(identity.fingerprint);
      } else {
        await restoreGoogleVault({ accessToken, user, password });
        resetRestoreThrottle();
      }
      await finish();
    } catch (caught) {
      const failure = caught instanceof Error ? caught : new Error("Could not secure this account.");
      setError(failure.message);
      if (!settingUp && "code" in failure && failure.code === "RESTORE_FAILED" && recordRestoreFailure()) {
        setError("Could not restore this identity. Wait 30 seconds before trying again.");
        window.setTimeout(() => setError(null), 30_000);
      }
    } finally { setProgress(null); setBusy(false); }
  }

  function cancel(): void {
    setOpen(false); setPassword(""); callbacks.current = [];
    pendingSettlement.current?.reject(new Error("Vault setup was cancelled."));
    pendingSettlement.current = null; activeRequest.current = null;
  }

  return <VaultContext.Provider value={{ ensureVaultAccess }}>
    {children}
    <Dialog open={open} onClose={cancel} title={!vault ? "Create your ZeroCloud password" : "Enter your ZeroCloud password to restore your identity"}>
      <form className="space-y-4" onSubmit={(event) => void submit(event)}>
        {!vault && <p className="text-sm text-zinc-400">This password keeps your files end-to-end encrypted and lets you restore your account on a new device. You&apos;ll only be asked for it on a new device or after clearing browser data. We can&apos;t recover it for you.</p>}
        <label className="block text-sm text-zinc-300">ZeroCloud password
          <span className="mt-1 flex gap-2"><input className="min-h-11 flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2" type={showPassword ? "text" : "password"} autoComplete="new-password" minLength={12} required value={password} onChange={(event) => setPassword(event.currentTarget.value)} /><Button type="button" variant="outline" onClick={() => setShowPassword((value) => !value)}>{showPassword ? "Hide" : "Show"}</Button></span>
        </label>
        {progress && <p role="status" className="text-sm text-zinc-400">{progress}</p>}
        {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
        <div className="flex justify-end gap-2"><Button type="button" variant="outline" onClick={cancel} disabled={busy}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Working…" : vault ? "Restore identity and continue" : "Create password and continue"}</Button></div>
      </form>
    </Dialog>
  </VaultContext.Provider>;
}

export function useVaultAccess(): VaultContextValue {
  const value = useContext(VaultContext);
  if (!value) throw new Error("useVaultAccess must be used within VaultAccessProvider");
  return value;
}
