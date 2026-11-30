"use client";

import Link from "next/link";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { AccountAvatar } from "./AccountAvatar";
import { shortFingerprint } from "../../lib/account/accountMenu";

type MenuProps = {
  displayName: string | null | undefined;
  email: string;
  fingerprint: string | null | undefined;
  onSignOut: () => void;
  onDismiss: () => void;
  onNavigate: () => void;
  focusFirst?: boolean;
};

function MenuIcon({ kind }: { kind: "profile" | "security" | "sign-out" }) {
  if (kind === "profile") return <svg aria-hidden="true" viewBox="0 0 20 20"><circle cx="10" cy="6" r="3"/><path d="M4.5 17v-1.5a5.5 5.5 0 0 1 11 0V17z"/></svg>;
  if (kind === "security") return <svg aria-hidden="true" viewBox="0 0 20 20"><path d="M10 2.5 16 5v4.2c0 4-2.5 6.6-6 8.3-3.5-1.7-6-4.3-6-8.3V5z"/><path d="m7.7 9.9 1.6 1.6 3.2-3.3"/></svg>;
  return <svg aria-hidden="true" viewBox="0 0 20 20"><path d="M8 4H4v12h4M11 6l4 4-4 4M6 10h9"/></svg>;
}

export function AccountMenuItems({ displayName, email, fingerprint, onSignOut, onDismiss, onNavigate, focusFirst = false }: MenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focusFirst) menuRef.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }, [focusFirst]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? []);
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (event.key === "ArrowDown") next = current < 0 ? 0 : (current + 1) % items.length;
    else if (event.key === "ArrowUp") next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else if (event.key === "Escape") { event.preventDefault(); onDismiss(); }
    else if (event.key === " ") { event.preventDefault(); (event.target as HTMLElement).click(); }
    if (next >= 0) { event.preventDefault(); items[next]?.focus(); }
  }

  return (
    <div className="zc-account-menu-items">
      <div className="zc-account-menu-header">
        <AccountAvatar displayName={displayName} size="menu" />
        <div className="zc-account-menu-identity">
          <strong>{displayName?.trim() || "Account"}</strong>
          <span>{email}</span>
          <code>{shortFingerprint(fingerprint)}</code>
        </div>
      </div>
      <div className="zc-account-divider" role="separator" />
      <div role="menu" aria-label="Account menu items" ref={menuRef} onKeyDown={onKeyDown}>
        <Link role="menuitem" tabIndex={-1} href="/settings/profile" onClick={onNavigate}><MenuIcon kind="profile"/><span>Profile</span></Link>
        <Link role="menuitem" tabIndex={-1} href="/settings/identity" onClick={onNavigate}><MenuIcon kind="security"/><span>Security and identity</span></Link>
        <div className="zc-account-divider zc-account-menu-separator" role="separator" />
        <button role="menuitem" tabIndex={-1} type="button" onClick={onSignOut}><MenuIcon kind="sign-out"/><span>Sign out</span></button>
      </div>
    </div>
  );
}
