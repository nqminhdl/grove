import path from 'node:path';
import { DEFAULT_DB_PATH, DEFAULT_LM_STUDIO_URL, DEFAULT_PORT } from '../shared/limits.ts';

export interface CliOptions {
  port: number;
  host: string;
  dbPath: string;
  lmStudioUrl: string;
  dev: boolean;
  dbCheck: boolean;
  help: boolean;
}

export interface NodeSemver {
  major: number;
  minor: number;
  patch: number;
}

export class CliConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliConfigError';
  }
}

export function parseNodeSemver(versionString: string): NodeSemver {
  const cleaned = versionString.trim().replace(/^v/i, '').split('-')[0] ?? '';
  const parts = cleaned.split('.');
  const major = Number(parts[0] ?? 'NaN');
  const minor = Number(parts[1] ?? '0');
  const patch = Number(parts[2] ?? '0');
  if (!Number.isInteger(major) || !Number.isInteger(minor) || !Number.isInteger(patch)) {
    throw new CliConfigError(`Unable to parse Node.js version: "${versionString}".`);
  }
  return { major, minor, patch };
}

export function assertSupportedNodeVersion(versionString: string = process.versions.node): void {
  const parsed = parseNodeSemver(versionString);
  const supported =
    parsed.major > 26 ||
    (parsed.major === 26 && (parsed.minor > 15 || (parsed.minor === 15 && parsed.patch >= 1)));
  if (!supported) {
    throw new CliConfigError(
      `Unsupported Node.js version ${versionString}. Node.js >=26.15.1 is required for built-in node:sqlite and native TypeScript execution. Upgrade Node.js (see .nvmrc) and retry.`,
    );
  }
}

function parsePortValue(raw: string, source: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new CliConfigError(`Invalid ${source} value "${raw}": expected an integer TCP port (0-65535).`);
  }
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new CliConfigError(`Invalid ${source} value "${raw}": port must be between 0 and 65535.`);
  }
  return parsed;
}

export function resolveDbPath(rawPath: string, cwd: string = process.cwd()): string {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    throw new CliConfigError('Database path cannot be empty.');
  }
  if (trimmed === ':memory:') {
    return ':memory:';
  }
  return path.resolve(cwd, trimmed);
}

export function parseCliArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): CliOptions {
  let port = env.PORT !== undefined && env.PORT.trim() !== ''
    ? parsePortValue(env.PORT, 'PORT')
    : DEFAULT_PORT;

  let host = env.HOST !== undefined && env.HOST.trim() !== ''
    ? env.HOST.trim()
    : '127.0.0.1';

  let rawDbPath = env.DB_PATH !== undefined && env.DB_PATH.trim() !== ''
    ? env.DB_PATH
    : DEFAULT_DB_PATH;

  let lmStudioUrl = env.LM_STUDIO_URL !== undefined && env.LM_STUDIO_URL.trim() !== ''
    ? env.LM_STUDIO_URL.trim()
    : DEFAULT_LM_STUDIO_URL;

  let dev = false;
  let dbCheck = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--dev') {
      dev = true;
      continue;
    }
    if (arg === '--db-check') {
      dbCheck = true;
      continue;
    }
    if (arg === '--port') {
      const next = argv[i + 1];
      if (next === undefined) {
        throw new CliConfigError('Missing value after --port.');
      }
      port = parsePortValue(next, '--port');
      i += 1;
      continue;
    }
    if (arg.startsWith('--port=')) {
      port = parsePortValue(arg.slice('--port='.length), '--port');
      continue;
    }
    if (arg === '--host') {
      const next = argv[i + 1];
      if (next === undefined || next.trim() === '') {
        throw new CliConfigError('Missing value after --host.');
      }
      host = next.trim();
      i += 1;
      continue;
    }
    if (arg.startsWith('--host=')) {
      const val = arg.slice('--host='.length).trim();
      if (val === '') {
        throw new CliConfigError('Missing value after --host=.');
      }
      host = val;
      continue;
    }
    if (arg === '--db') {
      const next = argv[i + 1];
      if (next === undefined) {
        throw new CliConfigError('Missing value after --db.');
      }
      rawDbPath = next;
      i += 1;
      continue;
    }
    if (arg.startsWith('--db=')) {
      rawDbPath = arg.slice('--db='.length);
      continue;
    }
    if (arg === '--lm-studio-url') {
      const next = argv[i + 1];
      if (next === undefined || next.trim() === '') {
        throw new CliConfigError('Missing value after --lm-studio-url.');
      }
      lmStudioUrl = next.trim();
      i += 1;
      continue;
    }
    if (arg.startsWith('--lm-studio-url=')) {
      const val = arg.slice('--lm-studio-url='.length).trim();
      if (val === '') {
        throw new CliConfigError('Missing value after --lm-studio-url=.');
      }
      lmStudioUrl = val;
      continue;
    }

    throw new CliConfigError(`Unknown argument: "${arg}". Run with --help to see supported options.`);
  }

  return {
    port,
    host,
    dbPath: resolveDbPath(rawDbPath, cwd),
    lmStudioUrl,
    dev,
    dbCheck,
    help,
  };
}

export function formatCliHelp(): string {
  return [
    'Usage: node ./src/server/index.ts [options]',
    '',
    'Options:',
    `  --port <number>      Loopback TCP port (default: PORT env or ${DEFAULT_PORT})`,
    '  --host <address>     Bind address (default: HOST env or 127.0.0.1)',
    `  --db <path>          SQLite database path (default: DB_PATH env or ${DEFAULT_DB_PATH})`,
    `  --lm-studio-url <u>  Default LM Studio OpenAI API base URL (default: LM_STUDIO_URL env or ${DEFAULT_LM_STUDIO_URL})`,
    '  --dev                Mount Vite development middleware on loopback origin',
    '  --db-check           Run PRAGMA integrity_check, print counts, and exit',
    '  -h, --help           Show this help text',
  ].join('\n');
}
