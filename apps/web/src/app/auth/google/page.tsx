"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "../../../components/ui/card";
import { exchangeGoogleTicket } from "../../../lib/auth/api";
import { useAuthStore } from "../../../lib/auth/session";
import { isSafeGoogleReturnTo } from "../../../lib/auth/googleFlow";
import { readAndClearGoogleFragment } from "../../../lib/auth/googleFragment";

const ticketPattern = /^[A-Za-z0-9_-]{43}$/;
const channelPattern = /^zcg_[A-Za-z0-9_-]{22}$/;

function oauthErrorMessage(code: string): string {
  if (code === "google_sign_in_cancelled") return "Google sign-in was cancelled.";
  return "Could not sign in with Google. Try again.";
}

export default function GoogleAuthPage() {
  const router = useRouter();
  const setSession = useAuthStore((state) => state.setSession);
  const handled = useRef(false);
  const [status, setStatus] = useState("Signing you in…");
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (handled.current) return;
    handled.current = true;
    const { ticket, channelName, error: oauthError } = readAndClearGoogleFragment(window.location, window.history);

    if (oauthError) {
      setError(oauthErrorMessage(oauthError));
      return;
    }
    if (!ticket || !ticketPattern.test(ticket)) {
      setError("Google sign-in ticket is missing or invalid. Please try again.");
      return;
    }
    if (channelName) {
      if (!channelPattern.test(channelName)) {
        setError("Google sign-in could not return to the previous tab.");
        return;
      }
      setStatus("Signing you in… you can close this window");
      try {
        const channel = new BroadcastChannel(channelName);
        channel.postMessage(ticket);
        channel.close();
        window.close();
      } catch {
        setError("Google sign-in completed, but this browser could not return to the other tab. Reopen your invite and try again.");
      }
      return;
    }

    void exchangeGoogleTicket(ticket)
      .then((session) => {
        setSession(session);
        router.replace(isSafeGoogleReturnTo(session.returnTo) ? session.returnTo : "/workspaces");
      })
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Could not sign in with Google.");
      });
  }, [router, setSession]);

  return (
    <main className="min-h-screen px-4 py-12">
      <Card className="mx-auto max-w-md border-zinc-800 bg-zinc-950">
        <CardHeader><CardTitle>Google sign-in</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {error ? <p role="alert" className="text-sm text-rose-300">{error}</p> : <p role="status" className="text-sm text-zinc-300">{status}</p>}
          {error && <Link className="text-sm text-violet-300 hover:text-violet-200" href="/login">Back to sign in</Link>}
        </CardContent>
      </Card>
    </main>
  );
}
