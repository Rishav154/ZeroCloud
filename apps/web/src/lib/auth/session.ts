import { create } from "zustand";
import { z } from "zod";
import { workspaceKeyring } from "../workspaces/keyring";
import { clearActiveIdentity, setActiveIdentity } from "../identity/identityStore";

export const sessionUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  displayName: z.string(),
  authProvider: z.enum(["password", "google"]).default("password"),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  keyAlg: z.enum(["X25519", "P-256"]).nullable(),
  createdAt: z.string().datetime().optional(),
});

export type SessionUser = z.infer<typeof sessionUserSchema>;
export type AuthSession = { accessToken: string; user: SessionUser; vault: boolean };
export type VaultSessionUser = SessionUser & { fingerprint: string; keyAlg: "X25519" | "P-256" };

export function hasVaultIdentity(user: SessionUser): user is VaultSessionUser {
  return user.fingerprint !== null && user.keyAlg !== null;
}

const storedSessionSchema = z.object({
  accessToken: z.string().min(1),
  user: sessionUserSchema,
  vault: z.boolean().default(true),
});

type AuthState = {
  accessToken: string | null;
  user: SessionUser | null;
  vault: boolean;
  ready: boolean;
  hydrate: () => void;
  setSession: (session: AuthSession) => void;
  updateUser: (user: SessionUser) => void;
  clearSession: () => void;
};

const SESSION_KEY = "zerocloud.session";
let storageSyncInstalled = false;

function storage(): Storage {
  return window.localStorage;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  accessToken: null,
  user: null,
  vault: false,
  ready: false,
  hydrate: () => {
    if (typeof window === "undefined") return;
    if (!storageSyncInstalled) {
      window.addEventListener("storage", (event) => {
        if (event.key === SESSION_KEY || event.key === null) get().hydrate();
      });
      storageSyncInstalled = true;
    }
    try {
      const local = storage();
      const legacy = window.sessionStorage;
      const raw = local.getItem(SESSION_KEY) ?? legacy.getItem(SESSION_KEY);
      const parsed = raw
        ? storedSessionSchema.safeParse(JSON.parse(raw))
        : null;
      if (parsed?.success) {
        local.setItem(SESSION_KEY, JSON.stringify(parsed.data));
        legacy.removeItem(SESSION_KEY);
        set({ ...parsed.data, ready: true });
        if (parsed.data.user.fingerprint) void setActiveIdentity(parsed.data.user.fingerprint).catch(() => undefined);
      } else {
        local.removeItem(SESSION_KEY);
        legacy.removeItem(SESSION_KEY);
        workspaceKeyring.clearAll();
        void clearActiveIdentity().catch(() => undefined);
        set({ accessToken: null, user: null, vault: false, ready: true });
      }
    } catch {
      try { storage().removeItem(SESSION_KEY); } catch { /* Storage can be unavailable in private browsing. */ }
      set({ accessToken: null, user: null, vault: false, ready: true });
    }
  },
  setSession: (session) => {
    workspaceKeyring.clearAll();
    storage().setItem(SESSION_KEY, JSON.stringify(session));
    if (session.user.fingerprint) void setActiveIdentity(session.user.fingerprint).catch(() => undefined);
    else void clearActiveIdentity().catch(() => undefined);
    set({ ...session, ready: true });
  },
  updateUser: (user) => {
    const current = get();
    if (!current.accessToken) return;
    const session = { accessToken: current.accessToken, user, vault: current.vault };
    storage().setItem(SESSION_KEY, JSON.stringify(session));
    set({ user });
  },
  clearSession: () => {
    const accessToken = get().accessToken;
    workspaceKeyring.clearAll();
    try { storage().removeItem(SESSION_KEY); } catch { /* Storage can be unavailable in private browsing. */ }
    void clearActiveIdentity().catch(() => undefined);
    set({ accessToken: null, user: null, vault: false, ready: true });
    if (accessToken) {
      const apiBase = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api";
      void fetch(`${apiBase}/auth/logout`, { method: "POST", headers: { authorization: `Bearer ${accessToken}` }, keepalive: true }).catch(() => undefined);
    }
  },
}));
