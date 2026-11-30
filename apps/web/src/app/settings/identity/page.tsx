"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/button";
import { Dialog } from "../../../components/ui/dialog";
import { useAuthStore } from "../../../lib/auth/session";
import { getCurrentUser, loadLocalIdentity } from "../../../lib/auth/api";
import { loadVerifiedFingerprints, removeVerifiedFingerprint, resetIdentity } from "../../../lib/identity/identityStore";
import { groupFingerprint, matchesTypedDisplayName } from "../../../lib/settings/identityPresentation";

const fieldClass = "mt-1 min-h-11 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus-visible:ring-2 focus-visible:ring-zinc-200";

export default function IdentitySettingsPage() {
  const user = useAuthStore((state) => state.user);
  const accessToken = useAuthStore((state) => state.accessToken);
  const clearSession = useAuthStore((state) => state.clearSession);
  const [identity, setIdentity] = useState<Awaited<ReturnType<typeof loadLocalIdentity>>>(null);
  const [accountCreatedAt, setAccountCreatedAt] = useState<string | null>(user?.createdAt ?? null);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [storageSupported, setStorageSupported] = useState(true);
  const [storageBusy, setStorageBusy] = useState(false);
  const [storageMessage, setStorageMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  const [verified, setVerified] = useState<string[]>([]);
  const [removePeer, setRemovePeer] = useState<string | null>(null);
  const [safetyOpen, setSafetyOpen] = useState(false);
  const [removeIdentityOpen, setRemoveIdentityOpen] = useState(false);
  const [typedName, setTypedName] = useState("");
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [removingIdentity, setRemovingIdentity] = useState(false);

  useEffect(() => {
    let active = true;
    if (user?.fingerprint) void loadLocalIdentity(user.fingerprint).then((value) => { if (active) setIdentity(value); }).catch(() => { if (active) setIdentityError("Could not load this browser’s identity."); });
    if (accessToken) void getCurrentUser(accessToken).then((current) => { if (active) setAccountCreatedAt(current.user.createdAt ?? null); }).catch(() => { if (active) setIdentityError("Could not load account details. Refresh this page to try again."); });
    void refreshVerified();
    void refreshStorage();
    return () => { active = false; if (copyTimer.current) clearTimeout(copyTimer.current); };
  }, [accessToken, user?.fingerprint]);

  async function refreshVerified(): Promise<void> {
    try { setVerified([...(await loadVerifiedFingerprints())].sort()); }
    catch { setIdentityError("Could not load verified peers from this browser."); }
  }

  async function refreshStorage(): Promise<void> {
    if (!navigator.storage?.persisted) { setStorageSupported(false); setPersisted(null); return; }
    try { setStorageSupported(true); setPersisted(await navigator.storage.persisted()); }
    catch { setStorageSupported(false); setPersisted(null); }
  }

  async function requestStorage(): Promise<void> {
    if (!navigator.storage?.persist) { setStorageSupported(false); setStorageMessage("Persistent storage requests are not available in this browser."); return; }
    setStorageBusy(true); setStorageMessage(null);
    try {
      const granted = await navigator.storage.persist();
      setPersisted(granted);
      setStorageMessage(granted ? "Persistent storage is enabled for this browser." : "The browser did not grant persistent storage. You can keep using ZeroCloud, but browser cleanup may remove this identity.");
    } catch { setStorageMessage("Could not request persistent storage from this browser."); }
    finally { setStorageBusy(false); }
  }

  async function copyFingerprint(): Promise<void> {
    const value = identity?.fingerprint ?? user?.fingerprint;
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch { setIdentityError("Could not copy the fingerprint. Select and copy it instead."); }
  }

  async function confirmRemovePeer(): Promise<void> {
    if (!removePeer) return;
    try { await removeVerifiedFingerprint(removePeer); setVerified((current) => current.filter((fingerprint) => fingerprint !== removePeer)); setRemovePeer(null); }
    catch { setIdentityError("Could not remove this verification. Try again."); }
  }

  async function confirmRemoveIdentity(): Promise<void> {
    if (!user?.fingerprint || !matchesTypedDisplayName(typedName, user.displayName)) return;
    setRemovingIdentity(true); setRemoveError(null);
    try {
      await resetIdentity(user.fingerprint);
      clearSession();
      window.location.assign("/login");
    } catch { setRemoveError("Could not remove the identity from this browser. Try again."); setRemovingIdentity(false); }
  }

  const fingerprint = identity?.fingerprint ?? user?.fingerprint;
  const nameMatches = user ? matchesTypedDisplayName(typedName, user.displayName) : false;
  const formattedCreatedAt = accountCreatedAt ? new Intl.DateTimeFormat(undefined, { dateStyle: "long" }).format(new Date(accountCreatedAt)) : null;

  return (
    <div className="space-y-8">
      <header><p className="text-xs uppercase tracking-[0.16em] text-zinc-500">Settings</p><h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-100">Security and identity</h1></header>

      <section aria-labelledby="identity-heading" className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 sm:p-6">
        <h2 id="identity-heading" className="text-base font-semibold">Your identity</h2>
        {fingerprint ? <>
          <p className="mt-5 text-xs text-zinc-500">Fingerprint</p>
          <code className="mt-2 block break-all font-mono text-sm leading-7 tracking-wide text-zinc-200">{groupFingerprint(fingerprint)}</code>
          <div className="mt-3 flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={() => void copyFingerprint()}>{copied ? "Copied" : "Copy"}</Button><Button type="button" variant="outline" onClick={() => setSafetyOpen(true)}>Show safety card</Button></div>
          <dl className="mt-5 grid gap-4 border-t border-zinc-800 pt-4 sm:grid-cols-2">
            <div><dt className="text-xs text-zinc-500">Key algorithm</dt><dd className="mt-1 text-sm">{identity?.algorithm === "P-256" ? "ECDH P-256" : identity?.algorithm ?? user?.keyAlg ?? "Unavailable"}</dd></div>
            <div><dt className="text-xs text-zinc-500">Account created</dt><dd className="mt-1 text-sm">{formattedCreatedAt ?? "Date unavailable"}</dd><dd className="mt-1 text-xs text-zinc-500">From your account record.</dd></div>
          </dl>
          <p className="mt-5 border-t border-zinc-800 pt-4 text-sm text-zinc-400">Your private key never leaves this browser.</p>
        </> : <p role={identityError ? "alert" : undefined} className="mt-4 text-sm text-zinc-400">{identityError ?? "No identity is stored in this browser."}</p>}
        {identityError && fingerprint && <p role="alert" className="mt-3 text-sm text-rose-300">{identityError}</p>}
      </section>

      <section aria-labelledby="storage-heading" className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 sm:p-6">
        <h2 id="storage-heading" className="text-base font-semibold">Storage</h2>
        {!storageSupported ? <p className="mt-3 text-sm text-zinc-400">Persistent storage status is not available in this browser.</p> : persisted === null ? <p role="status" className="mt-3 text-sm text-zinc-400">Checking this browser’s storage status…</p> : persisted === true ? <p className="mt-3 text-sm text-zinc-300">Stored on this device.</p> : <div className="mt-4 rounded-xl border border-amber-800/70 bg-amber-950/20 p-4">
          <p className="text-sm text-zinc-200">Browser cleanup or low disk space can remove this identity. Without a recoverable account backup, it cannot be restored.</p>
          <Button type="button" variant="outline" className="mt-4" disabled={storageBusy} onClick={() => void requestStorage()}>{storageBusy ? "Requesting…" : "Request persistent storage"}</Button>
        </div>}
        {storageMessage && <p role="status" aria-live="polite" className="mt-3 text-sm text-zinc-400">{storageMessage}</p>}
      </section>

      <section aria-labelledby="verified-heading" className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 sm:p-6">
        <h2 id="verified-heading" className="text-base font-semibold">Verified peers</h2>
        {verified.length === 0 ? <p className="mt-3 text-sm text-zinc-400">Peers appear here after you verify them.</p> : <ul className="mt-4 divide-y divide-zinc-800">
          {verified.map((item) => <li key={item} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"><code className="font-mono text-xs leading-6 text-zinc-300">{groupFingerprint(item.slice(0, 16))}…</code><Button type="button" variant="outline" onClick={() => setRemovePeer(item)}>Remove verification</Button></li>)}
        </ul>}
      </section>

      <section aria-labelledby="danger-heading" className="rounded-2xl border border-rose-900/70 bg-zinc-900/60 p-5 sm:p-6">
        <h2 id="danger-heading" className="text-base font-semibold">Danger zone</h2>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
          <div><p className="text-sm font-medium">Remove identity from this device</p><p className="mt-1 max-w-lg text-xs leading-5 text-zinc-400">This deletes the local private key and signs you out. Files and workspaces that need this key become unreadable here. A recoverable encrypted account backup may restore it after sign-in.</p></div>
          <Button type="button" variant="outline" className="border-rose-800 text-rose-200 hover:bg-rose-950" onClick={() => { setTypedName(""); setRemoveError(null); setRemoveIdentityOpen(true); }}>Remove identity</Button>
        </div>
      </section>

      <Dialog open={safetyOpen} onClose={() => setSafetyOpen(false)} title="Identity safety card">
        <p className="text-sm text-zinc-400">Compare this fingerprint with the person beside you. Safety words are created for a live connection and are not stored as part of this identity.</p>
        <code className="break-all rounded-xl border border-zinc-800 bg-zinc-950 p-4 text-center font-mono text-lg leading-8 tracking-wider">{fingerprint ? groupFingerprint(fingerprint) : ""}</code>
      </Dialog>

      <Dialog open={removePeer !== null} onClose={() => setRemovePeer(null)} title="Remove verification?">
        <p className="text-sm text-zinc-400">This peer will be treated as unverified throughout this browser.</p>
        {removePeer && <code className="break-all font-mono text-xs text-zinc-300">{groupFingerprint(removePeer)}</code>}
        <div className="flex justify-end gap-2"><Button type="button" variant="outline" onClick={() => setRemovePeer(null)}>Cancel</Button><Button type="button" onClick={() => void confirmRemovePeer()}>Remove verification</Button></div>
      </Dialog>

      <Dialog open={removeIdentityOpen} onClose={() => { if (!removingIdentity) setRemoveIdentityOpen(false); }} title="Remove identity from this device?">
        <p className="text-sm leading-6 text-zinc-300">The private key will be deleted from this browser and you will be signed out. Files and workspaces that depend on this key will become unreadable on this device. A recoverable encrypted account backup may let you restore the identity after signing in again.</p>
        <label htmlFor="confirm-display-name" className="text-sm">Type your display name to confirm</label>
        <input id="confirm-display-name" className={fieldClass} value={typedName} onChange={(event) => setTypedName(event.target.value)} autoComplete="off" aria-describedby="confirm-name-help" />
        <p id="confirm-name-help" className="text-xs text-zinc-500">Enter “{user?.displayName}” exactly. Matching ignores spaces at the beginning and end.</p>
        {removeError && <p role="alert" className="text-sm text-rose-300">{removeError}</p>}
        <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={removingIdentity} onClick={() => setRemoveIdentityOpen(false)}>Cancel</Button><Button type="button" disabled={!nameMatches || removingIdentity} className="bg-rose-800 text-white hover:bg-rose-700" onClick={() => void confirmRemoveIdentity()}>{removingIdentity ? "Removing…" : "Remove identity and sign out"}</Button></div>
      </Dialog>
    </div>
  );
}
