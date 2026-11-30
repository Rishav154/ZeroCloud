import type { Metadata } from "next";
import { Geist, Space_Grotesk } from "next/font/google";
import "./globals.css";
import { NearbyProvider } from "../components/nearby/NearbyProvider";
import { AppShell } from "../components/AppShell";
import { VaultAccessProvider } from "../components/auth/VaultAccessProvider";

const geist = Geist({ subsets: ["latin"], variable: "--font-geist", display: "swap" });
const spaceGrotesk = Space_Grotesk({ subsets: ["latin"], variable: "--font-space-grotesk", display: "swap" });

export const metadata: Metadata = {
  title: "ZeroCloud",
  description: "Peer-to-peer sharing and encrypted workspaces with ZeroCloud.",
  icons: {
    icon: [
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", sizes: "any" },
    ],
    apple: "/apple-icon.png",
  },
  manifest: "/manifest.webmanifest",
};

export const dynamic = "force-dynamic";

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className={`${geist.variable} ${spaceGrotesk.variable}`}><VaultAccessProvider><NearbyProvider><AppShell>{children}</AppShell></NearbyProvider></VaultAccessProvider></body>
    </html>
  );
}
