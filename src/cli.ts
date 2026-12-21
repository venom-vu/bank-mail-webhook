#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { HELP, runCli } from './cli/index.js';
import { inlineConfigText } from './core/config.js';
import { DEFAULT_DB, databasePathFromYaml, extractGlobals, readDatabasePath } from './cli/globals.js';
import { SqliteStore } from './store/sqlite.js';

async function main(): Promise<number> {
  const g = extractGlobals(process.argv.slice(2));

  if (g.rest.length === 0 || g.rest[0] === 'help' || g.rest.includes('--help') || g.rest.includes('-h')) {
    console.log(HELP.trimEnd());
    return g.rest.length === 0 ? 2 : 0;
  }

  const configPath = g.config ?? process.env.BMW_CONFIG ?? (existsSync('./config.yml') ? './config.yml' : undefined);
  const inlineYaml = inlineConfigText();
  const dbPath =
    g.db ?? process.env.BMW_DB ?? (inlineYaml ? databasePathFromYaml(inlineYaml) : configPath ? readDatabasePath(configPath) : DEFAULT_DB);
  if (!existsSync(dbPath)) {
    console.error(`Database not found: ${dbPath}\nUse --db <file> or --config <file>.`);
    return 2;
  }

  const store = new SqliteStore(dbPath);
  try {
    return await runCli(g.rest, { store, out: (l) => console.log(l), err: (l) => console.error(l) });
  } finally {
    await store.close();
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(`fatal: ${err instanceof Error ? err.message : 'unknown error'}`);
    process.exit(1);
  },
);
