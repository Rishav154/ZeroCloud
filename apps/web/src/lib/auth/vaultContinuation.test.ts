import { describe, expect, it } from "vitest";
import { runVaultContinuations } from "./vaultContinuation";

describe("vault action continuation", () => {
  it("continues workspace creation and invite redemption after vault setup", async () => {
    let vaultReady = false;
    const completed: string[] = [];
    const secret = "invite-secret-kept-in-the-caller-closure";
    const actions = [
      async () => { if (!vaultReady) throw new Error("vault required"); completed.push("workspace-created"); },
      async () => { if (!vaultReady || !secret) throw new Error("vault required"); completed.push("invite-redeemed"); },
    ];
    vaultReady = true;
    await runVaultContinuations(actions);
    expect(completed).toEqual(["workspace-created", "invite-redeemed"]);
  });
});
