#!/usr/bin/env node

// Type-checks every published entry point the way a consumer sees it, under
// `moduleResolution: nodenext` and `bundler`, then reports the errors inside
// the packages' own declaration files. A consumer's `skipLibCheck` hides those
// and leaves the affected exports typed `any`. Run from the repository root
// after `yarn build`.
import { join, resolve, sep } from 'node:path';
import process from 'node:process';

import ts from 'typescript';

import {
  fail,
  PUBLISH_ORDER,
  readManifest,
  runCli,
} from './publishable-packages.mjs';

const ROOT = process.cwd();
const CONSUMER = join(ROOT, 'published-types-consumer.mts');
const PACKAGES_DIR = join(ROOT, 'packages') + sep;

const BASE_OPTIONS = {
  target: ts.ScriptTarget.ESNext,
  lib: ['lib.esnext.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
  strict: true,
  noEmit: true,
  // Only the packages' own declarations are checked, file by file, below.
  skipLibCheck: false,
};

const RESOLUTION_MODES = {
  nodenext: {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  },
  bundler: {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  },
};

// Conditional exports only: a plain string target such as `./package.json`
// carries no types. Wildcards and nested conditions are listed, not checked.
function exportedEntries() {
  return PUBLISH_ORDER.flatMap((name) => {
    const pkg = readManifest(name);
    const exportsMap = pkg.exports ?? { '.': { types: pkg.types } };
    return Object.entries(exportsMap)
      .filter(([, target]) => typeof target === 'object' && target !== null)
      .map(([subpath, target]) => ({
        specifier:
          subpath === '.' ? pkg.name : `${pkg.name}/${subpath.slice(2)}`,
        checkable: !subpath.includes('*') && 'types' in target,
      }));
  });
}

function createHost(options, source) {
  const host = ts.createCompilerHost(options);
  const { fileExists, getSourceFile, readFile } = host;
  return {
    ...host,
    fileExists: (fileName) =>
      resolve(fileName) === CONSUMER || fileExists.call(host, fileName),
    readFile: (fileName) =>
      resolve(fileName) === CONSUMER ? source : readFile.call(host, fileName),
    getSourceFile: (fileName, languageVersion, ...rest) =>
      resolve(fileName) === CONSUMER
        ? ts.createSourceFile(fileName, source, languageVersion)
        : getSourceFile.call(host, fileName, languageVersion, ...rest),
  };
}

function isOwnFile(sourceFile) {
  const path = resolve(sourceFile.fileName);
  if (path === CONSUMER) return true;
  return (
    path.startsWith(PACKAGES_DIR) && !path.includes(`${sep}node_modules${sep}`)
  );
}

function check(source, mode) {
  const options = { ...BASE_OPTIONS, ...RESOLUTION_MODES[mode] };
  const program = ts.createProgram(
    [CONSUMER],
    options,
    createHost(options, source),
  );
  return [
    ...program.getOptionsDiagnostics(),
    ...program.getGlobalDiagnostics(),
    ...program
      .getSourceFiles()
      .filter(isOwnFile)
      .flatMap((sourceFile) => program.getSemanticDiagnostics(sourceFile)),
  ];
}

function main() {
  const entries = exportedEntries();
  const specifiers = entries
    .filter(({ checkable }) => checkable)
    .map(({ specifier }) => specifier);
  const skipped = entries
    .filter(({ checkable }) => !checkable)
    .map(({ specifier }) => specifier);
  if (skipped.length > 0) {
    process.stdout.write(`not checked: ${skipped.join(', ')}\n`);
  }

  const source = specifiers
    .map((specifier, i) => `export type * as entry${i} from '${specifier}';`)
    .join('\n');

  let failed = 0;
  for (const mode of Object.keys(RESOLUTION_MODES)) {
    const diagnostics = check(source, mode);
    if (diagnostics.length > 0) {
      failed += diagnostics.length;
      process.stderr.write(
        ts.formatDiagnostics(diagnostics, {
          getCanonicalFileName: (fileName) => fileName,
          getCurrentDirectory: () => ROOT,
          getNewLine: () => '\n',
        }),
      );
    }
    process.stdout.write(
      `${mode}: ${specifiers.length} entry points, ${diagnostics.length} errors\n`,
    );
  }
  if (failed > 0) fail(`${failed} errors in published declarations`);
}

runCli(main);
