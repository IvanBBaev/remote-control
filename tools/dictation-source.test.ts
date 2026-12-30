import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

// I3: speech stays on the phone. The recognizer may use Apple's servers unless every
// request forbids it, so the source itself is held to that.
it('recognizes on the device only and has no way to reach the network', () => {
  const folder = fileURLToPath(new URL('../apps/mobile/modules/dictation/ios/', import.meta.url));
  const swift = readdirSync(folder)
    .filter((name) => name.endsWith('.swift'))
    .map((name) => readFileSync(join(folder, name), 'utf8'))
    .join('\n');
  const count = (pattern: RegExp) => swift.match(pattern)?.length ?? 0;
  expect(count(/RecognitionRequest\(\)/g)).toBe(1);
  expect(count(/requiresOnDeviceRecognition = true/g)).toBe(1);
  expect(count(/requiresOnDeviceRecognition = false/g)).toBe(0);
  expect(swift).toContain('recognizer.supportsOnDeviceRecognition');
  expect(swift.match(/^import .+$/gm)).toEqual([
    'import AVFoundation',
    'import ExpoModulesCore',
    'import Speech',
  ]);
  expect(swift).not.toMatch(/URLSession|URLRequest|NSURL|CFSocket|CFStream|https?:|contentsOf/);
  const app = JSON.parse(
    readFileSync(new URL('../apps/mobile/app.json', import.meta.url), 'utf8'),
  ) as { expo: { ios: { infoPlist: Record<string, string> } } };
  expect(app.expo.ios.infoPlist).toHaveProperty('NSMicrophoneUsageDescription');
  expect(app.expo.ios.infoPlist['NSSpeechRecognitionUsageDescription']).toContain('on this phone');
});
