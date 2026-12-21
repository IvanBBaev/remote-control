/**
 * Why the running CLI file is not a stable place for a service to execute, or
 * `undefined` when it is (D22, 06 §5.4). launchd keeps the path forever, so it must
 * survive cache cleanups: the npx cache (`…/_npx/<hash>/…`), the pnpm dlx cache
 * (`…/dlx/…`) and anything under the temp directory are refused, and so is a source
 * file (`.ts`, run through a loader) that `node` cannot execute directly.
 */
export function installLocationProblem(
  scriptPath: string,
  tmpdir: string,
  execPath?: string,
): string | undefined {
  const segments = scriptPath.split(/[\\/]/);
  if (segments.includes('_npx')) return 'it is running from the npx cache';
  if (segments.includes('dlx')) return 'it is running from the pnpm dlx cache';
  const temp = tmpdir.replace(/[\\/]+$/, '');
  if (temp !== '' && (scriptPath.startsWith(`${temp}/`) || scriptPath.startsWith(`${temp}\\`))) {
    return 'it is running from the temporary directory';
  }
  if (!/\.[cm]?js$/.test(scriptPath)) return 'it is not running from a built package';
  return execPath === undefined ? undefined : nodeLocationWarning(execPath);
}

/** A pinned version may disappear on cleanup, but is still usable until then. */
export function nodeLocationWarning(execPath: string): string | undefined {
  const path = execPath.replaceAll('\\', '/').toLowerCase();
  if (/\/(?:\.nvm\/versions|fnm\/node-versions|\.asdf\/installs|mise\/installs)\//.test(path)) {
    return 'Version-manager cleanup can remove the Node executable used by services and hooks. Use a stable Node installation or reinstall services and hooks before removing this version.';
  }
  return undefined;
}
