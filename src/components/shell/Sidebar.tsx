"use client";

/**
 * Primary navigation.
 *
 * The six sections come from the mockup's sidebar. Order follows the analytical
 * pipeline rather than alphabet or frequency — dashboard, then the live feed,
 * then the three analyses in the order they depend on each other, then the
 * audit trail that covers all of them. That dependency order is the reason they
 * are grouped under headings here: a reader who works top to bottom encounters
 * each idea after the thing it is built on.
 *
 * The active item is marked with a left rail and a weight change rather than a
 * filled block. A saturated panel behind text drags the eye to the navigation
 * and away from the data, which is the wrong emphasis for a screen whose whole
 * job is the data.
 */

import Link from "next/link";
import { usePathname } from "next/navigation";

interface NavItem {
  href: string;
  label: string;
  description: string;
}

interface NavGroup {
  heading: string;
  items: NavItem[];
}

const NAV: NavGroup[] = [
  {
    heading: "Overview",
    items: [
      { href: "/", label: "Dashboard", description: "Everything at a glance" },
      { href: "/streams", label: "Live Streams", description: "Ingestion and pipeline activity" },
    ],
  },
  {
    heading: "Analysis",
    items: [
      { href: "/topics", label: "Topic Evolution", description: "What is discussed, over time" },
      { href: "/drift", label: "Semantic Drift", description: "Words changing meaning" },
      { href: "/narrative-gap", label: "State vs Grassroots", description: "Register comparison" },
      { href: "/research", label: "Who Moves Whose Meaning", description: "The research study" },
    ],
  },
  {
    heading: "Governance",
    items: [{ href: "/audit", label: "Research Audit", description: "Provenance and sign-off" }],
  },
];

const FLAT = NAV.flatMap((group) => group.items);

/** Exact match for the dashboard, prefix match elsewhere, so a future detail
 *  route under /topics keeps its parent highlighted. */
function isActiveHref(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname.startsWith(href);
}

export function Sidebar() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Sections"
      className="hidden w-[244px] shrink-0 flex-col gap-5 overflow-y-auto border-r px-3 py-5 lg:flex"
      style={{ borderColor: "var(--border-subtle)", background: "var(--surface-raised)" }}
    >
      {NAV.map((group) => (
        <div key={group.heading} className="flex flex-col gap-0.5">
          <p className="eyebrow mb-1.5 px-3">{group.heading}</p>

          {group.items.map((item) => {
            const isActive = isActiveHref(pathname, item.href);

            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className="group relative rounded-md py-2 pl-3.5 pr-3 no-underline transition-colors"
                style={{
                  background: isActive ? "var(--surface-base)" : "transparent",
                }}
              >
                {/* The rail. Rendered always and made transparent when inactive,
                    so hovering does not shift the label by a pixel. */}
                <span
                  aria-hidden
                  className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full transition-colors"
                  style={{ background: isActive ? "var(--accent)" : "transparent" }}
                />
                <span
                  className="block text-sm leading-tight"
                  style={{
                    color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
                    fontWeight: isActive ? 600 : 500,
                  }}
                >
                  {item.label}
                </span>
                <span
                  className="mt-0.5 block text-2xs leading-tight"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  {item.description}
                </span>
              </Link>
            );
          })}
        </div>
      ))}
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
      {FLAT.map((item) => {
        const isActive = isActiveHref(pathname, item.href);

        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={isActive ? "page" : undefined}
            className="relative whitespace-nowrap rounded-md px-3 py-1.5 text-sm no-underline"
            style={{
              background: isActive ? "var(--surface-base)" : "transparent",
              color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
              fontWeight: isActive ? 600 : 500,
            }}
          >
            {item.label}
            <span
              aria-hidden
              className="absolute inset-x-2 bottom-0 h-[2px] rounded-full"
              style={{ background: isActive ? "var(--accent)" : "transparent" }}
            />
          </Link>
        );
      })}
    </nav>
  );
}
