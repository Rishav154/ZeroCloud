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

export const useAuthStore = create<AuthState>((set, get) => ({
  accessToken: null,
  user: null,
  vault: false,
  ready: false,
  hydrate: () => {
    if (typeof window === "undefined") return;
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      const parsed = raw
        ? storedSessionSchema.safeParse(JSON.parse(raw))
        : null;
      if (parsed?.success) {
        set({ ...parsed.data, ready: true });
        if (parsed.data.user.fingerprint) void setActiveIdentity(parsed.data.user.fingerprint).catch(() => undefined);
      } else {
        sessionStorage.removeItem(SESSION_KEY);
        set({ accessToken: null, user: null, vault: false, ready: true });
      }
    } catch {
      sessionStorage.removeItem(SESSION_KEY);
      set({ accessToken: null, user: null, vault: false, ready: true });
    }
  },
  setSession: (session) => {
    workspaceKeyring.clearAll();
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    if (session.user.fingerprint) void setActiveIdentity(session.user.fingerprint).catch(() => undefined);
    else void clearActiveIdentity().catch(() => undefined);
    set({ ...session, ready: true });
  },
  updateUser: (user) => {
    const current = get();
    if (!current.accessToken) return;
    const session = { accessToken: current.accessToken, user, vault: current.vault };
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    set({ user });
  },
  clearSession: () => {
    workspaceKeyring.clearAll();
    sessionStorage.removeItem(SESSION_KEY);
    void clearActiveIdentity().catch(() => undefined);
    set({ accessToken: null, user: null, vault: false, ready: true });
  },
}));
