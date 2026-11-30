"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { AuthGate } from "../../components/auth/AuthGate";

const links = [
  { href: "/settings/profile", label: "Profile" },
  { href: "/settings/identity", label: "Security and identity" },
] as const;

export default function SettingsLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const pathname = usePathname();
  return (
    <AuthGate>
      <main className="min-h-screen px-4 py-8 sm:px-6 sm:py-12">
        <div className="mx-auto grid w-full max-w-5xl gap-8 md:grid-cols-[210px_minmax(0,640px)] md:gap-12">
          <nav aria-label="Settings" className="flex gap-2 overflow-x-auto border-b border-zinc-800 pb-3 md:sticky md:top-8 md:flex md:h-fit md:flex-col md:items-stretch md:space-y-1 md:overflow-visible md:border-0 md:p-0">
            {links.map((link) => {
              const active = pathname === link.href;
              return <Link key={link.href} href={link.href} aria-current={active ? "page" : undefined} className={`whitespace-nowrap rounded-lg px-3 py-2.5 text-sm transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-200 md:block md:w-full md:whitespace-normal md:break-words ${active ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"}`}>{link.label}</Link>;
            })}
          </nav>
          <div className="w-full max-w-[640px]">{children}</div>
        </div>
      </main>
    </AuthGate>
  );
}
