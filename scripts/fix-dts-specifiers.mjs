#!/usr/bin/env node

// Declarations are emitted under `moduleResolution: bundler`, which keeps
// relative specifiers as written (`./client/LombardSDK`, `./core`). An ES
// module resolved under `node16` or `nodenext` needs the full path, so rewrite
// each relative specifier in the emitted `.d.ts` files to the `.js` file or
// `/index.js` it stands for. Usage: fix-dts-specifiers.mjs <dist-dir>...
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import process from 'node:process';

import ts from 'typescript';

import { fail, runCli } from './publishable-packages.mjs';

const DECLARATION_SUFFIX = '.d.ts';
const FULLY_SPECIFIED = ['.js', '.mjs', '.cjs', '.json'];
const ASSET_EXTENSIONS = ['.css'];

function listDeclarations(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith(DECLARATION_SUFFIX),
    )
    .map((entry) => join(entry.parentPath, entry.name));
}

function isRelative(specifier) {
  return (
    specifier === '.' ||
    specifier === '..' ||
    specifier.startsWith('./') ||
    specifier.startsWith('../')
  );
}

// `.`, `..` and `./dir/` can only name a directory.
function namesDirectory(specifier) {
  return specifier === '.' || specifier === '..' || specifier.endsWith('/');
}

// Same order as bundler resolution: a file wins over a directory index.
function fullySpecified(file, specifier) {
  if (FULLY_SPECIFIED.some((extension) => specifier.endsWith(extension))) {
    return specifier;
  }
  const target = resolve(dirname(file), specifier);
  if (
    !namesDirectory(specifier) &&
    existsSync(`${target}${DECLARATION_SUFFIX}`)
  ) {
    return `${specifier}.js`;
  }
  if (existsSync(join(target, `index${DECLARATION_SUFFIX}`))) {
    return `${specifier.replace(/\/$/, '')}/index.js`;
  }
  // A side-effect import of a stylesheet, such as `./Button.css`.
  if (ASSET_EXTENSIONS.includes(extname(specifier))) return specifier;
  return fail(`${file}: no declaration file for '${specifier}'`);
}

function specifierLiterals(sourceFile) {
  const literals = [];
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      literals.push(node.moduleSpecifier);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      literals.push(node.argument.literal);
    } else if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
      literals.push(node.name);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return literals;
}

function rewrite(file) {
  const text = readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const edits = specifierLiterals(sourceFile)
    .filter((literal) => isRelative(literal.text))
    .map((literal) => ({
      // Inside the quotes.
      start: literal.getStart(sourceFile) + 1,
      end: literal.getEnd() - 1,
      specifier: fullySpecified(file, literal.text),
    }))
    .filter(
      ({ start, end, specifier }) => text.slice(start, end) !== specifier,
    );

  if (edits.length === 0) return 0;

  let next = text;
  // From the end of the file, so earlier offsets stay valid.
  edits.sort((a, b) => b.start - a.start);
  for (const { start, end, specifier } of edits) {
    next = next.slice(0, start) + specifier + next.slice(end);
  }
  writeFileSync(file, next);
  return edits.length;
}

function main() {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) fail('usage: fix-dts-specifiers.mjs <dist-dir>...');

  for (const dir of dirs) {
    const files = listDeclarations(dir);
    if (files.length === 0) fail(`${dir}: no ${DECLARATION_SUFFIX} files`);
    const rewritten = files.reduce((sum, file) => sum + rewrite(file), 0);
    process.stdout.write(
      `${dir}: ${rewritten} specifiers rewritten in ${files.length} files\n`,
    );
  }
}

runCli(main);
