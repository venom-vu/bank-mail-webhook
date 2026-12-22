import { createServer, type Server } from 'node:http';
import type { DeliveryStats } from '../store/types.js';

export interface HealthInput {
  imap: { connected: boolean; lastSyncAt: Date | null; deferred: boolean };
  deliveries: DeliveryStats;
  startedAt: Date;
  now: Date;
  /** IMAP is unhealthy when its last sync is older than this. */
  imapStaleMs: number;
  /** A pending delivery overdue by more than this means the worker is stuck. */
  workerStuckMs: number;
}

export interface HealthReport {
  status: 'ok' | 'unhealthy';
  problems: string[];
  imap: { connected: boolean; last_sync_age_seconds: number | null; mail_deferred: boolean };
  deliveries: { pending: number; dead: number; oldest_pending_overdue_seconds: number };
  uptime_seconds: number;
}

/**
 * Pure verdict. Counts and ages only: no transaction content, addresses or credentials.
 * Dead deliveries are reported but do not make the service unhealthy: a restart would not fix
 * them (the receiver or its secret is the problem), they need `replay`.
 */
export function evaluateHealth(i: HealthInput): HealthReport {
  const problems: string[] = [];
  const syncAge = i.imap.lastSyncAt ? i.now.getTime() - i.imap.lastSyncAt.getTime() : null;

  if (!i.imap.connected) problems.push('imap-disconnected');
  if (syncAge === null) {
    // Give the first sync time to finish before calling it a failure.
    if (i.now.getTime() - i.startedAt.getTime() > i.imapStaleMs) problems.push('imap-never-synced');
  } else if (syncAge > i.imapStaleMs) {
    problems.push('imap-sync-stale');
  }

  const overdueMs = i.deliveries.oldestPendingDueAt ? Math.max(0, i.now.getTime() - Date.parse(i.deliveries.oldestPendingDueAt)) : 0;
  if (overdueMs > i.workerStuckMs) problems.push('delivery-worker-stuck');

  return {
    status: problems.length === 0 ? 'ok' : 'unhealthy',
    problems,
    imap: {
      connected: i.imap.connected,
      last_sync_age_seconds: syncAge === null ? null : Math.round(syncAge / 1000),
      mail_deferred: i.imap.deferred,
    },
    deliveries: {
      pending: i.deliveries.pending,
      dead: i.deliveries.dead,
      oldest_pending_overdue_seconds: Math.round(overdueMs / 1000),
    },
    uptime_seconds: Math.round((i.now.getTime() - i.startedAt.getTime()) / 1000),
  };
}

/** Serves GET /healthz (200 ok, 503 unhealthy). Every other path or method gets 404/405. */
export function startHealthServer(opts: {
  port: number;
  host: string;
  report: () => Promise<HealthReport>;
  log?: (message: string, fields: Record<string, unknown>) => void;
}): Promise<{ server: Server; stop(): Promise<void> }> {
  const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    if (path !== '/healthz') {
      res.statusCode = 404;
      return res.end();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.statusCode = 405;
      res.setHeader('allow', 'GET, HEAD');
      return res.end();
    }
    opts
      .report()
      .then((r) => {
        res.statusCode = r.status === 'ok' ? 200 : 503;
        res.setHeader('content-type', 'application/json');
        res.setHeader('cache-control', 'no-store');
        res.end(req.method === 'HEAD' ? undefined : JSON.stringify(r));
      })
      .catch(() => {
        res.statusCode = 503;
        res.end();
      });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host, () => {
      opts.log?.('health endpoint listening', { host: opts.host, port: opts.port });
      resolve({ server, stop: () => new Promise<void>((done) => server.close(() => done())) });
    });
  });
}
