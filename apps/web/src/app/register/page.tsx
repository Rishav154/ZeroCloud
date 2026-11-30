"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../components/ui/card";
import { registerAccount } from "../../lib/auth/api";
import { useAuthStore } from "../../lib/auth/session";
import { getGooglePostAuthPath, getPostAuthPath } from "../../lib/auth/returnPath";
import { GoogleSignInOption } from "../../components/auth/GoogleSignInOption";

export default function RegisterPage() {
  const router = useRouter();
  const setSession = useAuthStore((state) => state.setSession);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const session = await registerAccount(
        {
          email: String(form.get("email") ?? ""),
          password: String(form.get("password") ?? ""),
          displayName: String(form.get("displayName") ?? ""),
        },
      );
      setSession(session);
      router.replace(getPostAuthPath());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Registration failed");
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
            Your identity is encrypted and can be restored when you sign in.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <GoogleSignInOption returnTo={getGooglePostAuthPath()} />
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
              Password (at least 12 characters)
              <input
                className="mt-1 min-h-11 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2"
                name="password"
                type="password"
                autoComplete="new-password"
                minLength={12}
                required
              />
              <span className="mt-1 block text-xs text-zinc-500">Your password also protects your encrypted identity, so choose a strong one.</span>
            </label>
            {error && (
              <p role="alert" className="text-sm text-rose-300">
                {error}
              </p>
            )}
            <Button
              type="submit"
              disabled={busy}
              className="w-full"
            >
              {busy ? "Securing your account…" : "Create account"}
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
