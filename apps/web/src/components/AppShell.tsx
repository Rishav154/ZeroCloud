"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { useAuthStore } from "../lib/auth/session";
import { useNearbyStore } from "../lib/nearby/nearby-store";
import { resetIdentity } from "../lib/identity/identityStore";

export function AppShell({ children }: Readonly<{ children: React.ReactNode }>) {
  const pathname = usePathname();
  const router = useRouter();
  const user = useAuthStore((state) => state.user);
  const nearbyCount = useNearbyStore((state) => Object.keys(state.peers).length);
  const hydrate = useAuthStore((state) => state.hydrate);
  const clearSession = useAuthStore((state) => state.clearSession);
  const fingerprint = useAuthStore((state) => state.user?.fingerprint ?? null);
  const authProvider = useAuthStore((state) => state.user?.authProvider ?? "password");

  useEffect(() => { hydrate(); }, [hydrate]);

  useEffect(() => {
    const closeMenusOnOutsidePointer = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      document.querySelectorAll<HTMLDetailsElement>(
        "details.zc-account-menu[open], details.zc-workspace-overflow[open], details.zc-file-menu[open], details.zc-member-menu[open], details.zc-menu[open]",
      ).forEach((menu) => {
        if (!menu.contains(target)) menu.open = false;
      });
    };
    document.addEventListener("pointerdown", closeMenusOnOutsidePointer, true);
    return () => document.removeEventListener("pointerdown", closeMenusOnOutsidePointer, true);
  }, []);

  const nearbyCurrent = pathname === "/" || pathname === "/nearby";
  const workspacesCurrent = pathname === "/workspaces" || pathname.startsWith("/w/");

  function signOut(): void {
    clearSession();
    router.push("/");
  }

  async function signOutAndRemoveIdentity(): Promise<void> {
    if (!fingerprint || !window.confirm(authProvider === "google" ? "You can restore this identity later with your ZeroCloud password." : "You can restore it by signing in again with your password.")) return;
    try {
      await resetIdentity(fingerprint);
      clearSession();
      router.push("/");
    } catch {
      window.alert("Could not remove this identity from the browser. Try again.");
    }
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
          {user ? <details className="zc-account-menu">
            <summary>{user.displayName ?? "Account"}</summary>
            <div className="zc-account-popover">
              <Link href="/settings/security">Security settings</Link>
              <button type="button" onClick={signOut}>Sign out</button>
              {user.fingerprint && <button type="button" onClick={() => void signOutAndRemoveIdentity()}>Sign out and remove my identity from this browser</button>}
              <Link href="/preflight">Diagnostics</Link>
            </div>
          </details> : <Link className="zc-sign-in" href="/login">Sign in</Link>}
        </div>
      </header>

      <nav className="zc-bottom-nav" aria-label="Main navigation">
        <Link href="/" aria-current={nearbyCurrent ? "page" : undefined}>Nearby</Link>
        <Link href="/workspaces" aria-current={workspacesCurrent ? "page" : undefined}>Workspaces</Link>
        <Link href={user ? "/settings/security" : "/login"}>You</Link>
      </nav>

      {children}
      <footer className="zc-footer" aria-label="Legal">
        <Link href="/privacy">Privacy</Link><span aria-hidden="true">·</span><Link href="/terms">Terms</Link>
      </footer>
    </div>
  );
}
