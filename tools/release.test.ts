import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import {
  type AgentManifest,
  type CheckRun,
  checkRunProblems,
  isNewer,
  manifestProblems,
  packedManifestProblems,
  parseVersion,
  REPOSITORY_URL,
  rewriteManifestVersion,
  rewriteVersionSource,
  supportsTrustedPublishing,
  tagFor,
  tarballProblems,
} from './release.js';

const read = (path: string): Promise<string> =>
  readFile(new URL(`../${path}`, import.meta.url), 'utf8');

const good: AgentManifest = {
  name: 'remotectl',
  version: '0.1.0',
  files: ['dist'],
  bin: { remotectl: 'dist/cli.mjs' },
  scripts: { build: 'tsdown' },
  repository: { url: REPOSITORY_URL, directory: 'apps/agent' },
  publishConfig: { access: 'public', provenance: true },
};

describe('release versions (M1-09)', () => {
  it('parses x.y.z only', () => {
    expect(parseVersion('0.1.0')).toEqual([0, 1, 0]);
    expect(parseVersion('1.2.3-beta.1')).toBeUndefined();
    expect(parseVersion('01.0.0')).toBeUndefined();
  });

  it('accepts only strictly newer versions', () => {
    expect(isNewer('0.1.0', '0.0.1')).toBe(true);
    expect(isNewer('0.10.0', '0.9.9')).toBe(true);
    expect(isNewer('0.1.0', '0.1.0')).toBe(false);
    expect(isNewer('0.0.9', '0.1.0')).toBe(false);
    expect(isNewer('next', '0.1.0')).toBe(false);
  });

  it('rewrites package.json and version.ts in place', async () => {
    const manifest = await read('apps/agent/package.json');
    const bumped = rewriteManifestVersion(manifest, '0.1.0');
    expect((JSON.parse(bumped) as AgentManifest).version).toBe('0.1.0');
    expect(bumped.replace('"version": "0.1.0"', '')).toBe(
      manifest.replace(/"version": "[^"]*"/, ''),
    );
    const source = await read('apps/agent/src/version.ts');
    expect(rewriteVersionSource(source, '0.1.0')).toContain(
      "export const AGENT_VERSION = '0.1.0';",
    );
    expect(() => rewriteVersionSource('// nothing', '0.1.0')).toThrow(/AGENT_VERSION/);
    expect(() => rewriteManifestVersion('{}', '0.1.0')).toThrow(/version/);
  });
});

describe('release manifest check (M1-09)', () => {
  it('accepts a publishable manifest under its own tag', () => {
    expect(tagFor('0.1.0')).toBe('remotectl-v0.1.0');
    expect(manifestProblems(good, 'remotectl-v0.1.0')).toEqual([]);
  });

  it('rejects a tag that does not match the version', () => {
    expect(manifestProblems(good, 'remotectl-v0.2.0')).toEqual([
      'tag remotectl-v0.2.0 does not match remotectl-v0.1.0',
    ]);
  });

  it('rejects install scripts, runtime deps, privacy and missing provenance', () => {
    const bad: AgentManifest = {
      ...good,
      name: 'other',
      version: 'x',
      private: true,
      files: ['dist', 'src'],
      bin: {},
      scripts: { postinstall: 'node x.js' },
      dependencies: { zod: '4' },
      repository: { url: 'https://example.com/fork.git' },
      publishConfig: { access: 'restricted' },
    };
    expect(manifestProblems(bad, 'remotectl-vx')).toHaveLength(11);
  });

  it('reports each undeclared peer even when the peer map is missing', () => {
    const peerDependenciesMeta = { sdk: { optional: true }, other: { optional: true } };
    const manifest = { ...good, peerDependenciesMeta };
    const tag = 'remotectl-v0.1.0';
    const missing = 'peerDependenciesMeta lists other without a peerDependencies entry';
    expect(manifestProblems(manifest, tag)).toEqual([
      'peerDependenciesMeta lists sdk without a peerDependencies entry',
      missing,
    ]);
    expect(manifestProblems({ ...manifest, peerDependencies: { sdk: '^1' } }, tag)).toEqual([
      missing,
    ]);
  });

  it('passes for the committed apps/agent/package.json at its own tag', async () => {
    const manifest = JSON.parse(await read('apps/agent/package.json')) as AgentManifest;
    expect(manifestProblems(manifest, tagFor(manifest.version ?? ''))).toEqual([]);
  });
});

