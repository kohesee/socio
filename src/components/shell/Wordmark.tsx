/**
 * Product wordmark.
 *
 * The mark is two strokes that begin together and separate — the narrative gap,
 * which is the one measurement this whole platform exists to produce. They
 * carry the register colours used in every chart and legend, so the mark
 * teaches the blue/amber mapping before the reader reaches any data.
 *
 * Drawn rather than imported: an SVG of four path commands costs nothing, scales
 * to any density, and inherits the theme's own tokens, so it stays correct in
 * dark mode without a second asset.
 */

export function Wordmark({ size = "md" }: { size?: "md" | "lg" }) {
  const glyph = size === "lg" ? 34 : 26;

  return (
    <span className="flex items-center gap-2.5">
      <svg
        width={glyph}
        height={glyph}
        viewBox="0 0 28 28"
        fill="none"
        aria-hidden
        className="shrink-0"
      >
        <rect
          x="0.6"
          y="0.6"
          width="26.8"
          height="26.8"
          rx="7"
          fill="var(--accent-subtle)"
          stroke="var(--accent-border)"
          strokeWidth="1.2"
        />
        {/* Shared origin, then divergence. */}
        <path
          d="M6 14 C 10 14, 12 14, 14 14 C 17 14, 19 9.5, 22 8"
          stroke="var(--register-state)"
          strokeWidth="2.1"
          strokeLinecap="round"
          fill="none"
        />
        <path
          d="M14 14 C 17 14, 19 18.5, 22 20"
          stroke="var(--register-grassroots)"
          strokeWidth="2.1"
          strokeLinecap="round"
          fill="none"
        />
        <circle cx="14" cy="14" r="2" fill="var(--surface-raised)" />
        <circle
          cx="14"
          cy="14"
          r="2"
          fill="none"
          stroke="var(--text-secondary)"
          strokeWidth="1.3"
        />
      </svg>

      <span className="flex flex-col leading-none">
        <span
          className={`${size === "lg" ? "text-lg" : "text-md"} font-semibold tracking-tight`}
          style={{ color: "var(--text-primary)" }}
        >
          Live Digital Ethnography
        </span>
        <span
          className="mt-1 hidden text-2xs font-medium sm:block"
          style={{ color: "var(--text-tertiary)", letterSpacing: "0.02em" }}
        >
          State rhetoric against grassroots lexicons
        </span>
      </span>
    </span>
  );
}
