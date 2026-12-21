// RV-ARC-07: static ESM imports and re-exports in production sources.
// Dynamic imports are lazy boundaries. --types also follows erased declarations.
import console from 'node:console';
import { relative } from 'node:path';

import ts from 'typescript';

const root = process.cwd();
const types = process.argv.includes('--types');
const options = { moduleResolution: ts.ModuleResolutionKind.Bundler };
const cache = ts.createModuleResolutionCache(root, (path) => path, options);
const files = new Set(
  ts.sys.readDirectory(
    root,
    ['.ts', '.tsx'],
    ['**/*.test.*', '**/*.d.ts'],
    ['apps/*/src/**/*', 'packages/*/src/**/*'],
  ),
);
if (!files.size) throw new Error('No workspace sources found');

function* dependencies(file) {
  const source = ts.createSourceFile(file, ts.sys.readFile(file), ts.ScriptTarget.Latest);
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    if (!types && (statement.isTypeOnly || statement.importClause?.isTypeOnly)) continue;
    const specifier = statement.moduleSpecifier;
    if (!specifier || !ts.isStringLiteral(specifier)) continue;
    // Use TS resolution for .js -> .ts(x), directory indexes and workspace exports.
    const target = ts.resolveModuleName(
      specifier.text,
      file,
      options,
      ts.sys,
      cache,
    ).resolvedModule;
    if (target && files.has(target.resolvedFileName)) yield target.resolvedFileName;
  }
}

const visited = new Set();
const stack = new Map();
let cycles = 0;
function visit(file) {
  if (stack.has(file)) {
    const path = [...stack.keys()].slice(stack.get(file)).concat(file);
    console.error(path.map((entry) => relative(root, entry)).join(' -> '));
    cycles++;
    return;
  }
  if (visited.has(file)) return;
  visited.add(file);
  stack.set(file, stack.size);
  for (const dependency of dependencies(file)) visit(dependency);
  stack.delete(file);
}
for (const file of files) visit(file);
console.log(`${cycles} ${types ? 'runtime + type' : 'runtime'} cycles`);
if (cycles) process.exitCode = 1;
