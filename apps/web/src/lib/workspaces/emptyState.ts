import type { SessionUser } from "../auth/session";

export const GOOGLE_WORKSPACE_VAULT_NOTICE = "To create or join a workspace you'll set a ZeroCloud password. It protects your files with end-to-end encryption.";

export function shouldShowGoogleVaultNotice(user: SessionUser | null, workspaceCount: number): boolean {
  return workspaceCount === 0 && user?.authProvider === "google" && !user.fingerprint;
}
