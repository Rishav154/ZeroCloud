"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  base64ToBytes,
  openInviteWorkspaceKey,
  openWorkspaceName,
} from "@zerocloud/shared";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { useAuthStore } from "../../../lib/auth/session";
import { exchangeGoogleTicket, loginAccount } from "../../../lib/auth/api";
import { GooglePopupButton } from "../../../components/auth/GoogleSignInOption";
import { openGoogleSignInPopup } from "../../../lib/auth/googleFlow";
import { captureInviteSecret } from "../../../lib/workspaces/inviteFragment";
import { acceptInvite, fetchInvite } from "../../../lib/workspaces/api";
import { useVaultAccess } from "../../../components/auth/VaultAccessProvider";

function InviteJoin() {
  const params = useParams<{ inviteId: string }>();
  const router = useRouter();
  const token = useAuthStore((state) => state.accessToken);
  const user = useAuthStore((state) => state.user);
  const authReady = useAuthStore((state) => state.ready);
  const hydrateAuth = useAuthStore((state) => state.hydrate);
  const setSession = useAuthStore((state) => state.setSession);
  const { ensureVaultAccess } = useVaultAccess();
  const fragmentCaptured = useRef(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [invite, setInvite] = useState<Awaited<
    ReturnType<typeof fetchInvite>
  > | null>(null);
  const [workspaceName, setWorkspaceName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!authReady) hydrateAuth();
  }, [authReady, hydrateAuth]);

  useEffect(() => {
    if (fragmentCaptured.current) return;
    fragmentCaptured.current = true;
    const fragmentSecret = captureInviteSecret(window.location, window.history);
    if (fragmentSecret) setSecret(fragmentSecret);
    else setError("This invite was lost because the page reloaded. Ask the sender to send it again.");
  }, []);

  function signInWithGoogle(): void {
    openGoogleSignInPopup({
      returnTo: `/join/${encodeURIComponent(params.inviteId)}`,
      invitePending: true,
      onTicket: (ticket) => {
        setBusy(true);
        setError(null);
        void exchangeGoogleTicket(ticket)
          .then((session) => setSession(session))
          .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Sign in failed"))
          .finally(() => setBusy(false));
      },
    });
  }

  useEffect(() => {
    if (!token || !secret) return;
    void fetchInvite(token, params.inviteId)
      .then(async (record) => {
        setInvite(record);
        const normalized = secret.replace(/-/g, "+").replace(/_/g, "/");
        const secretBytes = base64ToBytes(
          normalized + "=".repeat((4 - (normalized.length % 4)) % 4),
        );
        if (secretBytes.length !== 32)
          throw new Error("Invite link has an invalid secret.");
        const key = await openInviteWorkspaceKey(
          record.wrappedKey,
          secretBytes,
          record.workspaceId,
          record.inviteId,
          record.keyVersion,
        );
        if (record.nameSealed)
          setWorkspaceName(
            await openWorkspaceName(key, record.workspaceId, record.nameSealed, record.keyVersion),
          );
      })
      .catch((caught: unknown) =>
        setError(
          caught instanceof Error ? caught.message : "Could not load invite",
        ),
      );
  }, [params.inviteId, secret, token]);

  async function signIn(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const session = await loginAccount(
        {
          email: String(form.get("email") ?? ""),
          password: String(form.get("password") ?? ""),
        },
      );
      setSession(session);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Sign in failed");
    } finally {
      setBusy(false);
    }
  }

  async function join(): Promise<void> {
    if (!token || !user || !invite || !secret) return;
    setBusy(true);
    setError(null);
    try {
      await ensureVaultAccess(async () => {
        const current = useAuthStore.getState();
        if (!current.accessToken || !current.user) throw new Error("Sign in to continue.");
        await acceptInvite(current.accessToken, current.user, invite, secret);
        router.replace(`/w/${invite.workspaceId}`);
      });
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not accept invite",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen px-4 py-12">
      <Card className="mx-auto max-w-lg border-zinc-800 bg-zinc-950">
        <CardHeader>
          <CardTitle>Join workspace</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-zinc-400">
            {workspaceName
              ? `You were invited to ${workspaceName} as ${invite?.role}.`
              : "Validating invite…"}
          </p>
          {!authReady && (
            <p className="text-sm text-zinc-400">Restoring your sign-in…</p>
          )}
          {authReady && !token && (
            <form
              className="space-y-3"
              onSubmit={(event) => void signIn(event)}
            >
              <p className="text-sm text-zinc-400">
                Sign in to accept this invite. The invite secret stays in this
                tab while you sign in.
              </p>
              <input
                name="email"
                type="email"
                autoComplete="email"
                required
                placeholder="Email"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm"
              />
              <input
                name="password"
                type="password"
                autoComplete="current-password"
                required
                placeholder="Password"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm"
              />
              <Button type="submit" disabled={busy}>
                {busy ? "Signing in…" : "Sign in"}
              </Button>
              <GooglePopupButton onClick={signInWithGoogle} />
              <p className="text-xs text-zinc-500">
                Need an account?{" "}
                <a
                  className="text-violet-300"
                  href="/register"
                  target="_blank"
                  rel="noreferrer"
                >
                  Register in another tab
                </a>
                , then sign in here.
              </p>
            </form>
          )}
          {error && (
            <p role="alert" className="text-sm text-rose-300">
              {error}
            </p>
          )}
          <Button
            onClick={() => void join()}
            disabled={busy || !invite || !secret}
          >
            {busy ? "Joining…" : "Accept invite"}
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}

export default function InviteJoinPage() {
  return <InviteJoin />;
}
