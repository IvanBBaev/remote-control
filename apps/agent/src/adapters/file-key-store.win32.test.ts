import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DEVICE_KEY_FILE, createFileKeyStore } from './file-key-store.js';
import { createNodeFileSystem, nodePaths } from './node-file-system.js';
import { systemRandom } from './system-random.js';

/**
 * The accounts an SDDL string grants access to: `(A;ID;FA;;;SY)` grants `SY`. SDDL holds
 * SIDs and fixed aliases, so the test does not depend on the display language.
 */
function grantees(sddl: string): string[] {
  return [...sddl.matchAll(/\((X?A);[^;]*;[^;]*;[^;]*;[^;]*;([^;)]+)/g)].map((ace) => ace[2]!);
}

describe('grantees', () => {
  it('lists allow entries only', () => {
    expect(grantees('D:AI(D;;FA;;;WD)(A;ID;FA;;;SY)(A;ID;0x1200a9;;;S-1-5-21-1-2-3-1001)')).toEqual(
      ['SY', 'S-1-5-21-1-2-3-1001'],
    );
  });
});

// The agent sets no POSIX mode on Windows: the key file is private because it inherits the
// ACL of the user's profile (`enforcePermissions: false`, Q16).
describe.skipIf(process.platform !== 'win32')('device key ACL on Windows (RV-QA-12)', () => {
  let base: string;
  beforeEach(async () => {
    // Under %LOCALAPPDATA%\Temp, so it inherits from the profile as the data directory does.
    base = await mkdtemp(join(tmpdir(), 'remotectl-acl-'));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it('grants the current user, and otherwise only SYSTEM and Administrators', async () => {
    const dir = join(base, 'data');
    await createFileKeyStore({
      dir,
      fs: createNodeFileSystem(systemRandom),
      paths: nodePaths,
      random: systemRandom,
      clock: { now: () => 1_760_000_000_000 },
      enforcePermissions: false,
    }).loadOrCreateDeviceKey();

    // `icacls /save` writes the SDDL as UTF-16LE; `whoami` prints `"name","S-1-…"`.
    const saved = join(base, 'acl.txt');
    execFileSync('icacls', [join(dir, DEVICE_KEY_FILE), '/save', saved]);
    const acl = await readFile(saved, 'utf16le');
    const whoami = execFileSync('whoami', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' });
    const user = /S-1-[\d-]+/.exec(whoami)![0];
    // The built-in administrator (RID 500, the hosted CI runner) is written as `LA`.
    const self = user.endsWith('-500') ? [user, 'LA'] : [user];

    const granted = grantees(acl);
    expect(
      granted.some((sid) => self.includes(sid)),
      acl,
    ).toBe(true);
    // SYSTEM and Administrators can take any file, like root on POSIX. Nobody else: no
    // Everyone (WD), Users (BU) or Authenticated Users (AU).
    expect(
      granted.filter((sid) => ![...self, 'SY', 'BA'].includes(sid)),
      acl,
    ).toEqual([]);
  });
});
