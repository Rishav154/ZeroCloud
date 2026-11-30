import { describe, expect, it } from "vitest";
import { displayNameSchema, passwordChangeFormSchema } from "./index.js";

describe("settings schemas", () => {
  it("trims display names and enforces non-empty length limits", () => {
    expect(displayNameSchema.parse("  Rishav  ")).toBe("Rishav");
    expect(displayNameSchema.safeParse("").success).toBe(false);
    expect(displayNameSchema.safeParse("  \t ").success).toBe(false);
    expect(displayNameSchema.safeParse("a".repeat(81)).success).toBe(false);
  });

  it("rejects control characters in display names", () => {
    expect(displayNameSchema.safeParse("Rishav\nAdmin").success).toBe(false);
    expect(displayNameSchema.safeParse("Rishav\n").success).toBe(false);
    expect(displayNameSchema.safeParse("Rishav\u007f").success).toBe(false);
  });

  it("requires matching, non-reused passwords of at least eight characters", () => {
    expect(passwordChangeFormSchema.safeParse({ currentPassword: "CurrentPass1!", newPassword: "short", confirmNewPassword: "short" }).success).toBe(false);
    expect(passwordChangeFormSchema.safeParse({ currentPassword: "CurrentPass1!", newPassword: "DifferentPass1!", confirmNewPassword: "DifferentPass2!" }).success).toBe(false);
    expect(passwordChangeFormSchema.safeParse({ currentPassword: "CurrentPass1!", newPassword: "CurrentPass1!", confirmNewPassword: "CurrentPass1!" }).success).toBe(false);
    expect(passwordChangeFormSchema.safeParse({ currentPassword: "CurrentPass1!", newPassword: "DifferentPass1!", confirmNewPassword: "DifferentPass1!" }).success).toBe(true);
  });
});
