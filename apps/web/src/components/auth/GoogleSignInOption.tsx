"use client";

import React from "react";
import { googleStartUrl } from "../../lib/auth/googleFlow";

function GoogleMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" focusable="false">
      <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.2v5.1h6.7c3.9-3.6 6-8.8 6-15Z" />
      <path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.8l-6.7-5.1c-1.8 1.2-4.1 2-6.8 2-5.2 0-9.6-3.5-11.2-8.2H5.9v5.2A20 20 0 0 0 24 44Z" />
      <path fill="#FBBC05" d="M12.8 27.9a12 12 0 0 1 0-7.7V15H5.9a20 20 0 0 0 0 18.1l6.9-5.2Z" />
      <path fill="#EA4335" d="M24 12c3 0 5.7 1 7.8 3.1l5.9-5.9C34.1 5.8 29.5 4 24 4A20 20 0 0 0 5.9 15l6.9 5.2C14.4 15.5 18.8 12 24 12Z" />
    </svg>
  );
}

export function GooglePopupButton({ onClick }: { onClick: () => void }) {
  if (process.env.NEXT_PUBLIC_GOOGLE_AUTH_ENABLED !== "true") return null;
  return <button className="zc-google-sign-in-button" onClick={onClick} type="button"><GoogleMark /><span>Continue with Google</span></button>;
}

export function GoogleSignInOption({ returnTo }: { returnTo: string }) {
  if (process.env.NEXT_PUBLIC_GOOGLE_AUTH_ENABLED !== "true") return null;
  return (
    <div className="zc-google-sign-in-option">
      <a className="zc-google-sign-in-button" href={googleStartUrl(returnTo)}>
        <GoogleMark />
        <span>Continue with Google</span>
      </a>
      <div className="zc-google-divider" aria-hidden="true"><span />or<span /></div>
      <p>With Google, you&apos;ll create a ZeroCloud password later, when you first use a workspace. It keeps your files end-to-end encrypted.</p>
    </div>
  );
}
