"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../components/ui/card";
import {
  ApiError,
  loadLocalIdentity,
  type LocalIdentity,
  registerAccount,
} from "../../lib/auth/api";
import { useAuthStore } from "../../lib/auth/session";
import { getPostAuthPath } from "../../lib/auth/returnPath";

export default function RegisterPage() {
  const router = useRouter();
  const setSession = useAuthStore((state) => state.setSession);
  const [identity, setIdentity] = useState<LocalIdentity | null>(null);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void loadLocalIdentity()
      .then(setIdentity)
      .catch(() => {
        setIdentityError("Could not load this browser's identity key");
      });
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      if (!identity) throw new Error(identityError ?? "Identity is not ready");
      const session = await registerAccount(
        {
          email: String(form.get("email") ?? ""),
          password: String(form.get("password") ?? ""),
          displayName: String(form.get("displayName") ?? ""),
        },
        identity,
      );
      setSession(session);
      router.replace(getPostAuthPath());
    } catch (caught) {
      if (
        caught instanceof ApiError &&
        caught.code === "IDENTITY_ALREADY_BOUND"
      ) {
        setError(
          "This browser identity is already bound to an account. Sign in to that account instead.",
        );
      } else {
        setError(
          caught instanceof Error ? caught.message : "Registration failed",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen px-4 py-12">
      <Card className="mx-auto max-w-md border-zinc-800 bg-zinc-950">
        <CardHeader>
          <CardTitle>Create a ZeroCloud account</CardTitle>
          <CardDescription>
            One browser identity is permanently bound to one account in this
            phase.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!identity && !identityError && <p role="status" className="mb-4 text-sm text-zinc-400">Preparing this browser’s identity…</p>}
          {identityError && <p role="alert" className="mb-4 text-sm text-rose-300">{identityError}</p>}
          <p className="mb-5 text-sm text-zinc-400">
            This identity has no recovery yet. <Link href="/settings/security" className="text-violet-300 hover:text-violet-200">Security settings</Link>
          </p>
          <form className="space-y-4" onSubmit={(event) => void submit(event)}>
            <label className="block text-sm text-zinc-300">
              Display name
              <input
                className="mt-1 min-h-11 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2"
                name="displayName"
                autoComplete="name"
                required
                maxLength={80}
              />
            </label>
            <label className="block text-sm text-zinc-300">
              Email
              <input
                className="mt-1 min-h-11 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2"
                name="email"
                type="email"
                autoComplete="email"
                required
                maxLength={320}
              />
            </label>
            <label className="block text-sm text-zinc-300">
              Password (at least 10 characters)
              <input
                className="mt-1 min-h-11 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2"
                name="password"
                type="password"
                autoComplete="new-password"
                minLength={10}
                required
              />
            </label>
            {error && (
              <p role="alert" className="text-sm text-rose-300">
                {error}
              </p>
            )}
            <Button
              type="submit"
              disabled={!identity || busy}
              className="w-full"
            >
              {busy ? "Creating account…" : "Create account"}
            </Button>
          </form>
          <p className="mt-5 text-sm text-zinc-400">
            Already registered?{" "}
            <Link
              className="text-violet-300 hover:text-violet-200"
              href="/login"
            >
              Sign in
            </Link>
          </p>
        </CardContent>
      </Card>
    </main>
  );
}
