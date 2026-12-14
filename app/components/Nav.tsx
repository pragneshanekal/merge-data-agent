"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/", label: "Ask the agent" },
  { href: "/how-it-works", label: "How it works" },
];

export default function Nav() {
  const path = usePathname();
  return (
    <nav className="topnav">
      <span className="brand">Data agent</span>
      {TABS.map((t) => (
        <Link key={t.href} href={t.href} className={path === t.href ? "tab active" : "tab"}>
          {t.label}
        </Link>
      ))}
      <span className="topnote">Unofficial demo · synthetic data</span>
    </nav>
  );
}
