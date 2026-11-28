import type { Metadata } from "next";
import { Geist, Space_Grotesk } from "next/font/google";
import "./globals.css";
import { NearbyProvider } from "../components/nearby/NearbyProvider";
import { AppShell } from "../components/AppShell";

const geist = Geist({ subsets: ["latin"], variable: "--font-geist", display: "swap" });
const spaceGrotesk = Space_Grotesk({ subsets: ["latin"], variable: "--font-space-grotesk", display: "swap" });

export const metadata: Metadata = {
  title: "ZeroCloud",
  description: "ZeroCloud signalling connection demo",
};

export const dynamic = "force-dynamic";

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className={`${geist.variable} ${spaceGrotesk.variable}`}><NearbyProvider><AppShell>{children}</AppShell></NearbyProvider></body>
    </html>
  );
}
