import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runLicenseCheck, type ModuleInfos } from '@lizenz/checker';

const ALLOWED_CODE_LICENSES = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
]);

const FONT_PACKAGE_PREFIX = '@fontsource/';

type SpdxToken =
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'and' }
  | { type: 'or' }
  | { type: 'id'; value: string };

function tokenizeSpdx(raw: string): SpdxToken[] {
  const tokens: SpdxToken[] = [];
  let i = 0;
  const text = raw.trim();

  while (i < text.length) {
    const ch = text[i];
    if (ch === undefined || /\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i += 1;
      continue;
    }
    let end = i;
    while (end < text.length && !/[\s()]/.test(text[end] ?? '')) {
      end += 1;
    }
    const word = text.slice(i, end);
    if (word === 'AND') {
      tokens.push({ type: 'and' });
    } else if (word === 'OR') {
      tokens.push({ type: 'or' });
    } else {
      tokens.push({ type: 'id', value: word });
    }
    i = end;
  }

  return tokens;
}

function isSingleLicenseAllowed(licenseId: string, packageName: string): boolean {
  const normalized = licenseId.split(/\s+WITH\s+/i)[0]?.trim() ?? licenseId;
  if (ALLOWED_CODE_LICENSES.has(normalized)) {
    return true;
  }
  if (normalized === 'OFL-1.1' && packageName.startsWith(FONT_PACKAGE_PREFIX)) {
    return true;
  }
  return false;
}

/**
 * Parses compound SPDX expressions (`AND` / `OR` / parentheses) strictly so
 * copyleft terms inside `AND` (e.g. `MIT AND GPL-3.0`) always fail while dual permissive
 * choices inside `OR` (e.g. `(MPL-2.0 OR Apache-2.0)`) pass.
 */
export function isSpdxExpressionPermitted(
  rawExpression: string | string[] | undefined,
  packageName: string,
): boolean {
  if (rawExpression === undefined) {
    return false;
  }
  if (Array.isArray(rawExpression)) {
    return rawExpression.some((entry) => isSpdxExpressionPermitted(entry, packageName));
  }
  const trimmed = rawExpression.trim();
  if (trimmed.length === 0 || trimmed === 'UNKNOWN' || trimmed.includes('*')) {
    return false;
  }

  const tokens = tokenizeSpdx(trimmed);
  let pos = 0;

  const parseOr = (): boolean => {
    let left = parseAnd();
    while (tokens[pos]?.type === 'or') {
      pos += 1;
      const right = parseAnd();
      left = left || right;
    }
    return left;
  };

  const parseAnd = (): boolean => {
    let left = parsePrimary();
    while (tokens[pos]?.type === 'and') {
      pos += 1;
      const right = parsePrimary();
      left = left && right;
    }
    return left;
  };

  const parsePrimary = (): boolean => {
    const tok = tokens[pos];
    if (tok === undefined) {
      return false;
    }
    if (tok.type === 'lparen') {
      pos += 1;
      const val = parseOr();
      if (tokens[pos]?.type !== 'rparen') {
        return false;
      }
      pos += 1;
      return val;
    }
    if (tok.type === 'id') {
      pos += 1;
      // Reject unapproved `WITH <exception>` clauses unless explicit LicenseRef/standard permissive exception
      const withToken = tokens[pos];
      if (withToken?.type === 'id' && withToken.value === 'WITH') {
        const exceptionTok = tokens[pos + 1];
        if (exceptionTok?.type !== 'id' || !['GCC-exception-3.1', 'LLVM-exception'].includes(exceptionTok.value)) {
          return false;
        }
        pos += 2;
      }
      return isSingleLicenseAllowed(tok.value, packageName);
    }
    return false;
  };

  const result = parseOr();
  return pos === tokens.length && result;
}

function formatThirdPartyNotices(infos: ModuleInfos): string {
  const lines: string[] = [
    'THIRD-PARTY SOFTWARE NOTICES',
    '============================',
    '',
    'This project is licensed under the Apache License, Version 2.0.',
    'The production dependencies below are bundled or executed under their respective licenses:',
    '',
  ];

  const sortedEntries = Object.entries(infos).sort(([a], [b]) => a.localeCompare(b));
  for (const [pkgId, info] of sortedEntries) {
    const licenseStr = Array.isArray(info.licenses)
      ? info.licenses.join(' OR ')
      : String(info.licenses ?? 'UNKNOWN');
    const sourceUrl = info.repository ?? info.url ?? '';
    const copyright = info.copyright ? ` | ${info.copyright}` : '';
    lines.push(`- ${pkgId} (${licenseStr})${sourceUrl ? ` — ${sourceUrl}` : ''}${copyright}`);
  }
  lines.push('');
  return lines.join('\n');
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const writeMode = args.has('--write');
  const checkMode = args.has('--check') || !writeMode;

  const projectRoot = path.resolve(import.meta.dirname, '..');
  const clarificationsFile = path.join(projectRoot, 'scripts', 'license-clarifications.json');
  const noticesPath = path.join(projectRoot, 'THIRD_PARTY_NOTICES');

  const infos = await runLicenseCheck({
    start: projectRoot,
    production: true,
    excludePrivatePackages: true,
    clarificationsFile,
    clarificationsMatchAll: true,
  });

  const violations: string[] = [];
  for (const [pkgId, info] of Object.entries(infos)) {
    const atIndex = pkgId.lastIndexOf('@');
    const pkgName = atIndex > 0 ? pkgId.slice(0, atIndex) : pkgId;
    if (!isSpdxExpressionPermitted(info.licenses, pkgName)) {
      violations.push(`${pkgId}: disallowed or unverified license "${String(info.licenses)}"`);
    }
  }

  if (violations.length > 0) {
    process.stderr.write(`License audit failed (${violations.length} violation(s)):\n`);
    for (const v of violations) {
      process.stderr.write(`  - ${v}\n`);
    }
    process.exitCode = 1;
    return;
  }

  const generatedNotices = formatThirdPartyNotices(infos);

  if (writeMode) {
    fs.writeFileSync(noticesPath, generatedNotices, 'utf8');
    process.stdout.write(
      `Wrote ${noticesPath} covering ${Object.keys(infos).length} production dependencies.\n`,
    );
    return;
  }

  if (checkMode) {
    if (!fs.existsSync(noticesPath)) {
      process.stderr.write(
        `Missing ${noticesPath}. Run "node ./scripts/checkLicenses.ts --write" to generate it.\n`,
      );
      process.exitCode = 1;
      return;
    }
    const existing = fs.readFileSync(noticesPath, 'utf8');
    if (existing !== generatedNotices) {
      process.stderr.write(
        `${noticesPath} is out of date. Run "node ./scripts/checkLicenses.ts --write" to update it.\n`,
      );
      process.exitCode = 1;
      return;
    }
    process.stdout.write(
      `License check OK: ${Object.keys(infos).length} production dependencies verified and THIRD_PARTY_NOTICES is up to date.\n`,
    );
  }
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  void main();
}
