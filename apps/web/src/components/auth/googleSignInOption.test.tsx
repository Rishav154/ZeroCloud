import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GoogleSignInOption } from "./GoogleSignInOption";

afterEach(() => vi.unstubAllEnvs());

describe("Google sign-in option", () => {
  it("renders the approved label and vault password caption", () => {
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_AUTH_ENABLED", "true");
    const html = renderToStaticMarkup(createElement(GoogleSignInOption, { returnTo: "/" }));
    expect(html).toContain("Continue with Google");
    expect(html).toContain("With Google,");
    expect(html).toContain("ZeroCloud password later");
    expect(html).toContain("or");
  });
});
