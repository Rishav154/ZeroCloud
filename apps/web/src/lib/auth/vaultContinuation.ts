export type VaultContinuation = () => void | Promise<void>;

export async function runVaultContinuations(callbacks: VaultContinuation[]): Promise<void> {
  for (const callback of callbacks) await callback();
}
