import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { compileMatcher } from './matcher.js';

const regexString = z.string().min(1).superRefine((val, ctx) => {
  try {
    compileMatcher(val);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'invalid regular expression' });
  }
});

const webhookSchema = z.object({
  name: z.string().regex(/^[a-z0-9_-]+$/i, 'name may contain letters, digits, "_" and "-"'),
  url: z.url(),
  secret: z.string().min(16, 'webhook secret must be at least 16 characters'),
  /** Order-code pattern for this receiver; omit to receive every transaction. */
  pattern: regexString.optional(),
  /** Also deliver transactions the pattern does not match (matched_code = null). */
  deliverUnmatched: z.boolean().default(false),
  /** Include the unmodified bank description (may contain the sender's name). */
  includeRaw: z.boolean().default(false),
  maxAttempts: z.number().int().min(1).default(8),
  timeoutSeconds: z.number().int().min(1).max(120).default(10),
  baseDelaySeconds: z.number().int().min(1).default(30),
});

export const configSchema = z
  .object({
    imap: z.object({
      host: z.string().min(1),
      port: z.number().int().positive().default(993),
      secure: z.boolean().default(true),
      user: z.string().min(1),
      password: z.string().min(1),
      mailbox: z.string().default('INBOX'),
      pollIntervalSeconds: z.number().int().min(10).default(60),
      /** On first start also process bank mails from the last N days; 0 = only mail arriving from now on. */
      backfillDays: z.number().int().min(0).max(30).default(0),
      maxMessageBytes: z.number().int().min(10_000).default(2_000_000),
    }),
    banks: z.array(z.string().min(1)).min(1),
    emitDirections: z.array(z.enum(['in', 'out'])).min(1).default(['in']),
    webhooks: z.array(webhookSchema).min(1),
    database: z.object({ path: z.string().default('./data/bmw.sqlite') }).default({ path: './data/bmw.sqlite' }),
    /** Optional GET /healthz endpoint. Off unless configured. Reports counts only, never transaction content. */
    health: z
      .object({
        port: z.number().int().min(1).max(65535),
        /** Loopback by default: Docker's own health check runs inside the container. Use 0.0.0.0 only on a private network. */
        host: z.string().min(1).default('127.0.0.1'),
        /** Unhealthy when IMAP has not synced for this long. Default: 3 poll intervals, at least 180 s. */
        imapStaleSeconds: z.number().int().min(30).optional(),
      })
      .optional(),
    /** Optional signed webhook sent when deliveries die (retries exhausted or permanently refused). */
    alerts: z
      .object({
        url: z.url(),
        secret: z.string().min(16, 'alert secret must be at least 16 characters'),
        timeoutSeconds: z.number().int().min(1).max(120).default(10),
      })
      .optional(),
  })
  .superRefine((cfg, ctx) => {
    const seen = new Set<string>();
    for (const [i, w] of cfg.webhooks.entries()) {
      const key = w.name.toLowerCase();
      if (seen.has(key)) ctx.addIssue({ code: 'custom', path: ['webhooks', i, 'name'], message: 'duplicate webhook name' });
      seen.add(key);
    }
  });

export type Config = z.infer<typeof configSchema>;
export type WebhookConfig = Config['webhooks'][number];
export type AlertsConfig = NonNullable<Config['alerts']>;
export type HealthConfig = NonNullable<Config['health']>;

export function parseConfig(input: unknown): Config {
  return configSchema.parse(input);
}

/** Replaces ${VAR} in every string value; a missing variable is an error. */
export function expandEnv(value: unknown, env: Record<string, string | undefined>): unknown {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Z0-9_]+)\}/gi, (_, name: string) => {
      const v = env[name];
      if (v === undefined) throw new Error(`Environment variable ${name} is not set`);
      return v;
    });
  }
  if (Array.isArray(value)) return value.map((v) => expandEnv(v, env));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandEnv(v, env)]));
  }
  return value;
}

export function parseConfigYaml(text: string, env: Record<string, string | undefined> = process.env): Config {
  return parseConfig(expandEnv(parseYaml(text), env));
}

export function loadConfig(path: string, env: Record<string, string | undefined> = process.env): Config {
  return parseConfigYaml(readFileSync(path, 'utf8'), env);
}

/** Config text supplied through the environment: BMW_CONFIG_B64 (base64, safest on hosting panels) or BMW_CONFIG_YAML. */
export function inlineConfigText(env: Record<string, string | undefined> = process.env): string | null {
  const b64 = env.BMW_CONFIG_B64?.trim();
  if (b64) {
    const text = Buffer.from(b64, 'base64').toString('utf8');
    if (!text.trim()) throw new Error('BMW_CONFIG_B64 is empty after decoding');
    return text;
  }
  return env.BMW_CONFIG_YAML?.trim() ? (env.BMW_CONFIG_YAML as string) : null;
}

/** Config for the running service: inline text from the environment when set, otherwise the file at `path`. */
export function loadServiceConfig(path: string, env: Record<string, string | undefined> = process.env): Config {
  const inline = inlineConfigText(env);
  return inline ? parseConfigYaml(inline, env) : loadConfig(path, env);
}