describe('release tarball check (M1-09)', () => {
  const entries = [
    'package/package.json',
    'package/README.md',
    'package/dist/cli.mjs',
    'package/dist/cli.mjs.map',
    'package/dist/hook.cjs',
  ];

  it('accepts the whitelisted layout', () => {
    expect(tarballProblems(entries)).toEqual([]);
  });

  it('rejects sources, nested files and a missing hook bundle', () => {
    expect(
      tarballProblems([
        'package/package.json',
        'package/dist/cli.mjs',
        'package/src/index.ts',
        'package/dist/a/b.js',
      ]),
    ).toEqual([
      'unexpected file package/src/index.ts',
      'unexpected file package/dist/a/b.js',
      'missing package/dist/hook.cjs',
    ]);
  });

  it('rejects workspace ranges and source exports in the packed manifest', () => {
    expect(packedManifestProblems({ exports: { './package.json': './package.json' } })).toEqual([]);
    expect(
      packedManifestProblems({
        exports: { '.': './src/index.ts' },
        devDependencies: { x: 'workspace:*' },
      }),
    ).toEqual(['packed manifest still has workspace: ranges', 'packed exports point into src/']);
  });
});

describe('npm version gate (RV-OPS-10)', () => {
  it.each(['10.9.9', '11.4.9', '11.5.0', '11.5.1-pre.0', ''])('rejects npm %s', (version) => {
    expect(supportsTrustedPublishing(version)).toBe(false);
  });

  it.each(['11.5.1', '11.6.0', '12.0.0'])('accepts npm %s', (version) => {
    expect(supportsTrustedPublishing(version)).toBe(true);
  });
});

describe('required checks gate (RV-OPS-04)', () => {
  const required = ['ci', 'agent-os', 'image'];
  const run = (id: number, name: string, rest: Partial<CheckRun> = {}): CheckRun => ({
    id,
    name,
    status: 'completed',
    conclusion: 'success',
    app: { slug: 'github-actions' },
    ...rest,
  });
  const green = required.map((name, index) => run(index + 1, name));

  it('passes when every required check ended in success', () => {
    expect(
      checkRunProblems([...green, run(9, 'webkit', { conclusion: 'failure' })], required),
    ).toEqual([]);
  });

  it('names a check that is missing, unfinished, failed or cancelled', () => {
    expect(checkRunProblems([], required)).toHaveLength(3);
    expect(
      checkRunProblems(
        [
          run(1, 'ci', { status: 'in_progress', conclusion: null }),
          run(2, 'agent-os', { conclusion: 'failure' }),
          run(3, 'image', { conclusion: 'cancelled' }),
        ],
        required,
      ),
    ).toEqual(['ci is in_progress', 'agent-os ended in failure', 'image ended in cancelled']);
  });

  it('lets the newest run of a name decide, in any order', () => {
    const rerun = run(20, 'ci', { conclusion: 'failure' });
    expect(checkRunProblems([rerun, ...green], required)).toEqual(['ci ended in failure']);
    expect(checkRunProblems([...green, run(30, 'ci'), rerun], required)).toEqual([]);
  });

  it('ignores a check of the same name from another app, and an empty requirement', () => {
    const foreign = run(20, 'ci', { app: { slug: 'other' } });
    expect(checkRunProblems([foreign], ['ci'])).toEqual(['ci did not run']);
    expect(checkRunProblems(green, [])).toEqual(['no required checks named']);
  });
});

describe('release workflow (M1-09)', () => {
  it('publishes only behind the gate job (RV-OPS-04)', async () => {
    const workflow = await read('.github/workflows/release.yml');
    const [gate, publish] = workflow.split(/^ {2}publish:$/m);
    expect(gate).toMatch(/^ {2}gate:$/m);
    expect(gate).toContain('git merge-base --is-ancestor');
    expect(gate).toContain('/check-runs');
    expect(gate).toContain('tools/release.ts checks ci agent-os image');
    expect(publish).toMatch(/^ {4}needs: gate$/m);
    expect(publish).toContain('tools/release.ts npm "$(npm --version)"');
  });

  it('publishes with OIDC provenance and never with a token', async () => {
    const workflow = await read('.github/workflows/release.yml');
    expect(workflow).toMatch(/tags:\s*\n\s*- 'remotectl-v\*'/);
    expect(workflow).toContain('id-token: write');
    expect(workflow).toContain('npm publish');
    expect(workflow).toContain('--provenance');
    expect(workflow).toContain('npm audit signatures');
    expect(workflow).toContain('tools/release.ts verify');
    expect(workflow).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN/);
  });
});
