import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

export const DEFAULT_DB = './data/bmw.sqlite';

/** Reads only database.path from YAML text, so the CLI needs no IMAP password or webhook secrets in the environment. */
export function databasePathFromYaml(text: string): string {
  const doc = parseYaml(text) as { database?: { path?: unknown } } | null;
  const p = doc?.database?.path;
  return typeof p === 'string' && p ? p : DEFAULT_DB;
}

export function readDatabasePath(configPath: string): string {
  return databasePathFromYaml(readFileSync(configPath, 'utf8'));
}

/** Pulls the global --db / --config options (with their values) out of argv. */
export function extractGlobals(argv: string[]): { db?: string; config?: string; rest: string[] } {
  const rest: string[] = [];
  const out: { db?: string; config?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if ((a === '--db' || a === '--config') && argv[i + 1] !== undefined) {
      out[a === '--db' ? 'db' : 'config'] = argv[++i]!;
    } else rest.push(a);
  }
  return { ...out, rest };
}
