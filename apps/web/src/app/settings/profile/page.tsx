"use client";

import { useEffect, useState, type FormEvent } from "react";
import { passwordChangeFormSchema, displayNameSchema } from "@zerocloud/shared";
import { AccountAvatar } from "../../../components/account/AccountAvatar";
import { useNearby } from "../../../components/nearby/NearbyProvider";
import { Dialog } from "../../../components/ui/dialog";
import { Button } from "../../../components/ui/button";
import { useAuthStore } from "../../../lib/auth/session";
import { ApiError, changeAccountPassword, changeGoogleVaultPassword, updateAccountDisplayName } from "../../../lib/auth/api";
import { validatePassword } from "../../../lib/auth/passwordPolicy";
import { loadAlias } from "../../../lib/nearby/aliases";
import { useNearbyStore } from "../../../lib/nearby/nearby-store";

const inputClass = "mt-1 min-h-11 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus-visible:ring-2 focus-visible:ring-zinc-200";

export default function ProfileSettingsPage() {
  const user = useAuthStore((state) => state.user);
  const accessToken = useAuthStore((state) => state.accessToken);
  const updateUser = useAuthStore((state) => state.updateUser);
  const nearby = useNearby();
  const discoverable = useNearbyStore((state) => state.enabled);
  const [editingName, setEditingName] = useState(false);
  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [nameError, setNameError] = useState<string | null>(null);
  const [nameBusy, setNameBusy] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordMessage, setPasswordMessage] = useState<string | null>(null);

  useEffect(() => { setDisplayName(user?.displayName ?? ""); }, [user?.displayName]);

  const normalizedName = displayName.trim();
  const parsedName = displayNameSchema.safeParse(displayName);
  const nameUnchanged = normalizedName === user?.displayName;

  async function saveName(): Promise<void> {
    setNameError(null);
    if (!accessToken || !parsedName.success) { setNameError("Enter a name with 1 to 80 characters and no control characters."); return; }
    setNameBusy(true);
    try {
      const updated = await updateAccountDisplayName(accessToken, parsedName.data);
      updateUser(updated);
      setDisplayName(updated.displayName);
      setEditingName(false);
    } catch (error) {
      setNameError(error instanceof Error ? error.message : "Could not update the display name. Try again.");
    } finally { setNameBusy(false); }
  }

  async function toggleDiscoverability(): Promise<void> {
    if (discoverable) nearby.disable();
    else nearby.enable(loadAlias());
  }

  async function submitPassword(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const formElement = event.currentTarget;
    setPasswordError(null);
    setPasswordMessage(null);
    const form = new FormData(event.currentTarget);
    const parsed = passwordChangeFormSchema.safeParse({
      currentPassword: String(form.get("currentPassword") ?? ""),
      newPassword: String(form.get("newPassword") ?? ""),
      confirmNewPassword: String(form.get("confirmNewPassword") ?? ""),
    });
    if (!parsed.success) { setPasswordError(parsed.error.issues[0]?.message ?? "Check the password fields."); return; }
    const strengthError = validatePassword(parsed.data.newPassword);
    if (strengthError) { setPasswordError(strengthError); return; }
    if (!user || !accessToken) { setPasswordError("Sign in again to change your password."); return; }
    setPasswordBusy(true);
    try {
      if (user.authProvider === "google") {
        await changeGoogleVaultPassword({ accessToken, user, currentPassword: parsed.data.currentPassword, newPassword: parsed.data.newPassword });
        setPasswordMessage("Encryption password changed.");
      } else {
        const token = await changeAccountPassword({ accessToken, user, currentPassword: parsed.data.currentPassword, newPassword: parsed.data.newPassword });
        useAuthStore.getState().setSession({ accessToken: token, user, vault: true });
        setPasswordMessage("Password changed. Other sessions have been signed out.");
      }
      formElement.reset();
      setPasswordOpen(false);
    } catch (error) {
      setPasswordError(error instanceof ApiError && error.status === 429 ? "Too many password change attempts. Wait before trying again." : error instanceof Error ? error.message : "Could not change the password. Try again.");
    } finally { setPasswordBusy(false); }
  }

  return (
    <div className="space-y-8">
      <header>
        <p className="text-xs uppercase tracking-[0.16em] text-zinc-500">Settings</p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-100">Profile</h1>
      </header>

      <section aria-labelledby="account-heading" className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 sm:p-6">
        <h2 id="account-heading" className="text-base font-semibold">Account</h2>
        {user && <div className="mt-5 flex items-center gap-4">
          <AccountAvatar displayName={user.displayName} size="profile" />
          <div className="min-w-0"><p className="truncate font-medium">{user.displayName}</p><p className="mt-1 break-all text-sm text-zinc-400">{user.email}</p></div>
        </div>}

        <div className="mt-6 border-t border-zinc-800 pt-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <label htmlFor="display-name" className="text-sm font-medium">Display name</label>
              {editingName ? <>
                <input id="display-name" className={inputClass} value={displayName} maxLength={80} aria-invalid={!parsedName.success} aria-describedby="display-name-help display-name-error" onChange={(event) => { setDisplayName(event.target.value); setNameError(null); }} />
                <p id="display-name-help" className="mt-2 text-xs text-zinc-500">This name appears in your account and workspaces.</p>
                {!parsedName.success && <p id="display-name-error" role="status" aria-live="polite" className="mt-2 text-sm text-rose-300">Enter a name with 1 to 80 characters and no control characters.</p>}
                {nameError && <p role="alert" className="mt-2 text-sm text-rose-300">{nameError}</p>}
              </> : <p className="mt-1 text-sm text-zinc-300">{user?.displayName}</p>}
            </div>
            {editingName ? <div className="flex gap-2 pt-5">
              <Button type="button" variant="outline" disabled={nameBusy} onClick={() => { setDisplayName(user?.displayName ?? ""); setNameError(null); setEditingName(false); }}>Cancel</Button>
              <Button type="button" disabled={nameBusy || nameUnchanged || !parsedName.success} onClick={() => void saveName()}>{nameBusy ? "Saving…" : "Save"}</Button>
            </div> : <Button type="button" variant="outline" className="mt-0" onClick={() => setEditingName(true)}>Edit</Button>}
          </div>
          <div className="mt-5 border-t border-zinc-800 pt-4">
            <p className="text-sm font-medium">Email</p>
            <p className="mt-1 break-all text-sm text-zinc-400">{user?.email}</p>
            <p className="mt-2 text-xs text-zinc-500">Email can’t be changed yet.</p>
          </div>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800 pt-4">
            <div><p className="text-sm font-medium">{user?.authProvider === "google" ? "Encryption password" : "Password"}</p><p className="mt-1 text-xs text-zinc-500">{user?.authProvider === "google" ? "Separate from Google sign-in; protects your encrypted identity backup." : "Update the password used to sign in."}</p></div>
            {user?.authProvider === "password" || (user?.authProvider === "google" && user.fingerprint) ? <Button type="button" variant="outline" onClick={() => { setPasswordError(null); setPasswordOpen(true); }}>{user.authProvider === "google" ? "Change encryption password" : "Change password"}</Button> : <span className="text-sm text-zinc-500">Set up an encryption vault first</span>}
          </div>
          {passwordMessage && <p role="status" aria-live="polite" className="mt-3 text-sm text-emerald-300">{passwordMessage}</p>}
        </div>
      </section>

      <section aria-labelledby="nearby-heading" className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 sm:p-6">
        <h2 id="nearby-heading" className="text-base font-semibold">Nearby</h2>
        <div className="mt-4 flex items-center justify-between gap-4">
          <div><p className="text-sm font-medium">Discoverable on this network</p><p className="mt-1 max-w-md text-xs leading-5 text-zinc-400">Nearby devices can see your device alias and fingerprint while this is on.</p></div>
          <button type="button" role="switch" aria-checked={discoverable} aria-label="Discoverable on this network" onClick={() => void toggleDiscoverability()} className={`relative h-7 w-12 shrink-0 rounded-full border transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-100 ${discoverable ? "border-zinc-100 bg-zinc-100" : "border-zinc-700 bg-zinc-950"}`}><span className={`absolute top-1 h-5 w-5 rounded-full transition ${discoverable ? "left-6 bg-zinc-950" : "left-1 bg-zinc-400"}`} /></button>
        </div>
      </section>

      <Dialog open={passwordOpen} onClose={() => { if (!passwordBusy) setPasswordOpen(false); }} title={user?.authProvider === "google" ? "Change encryption password" : "Change password"}>
        <form className="grid gap-4" onSubmit={(event) => void submitPassword(event)}>
          <label className="grid gap-1.5 text-sm">{user?.authProvider === "google" ? "Current encryption password" : "Current password"}<input className={inputClass} name="currentPassword" type="password" autoComplete="current-password" required /></label>
          <label className="grid gap-1.5 text-sm">New password<input className={inputClass} name="newPassword" type="password" autoComplete="new-password" minLength={8} required /></label>
          <label className="grid gap-1.5 text-sm">Confirm new password<input className={inputClass} name="confirmNewPassword" type="password" autoComplete="new-password" minLength={8} required /></label>
          <p className="text-xs text-zinc-500">{user?.authProvider === "google" ? "This password protects your encrypted identity backup and is separate from Google sign-in." : "Use at least 8 characters and avoid common passwords."}</p>
          {passwordError && <p role="alert" aria-live="polite" className="text-sm text-rose-300">{passwordError}</p>}
          <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={passwordBusy} onClick={() => setPasswordOpen(false)}>Cancel</Button><Button type="submit" disabled={passwordBusy}>{passwordBusy ? "Changing…" : user?.authProvider === "google" ? "Change encryption password" : "Change password"}</Button></div>
        </form>
      </Dialog>
    </div>
  );
}
