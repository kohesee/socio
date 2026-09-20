/**
 * Palette audit.
 *
 * The fault this exists to prevent was a sentence. The old stylesheet said the
 * two register colours "differ in lightness, so they survive greyscale
 * printing, which a thesis appendix will do to them". They differed by 1.7 L*
 * points, which is invisible. The claim had presumably been true of some
 * earlier pair, or had never been checked; either way nothing was watching, so
 * it sat there being wrong.
 *
 * Replacing it with a new set of hand-written guarantees would repeat exactly
 * that mistake, so the guarantees are computed instead. If someone adjusts a
 * colour and breaks the separation the charts depend on, `npm run smoke` says
 * so with the number.
 *
 * Method: CIEDE2000 between colours, evaluated under normal vision and under
 * Machado, Oliveira & Fernandes (2009) dichromacy simulation at full severity,
 * plus the CIE L* gap that survives a greyscale printer, plus WCAG 2.1
 * relative luminance contrast.
 */

import { readFileSync } from "node:fs";

// ----------------------------------------------------------------------------
// Colour maths
// ----------------------------------------------------------------------------

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

/** sRGB companding, per IEC 61966-2-1. */
function linearise(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(linearise);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.1 contrast ratio, 1:1 to 21:1. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Dichromacy simulation matrices, severity 1.0.
 *
 * These approximate what a dichromat's display would have to show a trichromat
 * to produce the same percept. They are an approximation of a population, not a
 * person, which is why the thresholds below leave headroom rather than sitting
 * exactly on the "distinguishable" line.
 */
const CVD_MATRICES: Record<string, number[][]> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

function simulate(hex: string, kind: string): string {
  const [r, g, b] = hexToRgb(hex);
  const m = CVD_MATRICES[kind];
  const out = m.map((row) =>
    Math.max(0, Math.min(255, Math.round(row[0] * r + row[1] * g + row[2] * b))),
  );
  return `#${out.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

/** CIELAB under D65. */
function toLab(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex).map(linearise);
  const x = r * 0.4124564 + g * 0.3575761 + b * 0.1804375;
  const y = r * 0.2126729 + g * 0.7151522 + b * 0.072175;
  const z = r * 0.0193339 + g * 0.119192 + b * 0.9503041;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x / 0.95047);
  const fy = f(y / 1.0);
  const fz = f(z / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** Perceived lightness, which is what a greyscale printer keeps. */
export function lightness(hex: string): number {
  return toLab(hex)[0];
}

/** CIEDE2000. Below roughly 15, two colours are easy to confuse in a chart. */
export function deltaE2000(hex1: string, hex2: string): number {
  const [L1, a1, b1] = toLab(hex1);
  const [L2, a2, b2] = toLab(hex2);
  const rad = Math.PI / 180;

  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cbar = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cbar ** 7 / (Cbar ** 7 + 25 ** 7)));

  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);

  const hp = (b: number, ap: number) =>
    b === 0 && ap === 0 ? 0 : ((Math.atan2(b, ap) / rad) + 360) % 360;
  const h1p = hp(b1, a1p);
  const h2p = hp(b2, a2p);

  const dLp = L2 - L1;
  const dCp = C2p - C1p;

  let dhp = 0;
  if (C1p * C2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp * rad) / 2);

  const Lbp = (L1 + L2) / 2;
  const Cbp = (C1p + C2p) / 2;

  let hbp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hbp = (h1p + h2p) / 2;
    else if (h1p + h2p < 360) hbp = (h1p + h2p + 360) / 2;
    else hbp = (h1p + h2p - 360) / 2;
  }

  const T =
    1 -
    0.17 * Math.cos((hbp - 30) * rad) +
    0.24 * Math.cos(2 * hbp * rad) +
    0.32 * Math.cos((3 * hbp + 6) * rad) -
    0.2 * Math.cos((4 * hbp - 63) * rad);

  const dTheta = 30 * Math.exp(-(((hbp - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lbp - 50) ** 2) / Math.sqrt(20 + (Lbp - 50) ** 2);
  const Sc = 1 + 0.045 * Cbp;
  const Sh = 1 + 0.015 * Cbp * T;
  const Rt = -Math.sin(2 * dTheta * rad) * Rc;

  return Math.sqrt(
    (dLp / Sl) ** 2 +
      (dCp / Sc) ** 2 +
      (dHp / Sh) ** 2 +
      Rt * (dCp / Sc) * (dHp / Sh),
  );
}

/** Worst-case separation across normal vision and all three dichromacies. */
export function worstCaseSeparation(a: string, b: string): number {
  return Math.min(
    deltaE2000(a, b),
    ...Object.keys(CVD_MATRICES).map((kind) =>
      deltaE2000(simulate(a, kind), simulate(b, kind)),
    ),
  );
}

// ----------------------------------------------------------------------------
// Reading the tokens
// ----------------------------------------------------------------------------

/**
 * Pull a theme's tokens out of globals.css.
 *
 * Reads the stylesheet rather than a duplicated table of hex codes, because a
 * copy would drift and then this would be auditing something nobody ships.
 */
export function readTheme(css: string, theme: "light" | "dark"): Record<string, string> {
  const marker = theme === "light" ? ":root {" : ':root[data-theme="dark"] {';
  const start = css.indexOf(marker);
  if (start === -1) throw new Error(`Could not find the ${theme} token block in globals.css`);

  const open = start + marker.length;
  const end = css.indexOf("\n}", open);
  const block = css.slice(open, end);

  const tokens: Record<string, string> = {};
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    tokens[match[1]] = match[2].toLowerCase();
  }
  return tokens;
}

export interface Check {
  label: string;
  detail: string;
  ok: boolean;
}

/**
 * The guarantees the palette is required to meet.
 *
 * Scoped to what colour is actually doing. The register pair is the only thing
 * distinguished by colour alone with no label attached, so it carries the
 * strict thresholds. Status colours always render beside their own word and are
 * not audited for mutual separation — claiming eight mutually distinct hues
 * under dichromacy would be claiming something impossible.
 */
export function auditPalette(css: string): Check[] {
  const checks: Check[] = [];

  for (const theme of ["light", "dark"] as const) {
    const t = readTheme(css, theme);
    const surface = t["--surface-raised"];
    const state = t["--register-state"];
    const grass = t["--register-grassroots"];
    const accent = t["--accent"];

    // 1. The pair that carries meaning by colour alone must survive dichromacy.
    const sep = worstCaseSeparation(state, grass);
    checks.push({
      label: `${theme}: register pair separable under dichromacy`,
      detail: `worst-case CIEDE2000 ${sep.toFixed(1)} (need >= 30)`,
      ok: sep >= 30,
    });

    // 2. And must survive a greyscale printer. This is the one that was claimed
    //    and untrue: the old pair differed by 1.7 L*.
    const grey = Math.abs(lightness(state) - lightness(grass));
    checks.push({
      label: `${theme}: register pair survives greyscale printing`,
      detail: `lightness gap ${grey.toFixed(1)} L* (need >= 15)`,
      ok: grey >= 15,
    });

    // 3. Interaction must not be painted the register colour. This was exactly
    //    equal before — CIEDE2000 of 0.0.
    const accentGap = deltaE2000(accent, state);
    checks.push({
      label: `${theme}: accent distinct from the institutional register`,
      detail: `CIEDE2000 ${accentGap.toFixed(1)} (need >= 15)`,
      ok: accentGap >= 15,
    });

    // 4. Anything used as text clears WCAG AA.
    for (const token of [
      "--text-primary",
      "--text-secondary",
      "--text-tertiary",
      "--accent",
      "--register-state",
      "--register-grassroots",
      "--status-success",
      "--status-warning",
      "--status-danger",
    ]) {
      const ratio = contrastRatio(t[token], surface);
      checks.push({
        label: `${theme}: ${token} legible on raised surface`,
        detail: `contrast ${ratio.toFixed(2)}:1 (need >= 4.5)`,
        ok: ratio >= 4.5,
      });
    }

    // 5. Control boundaries clear WCAG 1.4.11, which the hairline does not.
    const border = contrastRatio(t["--border-input"], surface);
    checks.push({
      label: `${theme}: input border meets non-text contrast`,
      detail: `contrast ${border.toFixed(2)}:1 (need >= 3.0)`,
      ok: border >= 3,
    });
  }

  return checks;
}

/** Convenience for running the audit against the stylesheet on disk. */
export function auditStylesheet(path = "src/app/globals.css"): Check[] {
  return auditPalette(readFileSync(path, "utf8"));
}
