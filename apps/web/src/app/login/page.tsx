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
import { loginAccount } from "../../lib/auth/api";
import { useAuthStore } from "../../lib/auth/session";
import { getGooglePostAuthPath, getPostAuthPath } from "../../lib/auth/returnPath";
import { GoogleSignInOption } from "../../components/auth/GoogleSignInOption";

export default function LoginPage() {
  const router = useRouter();
  const setSession = useAuthStore((state) => state.setSession);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("Signing in…");

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const session = await loginAccount(
        {
          email: String(form.get("email") ?? ""),
          password: String(form.get("password") ?? ""),
        },
        setBusyLabel,
      );
      setSession(session);
      router.replace(getPostAuthPath());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Sign in failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen px-4 py-12">
      <Card className="mx-auto max-w-md border-zinc-800 bg-zinc-950">
        <CardHeader>
          <CardTitle>Sign in</CardTitle>
          <CardDescription>Sign in to load or restore your encrypted identity.</CardDescription>
        </CardHeader>
        <CardContent>
          <GoogleSignInOption returnTo={getGooglePostAuthPath()} />
          <form className="space-y-4" onSubmit={(event) => void submit(event)}>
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
              Password
              <input
                className="mt-1 min-h-11 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2"
                name="password"
                type="password"
                autoComplete="current-password"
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
              disabled={busy}
              className="w-full"
            >
              {busy ? busyLabel : error?.toLowerCase().includes("restore") ? "Retry sign in" : "Sign in"}
            </Button>
          </form>
          <p className="mt-5 text-sm text-zinc-400">
            Need an account?{" "}
            <Link
              className="text-violet-300 hover:text-violet-200"
              href="/register"
            >
              Register
            </Link>
          </p>
        </CardContent>
      </Card>
    </main>
  );
}
