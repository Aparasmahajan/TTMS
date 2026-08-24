import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Contrast, at WCAG AA, on both themes (§9 Accessibility, §12 Visual direction).
 *
 * Part of the §3.9 pass, and the part worth automating: a token swap that looks fine in the
 * light theme and drops the dark theme's secondary text to 3.9:1 is invisible in review and
 * obvious to a ratio. The palette lives in one file by design, so every pair the product
 * actually renders can be checked without a browser.
 *
 * The thresholds are the standard ones: 4.5:1 for body text — everything here is 11–13px, so
 * nothing qualifies for the large-text exemption — and 3:1 for the borders, markers and focus
 * rings that carry meaning without being text (WCAG 1.4.11, non-text contrast).
 *
 * Colour is never the only carrier of meaning in this product (§12: markers are a shape plus
 * a label), so these ratios are about legibility rather than about decoding a status.
 */

const TOKENS = readFileSync(path.join(process.cwd(), 'apps/web/app/tokens.css'), 'utf8');

type Rgb = [number, number, number];

/** The custom properties declared in one selector block. */
function palette(selector: string): Record<string, string> {
  const start = TOKENS.indexOf(selector);
  expect(start, `${selector} exists in tokens.css`).toBeGreaterThan(-1);
  const open = TOKENS.indexOf('{', start);
  const close = TOKENS.indexOf('\n}', open);
  const body = TOKENS.slice(open, close);

  const out: Record<string, string> = {};
  for (const [, name, value] of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    out[name!] = value!.trim();
  }
  return out;
}

const LIGHT = palette(':root {');
const DARK = { ...LIGHT, ...palette(":root[data-theme='dark']") };

function parse(value: string): Rgb {
  const hex = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (hex) {
    const digits = hex[1]!;
    return [
      parseInt(digits.slice(0, 2), 16),
      parseInt(digits.slice(2, 4), 16),
      parseInt(digits.slice(4, 6), 16),
    ];
  }
  const rgba = /^rgba?\(([^)]+)\)$/.exec(value.trim());
  if (rgba) {
    const parts = rgba[1]!.split(',').map((part) => Number(part.trim()));
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
  }
  throw new Error(`Cannot parse colour: ${value}`);
}

/** Relative luminance, per WCAG 2.1. */
function luminance([r, g, b]: Rgb): number {
  const channel = (value: number): number => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function ratio(foreground: string, background: string): number {
  const lighter = Math.max(luminance(parse(foreground)), luminance(parse(background)));
  const darker = Math.min(luminance(parse(foreground)), luminance(parse(background)));
  return (lighter + 0.05) / (darker + 0.05);
}

/** Every text pair the product renders, as token names. */
const TEXT_PAIRS: [string, string, string][] = [
  ['--ink', '--ground', 'body text on the page ground'],
  ['--ink', '--surface', 'body text on a card or panel'],
  ['--ink', '--surface-sunken', 'body text on a board column'],
  ['--ink', '--surface-raised', 'body text in a popover'],
  ['--ink-secondary', '--surface', 'secondary text on a panel'],
  ['--ink-secondary', '--ground', 'secondary text on the ground'],
  ['--ink-secondary', '--surface-sunken', 'a column header'],
  // Metadata is 11px text, not decoration, so it is held to 4.5:1 — and it is read on the
  // page ground far more often than on a white panel, which is the pair that was failing.
  ['--ink-tertiary', '--surface', 'metadata on a panel'],
  ['--ink-tertiary', '--ground', 'metadata on the page ground'],
  ['--ink-tertiary', '--surface-sunken', 'metadata on a board column'],
  // The active sidebar item and a selected row are accent-faint, and both carry metadata.
  ['--ink-tertiary', '--accent-faint', 'metadata on the active sidebar item'],
  ['--ink-secondary', '--accent-faint', 'secondary text on a selected row'],
  ['--accent-ink', '--accent', 'the primary button label'],
  ['--accent-ink', '--accent-hover', 'the primary button, hovered'],
  ['--accent-ink', '--accent-active', 'the primary button, pressed'],
  ['--accent', '--surface', 'a link on a panel'],
  ['--accent', '--accent-faint', 'an active filter chip'],
  ['--danger', '--surface', 'an error message'],
  ['--danger', '--danger-faint', 'an error banner'],
  ['--warning', '--warning-faint', 'the read-only storage banner'],
  ['--positive', '--positive-faint', 'a done-category marker'],
  ['--ink', '--accent-faint', 'a selected list row'],
];

/**
 * Non-text pairs: borders and markers that carry meaning. 3:1 under WCAG 1.4.11.
 *
 * `--line` and `--line-faint` are deliberately absent. They are decorative hairlines
 * separating regions that are already distinguished by background and spacing, and holding a
 * 1px separator to 3:1 would mean drawing the whole product in near-black — the opposite of
 * §12's line-drawing direction. `--line-strong`, which draws control borders, is included.
 */
const NON_TEXT_PAIRS: [string, string, string][] = [
  ['--line-strong', '--surface', 'a control border'],
  ['--line-strong', '--ground', 'a control border on the ground'],
  ['--focus-ring', '--surface', 'the focus ring on a panel'],
  ['--focus-ring', '--ground', 'the focus ring on the ground'],
  ['--accent', '--ground', 'the accent against the ground'],
  ['--line-strong', '--surface-sunken', 'a control border on a board column'],
];

describe.each([
  ['light', LIGHT],
  ['dark', DARK],
])('%s theme contrast', (_name, tokens) => {
  it.each(TEXT_PAIRS)('%s on %s reaches 4.5:1 — %s', (foreground, background) => {
    const value = ratio(tokens[foreground]!, tokens[background]!);
    expect(Number(value.toFixed(2))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(NON_TEXT_PAIRS)('%s on %s reaches 3:1 — %s', (foreground, background) => {
    const value = ratio(tokens[foreground]!, tokens[background]!);
    expect(Number(value.toFixed(2))).toBeGreaterThanOrEqual(3);
  });
});

describe('the token file itself', () => {
  it('defines every colour the dark theme is expected to swap', () => {
    // A token the dark block forgets silently keeps its light value, which is the one bug
    // this file cannot catch by ratio alone — the pair would still be checked, in the wrong
    // theme's colours.
    const swapped = Object.keys(palette(":root[data-theme='dark']"));
    for (const token of ['--ground', '--surface', '--ink', '--ink-secondary', '--accent', '--accent-ink', '--focus-ring']) {
      expect(swapped, token).toContain(token);
    }
  });

  it('keeps motion tokens behind prefers-reduced-motion', () => {
    expect(TOKENS).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    const block = TOKENS.slice(TOKENS.indexOf('prefers-reduced-motion'));
    expect(block).toMatch(/--motion-fast:\s*0ms/);
    expect(block).toMatch(/--motion:\s*0ms/);
  });

  it('holds the density the brief asks for: 28–32px rows, 11–13px type', () => {
    expect(LIGHT['--row-height']).toBe('28px');
    expect(LIGHT['--row-height-relaxed']).toBe('32px');
    expect(LIGHT['--text-body']).toBe('13px');
    expect(LIGHT['--text-metadata']).toBe('11px');
  });
});
