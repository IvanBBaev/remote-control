import { compareMain } from './compare.js';

process.exitCode = compareMain(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
});
