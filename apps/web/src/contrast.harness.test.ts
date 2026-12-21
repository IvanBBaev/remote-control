import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8');
const [light, dark] = css.split('@media (prefers-color-scheme: dark)');

function palette(source: string) {
  const block = /:root\s*\{([^}]*)\}/.exec(source)?.[1] ?? '';
  const colors: Record<string, string> = {};
  for (const match of block.matchAll(/--color-([a-z-]+):\s*#([\da-f]{6});/gi)) {
    colors[match[1]!] = match[2]!;
  }
  return colors;
}

// WCAG relative luminance of an opaque sRGB colour.
function luminance(hex: string) {
  const channel = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

for (const [scheme, colors] of [
  ['light', palette(light!)],
  ['dark', { ...palette(light!), ...palette(dark!) }],
] as const) {
  describe(`${scheme} theme text contrast (RV-WEB-06)`, () => {
    function check(text: string, background: string) {
      it(`${text} on ${background} meets 4.5:1`, () => {
        const a = luminance(colors[text]!);
        const b = luminance(colors[background]!);
        expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(4.5);
      });
    }
    for (const text of ['text', 'muted', 'accent', 'danger', 'success']) {
      check(text, 'bg');
      check(text, 'surface');
    }
    check('accent-text', 'accent'); // Primary actions
    check('accent-text', 'danger'); // Hidden character markers
  });
}
