// RV-RLY-02: check every Drizzle file so shallow CI checkouts need no merge base.
import { error } from 'node:console';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory =
  process.argv[2] ?? fileURLToPath(new URL('../apps/relay/drizzle/', import.meta.url));
const files = readdirSync(directory)
  .filter((file) => file.endsWith('.sql'))
  .sort();
if (files.length === 0) throw new Error('No relay migrations found');

for (const file of files) {
  const sql = readFileSync(join(directory, file), 'utf8');
  if (/^\s*--[ \t]*contract:[ \t]*\S/i.test(sql)) continue;

  // Ignore comments and quoted values/identifiers in Drizzle-generated statements.
  const statements = sql.replace(/--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"/g, ' ');
  const match = /\b(?:DROP\s+COLUMN|RENAME|SET\s+NOT\s+NULL)\b/i.exec(statements);
  if (!match) continue;
  const operation = match[0].replace(/\s+/g, ' ').toUpperCase();
  error(
    `${file}: ${operation} requires a leading "-- contract:" explanation (see apps/relay/drizzle/README.md)`,
  );
  process.exitCode = 1;
}
