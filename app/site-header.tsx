"use client";

import { usePathname } from "next/navigation";
import Link from "next/link";

const sections = [
  { href: "/chart", label: "График" },
  { href: "/research", label: "PA Evidence" },
  { href: "/knowledge", label: "База знаний" },
  { href: "/research/blind", label: "Разметка" },
];

export default function SiteHeader() {
  const pathname = usePathname();
  return <header className="site-header">
    <div className="site-bar">
      <Link href="/" className="wordmark" aria-label="Capitalive — главная" aria-current={pathname === "/" ? "page" : undefined}>
        <span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>
        Capitalive
      </Link>
      <nav aria-label="Разделы сайта">
        {sections.map(({ href, label }) => <Link key={href} href={href} prefetch={false}
          aria-current={pathname === href ? "page" : undefined}>{label}</Link>)}
      </nav>
    </div>
  </header>;
}
