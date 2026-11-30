import { accountInitial } from "../../lib/account/accountMenu";

export function AccountAvatar({ displayName, size = "trigger" }: { displayName: string | null | undefined; size?: "trigger" | "menu" | "profile" }) {
  return <span className={`zc-account-avatar zc-account-avatar-${size}`} aria-hidden="true">{accountInitial(displayName)}</span>;
}
