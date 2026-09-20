"use client";

/**
 * Primary navigation.
 *
 * The six sections come straight from the mockup's sidebar. Order follows the
 * analytical pipeline rather than alphabet or frequency — dashboard, then the
 * live feed, then the three analyses in the order they depend on each other,
 * then the audit trail that covers all of them.
 */

import Link from "next/link";
import { usePathname } from "next/navigation";

interface NavItem {
  href: string;
  label: string;
  description: string;
}

const NAV: NavItem[] = [
  { href: "/", label: "Dashboard", description: "Platform overview" },
  { href: "/streams", label: "Live Streams", description: "Ingestion and pipeline activity" },
  { href: "/topics", label: "Topic Evolution", description: "What is being discussed, over time" },
  { href: "/drift", label: "Semantic Drift", description: "Words changing meaning" },
  { href: "/narrative-gap", label: "State vs Grassroots", description: "Register comparison" },
  { href: "/audit", label: "Research Audit", description: "Provenance and sign-off" },
];

export function Sidebar() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Sections"
      className="hidden w-[232px] shrink-0 flex-col gap-0.5 border-r p-3 lg:flex"
      style={{ borderColor: "var(--border-subtle)", background: "var(--surface-raised)" }}
    >
      {NAV.map((item) => {
        // Exact match for the dashboard, prefix match elsewhere, so a future
        // detail route under /topics keeps its parent highlighted.
        const isActive =
          item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);

        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={isActive ? "page" : undefined}
            className="rounded-md px-3 py-2 transition-colors"
            style={{
              background: isActive ? "var(--accent-subtle)" : "transparent",
              color: isActive ? "var(--accent)" : "var(--text-secondary)",
              fontWeight: isActive ? 600 : 500,
            }}
          >
            <span className="block text-[13px] leading-tight">{item.label}</span>
            <span
              className="mt-0.5 block text-[11px] leading-tight"
              style={{ color: isActive ? "var(--accent)" : "var(--text-tertiary)", opacity: isActive ? 0.8 : 1 }}
            >
              {item.description}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * Horizontal navigation for narrow viewports.
 *
 * Scrolls rather than collapsing into a menu: with only six destinations, a
 * hamburger would hide the structure of the product behind an extra tap.
 */
export function MobileNav() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Sections"
      className="flex gap-1 overflow-x-auto border-b px-3 py-2 lg:hidden"
      style={{ borderColor: "var(--border-subtle)", background: "var(--surface-raised)" }}
    >
      {NAV.map((item) => {
        const isActive =
          item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);

        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={isActive ? "page" : undefined}
            className="whitespace-nowrap rounded-md px-3 py-1.5 text-[13px]"
            style={{
              background: isActive ? "var(--accent-subtle)" : "transparent",
              color: isActive ? "var(--accent)" : "var(--text-secondary)",
              fontWeight: isActive ? 600 : 500,
            }}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
