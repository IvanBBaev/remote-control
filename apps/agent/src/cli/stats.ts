import type { Container } from '../container.js';
import { demandReport, formatDemand } from '../core/demand-stats.js';
import { loadConfig } from '../core/load-config.js';
import { openDemand } from './agent-files.js';
import { EXIT_ERROR, EXIT_OK, parse, reportInvalidConfig } from './common.js';

export const STATS_HELP = `  stats [--json]           Show how many requests reached your phones in the last 7 days
                           and how many you approved, by kind of tool (counted on this
                           computer only, after "stats": { "demand": true } in the config)
`;

/**
 * `remotectl stats [--json]` (V3-P02): reads the local demand counter. It opens two local
 * files and never the network.
 */
export async function statsCommand(args: readonly string[], c: Container): Promise<number> {
  const { values } = parse(args, { options: { json: { type: 'boolean' } } });
  const loaded = await loadConfig(c.paths.config, c.fs, c.pathPort);
  if (loaded.status === 'invalid') {
    reportInvalidConfig(c, loaded);
    return EXIT_ERROR;
  }
  const enabled = loaded.status === 'ok' && loaded.config.stats.demand;
  const report = demandReport(await openDemand(c).read(), enabled, c.clock.now());
  if (values['json'] === true) {
    c.output.stdout(`${JSON.stringify(report, null, 2)}\n`);
    return EXIT_OK;
  }
  if (!enabled) {
    c.output.stdout(`Not counting. Set "stats": { "demand": true } in ${loaded.path}\n`);
    c.output.stdout('and restart the agent; the counts never leave this computer.\n');
  }
  if (enabled || report.prompts_7d + report.approvals_7d > 0) {
    c.output.stdout(`${formatDemand(report).join('\n')}\n`);
  }
  return EXIT_OK;
}
