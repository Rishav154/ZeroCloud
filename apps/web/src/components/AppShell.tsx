"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useAuthStore } from "../lib/auth/session";
import { useNearbyStore } from "../lib/nearby/nearby-store";
import { AccountAvatar } from "./account/AccountAvatar";
import { AccountMenuItems } from "./account/AccountMenuItems";

export function AppShell({ children }: Readonly<{ children: React.ReactNode }>) {
  const pathname = usePathname();
  const router = useRouter();
  const user = useAuthStore((state) => state.user);
  const nearbyCount = useNearbyStore((state) => Object.keys(state.peers).length);
  const hydrate = useAuthStore((state) => state.hydrate);
  const clearSession = useAuthStore((state) => state.clearSession);
  const [accountOpen, setAccountOpen] = useState(false);
  const [accountSheet, setAccountSheet] = useState(false);
  const desktopAccountRef = useRef<HTMLDivElement>(null);
  const desktopTriggerRef = useRef<HTMLButtonElement>(null);
  const mobileTriggerRef = useRef<HTMLButtonElement>(null);
  const accountDialogRef = useRef<HTMLDialogElement>(null);
  const touchStartY = useRef<number | null>(null);

  useEffect(() => { hydrate(); }, [hydrate]);

  useEffect(() => {
    const closeMenusOnOutsidePointer = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      document.querySelectorAll<HTMLDetailsElement>(
        "details.zc-workspace-overflow[open], details.zc-file-menu[open], details.zc-member-menu[open], details.zc-menu[open]",
      ).forEach((menu) => {
        if (!menu.contains(target)) menu.open = false;
      });
      if (accountOpen && !desktopAccountRef.current?.contains(target) && !accountDialogRef.current?.contains(target)) setAccountOpen(false);
    };
    document.addEventListener("pointerdown", closeMenusOnOutsidePointer, true);
    return () => document.removeEventListener("pointerdown", closeMenusOnOutsidePointer, true);
  }, [accountOpen]);

  useEffect(() => {
    const dialog = accountDialogRef.current;
    if (!dialog) return;
    if (accountOpen && accountSheet && !dialog.open) dialog.showModal();
    if ((!accountOpen || !accountSheet) && dialog.open) dialog.close();
  }, [accountOpen, accountSheet]);

  const nearbyCurrent = pathname === "/" || pathname === "/nearby";
  const workspacesCurrent = pathname === "/workspaces" || pathname.startsWith("/w/");

  function signOut(): void {
    setAccountOpen(false);
    clearSession();
    router.push("/");
  }

  function openAccount(sheet: boolean): void {
    setAccountSheet(sheet);
    setAccountOpen(true);
  }

  function closeAccount(restoreFocus = false): void {
    setAccountOpen(false);
    if (restoreFocus) requestAnimationFrame(() => (accountSheet ? mobileTriggerRef : desktopTriggerRef).current?.focus());
  }

  return (
    <div className={`zc-app-shell${nearbyCurrent ? " zc-nearby-app" : ""}`}>
      <header className="zc-topbar">
        <Link className="zc-wordmark" href="/" aria-label="ZeroCloud home"><Image src="/logo-lockup.svg" alt="" width={210} height={48} priority unoptimized /></Link>
        <nav className="zc-main-nav" aria-label="Main navigation">
          <Link href="/" aria-current={nearbyCurrent ? "page" : undefined}>Nearby</Link>
          <Link href="/workspaces" aria-current={workspacesCurrent ? "page" : undefined}>Workspaces</Link>
        </nav>
        {!user && nearbyCurrent && <p className="zc-signin-prompt">Sign in to share and collaborate on workspace files. Nearby sharing stays direct and encrypted.</p>}
        <div className="zc-topbar-end">
          {nearbyCurrent && <span className="zc-mobile-nearby-status"><i />{nearbyCount} NEARBY</span>}
          {user ? <div className="zc-account-control" ref={desktopAccountRef}>
            <button ref={desktopTriggerRef} type="button" className="zc-account-trigger" aria-haspopup="menu" aria-expanded={accountOpen && !accountSheet} aria-controls="zc-account-popover" onClick={() => accountOpen && !accountSheet ? closeAccount() : openAccount(false)} onKeyDown={(event) => {
              if (event.key === "ArrowDown") { event.preventDefault(); openAccount(false); }
              if (event.key === "Escape" && accountOpen && !accountSheet) { event.preventDefault(); closeAccount(true); }
            }}>
              <AccountAvatar displayName={user.displayName} />
              <span className="zc-account-trigger-name">{user.displayName.trim() || "Account"}</span>
              <svg className="zc-account-chevron" aria-hidden="true" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4"/></svg>
            </button>
            {accountOpen && !accountSheet && <div id="zc-account-popover" className="zc-account-popover">
              <AccountMenuItems displayName={user.displayName} email={user.email} fingerprint={user.fingerprint} onSignOut={signOut} onDismiss={() => closeAccount(true)} onNavigate={() => closeAccount(false)} focusFirst />
            </div>}
          </div> : <Link className="zc-sign-in" href="/login">Sign in</Link>}
        </div>
      </header>

      <nav className="zc-bottom-nav" aria-label="Main navigation">
        <Link href="/" aria-current={nearbyCurrent ? "page" : undefined}>Nearby</Link>
        <Link href="/workspaces" aria-current={workspacesCurrent ? "page" : undefined}>Workspaces</Link>
        {user ? <button ref={mobileTriggerRef} type="button" aria-haspopup="dialog" aria-expanded={accountOpen && accountSheet} aria-current={pathname.startsWith("/settings/") || (accountOpen && accountSheet) ? "page" : undefined} onClick={() => accountOpen && accountSheet ? closeAccount() : openAccount(true)}>You</button> : <Link href="/login">You</Link>}
      </nav>

      <dialog ref={accountDialogRef} className={`zc-account-sheet${accountOpen && accountSheet ? " zc-account-sheet-in" : ""}`} aria-label="Account menu" onCancel={(event) => { event.preventDefault(); closeAccount(true); }} onClick={(event) => { if (event.target === event.currentTarget) closeAccount(true); }} onTouchStart={(event) => { touchStartY.current = event.touches[0]?.clientY ?? null; }} onTouchEnd={(event) => {
        const start = touchStartY.current;
        const end = event.changedTouches[0]?.clientY;
        touchStartY.current = null;
        if (start !== null && end !== undefined && end - start > 80) closeAccount(true);
      }}>
        {user && accountOpen && accountSheet && <>
          <div className="zc-account-sheet-handle" aria-hidden="true"><span /></div>
          <AccountMenuItems displayName={user.displayName} email={user.email} fingerprint={user.fingerprint} onSignOut={signOut} onDismiss={() => closeAccount(true)} onNavigate={() => closeAccount(false)} focusFirst />
        </>}
      </dialog>

      {children}
      <footer className="zc-footer" aria-label="Legal">
        <Link href="/privacy">Privacy</Link><span aria-hidden="true">·</span><Link href="/terms">Terms</Link><span aria-hidden="true">·</span><Link href="/preflight">Diagnostics</Link>
      </footer>
    </div>
  );
}
