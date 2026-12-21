import { ImapFlow, type SearchObject } from 'imapflow';
import type { Config } from '../../core/config.js';
import { ImapAuthError, type ImapConnect, type ImapSession } from './types.js';

type Log = (message: string, fields: Record<string, unknown>) => void;

/**
 * Real connector. The mailbox is opened read-only: nothing is ever flagged,
 * moved or deleted, and the library's own logging is off (it can echo mail data).
 */
export function createImapConnect(cfg: Config['imap'], log: Log): ImapConnect {
  return async (): Promise<ImapSession> => {
    const client = new ImapFlow({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: { user: cfg.user, pass: cfg.password },
      logger: false,
    });
    client.on('error', (err: { code?: string }) => log('imap client error', { code: err.code ?? 'unknown' }));

    try {
      await client.connect();
    } catch (err) {
      if ((err as { authenticationFailed?: boolean }).authenticationFailed) throw new ImapAuthError();
      throw err;
    }
    const box = await client.mailboxOpen(cfg.mailbox, { readOnly: true });

    return {
      uidValidity: String(box.uidValidity),

      async maxUid() {
        const last = await client.fetchOne('*', { uid: true }, { uid: true });
        return last ? last.uid : 0;
      },

      async searchUids({ senders, minUid, since }) {
        const from = senders.map((s) => ({ from: s }));
        const query: SearchObject = {
          ...(from.length > 1 ? { or: from } : (from[0] ?? {})),
          ...(minUid ? { uid: `${minUid}:*` } : {}),
          ...(since ? { since } : {}),
        };
        const found = await client.search(query, { uid: true });
        return found ? [...found].sort((a, b) => a - b) : [];
      },

      async getMessage(uid, maxBytes) {
        const meta = await client.fetchOne(String(uid), { uid: true, size: true, internalDate: true, envelope: true }, { uid: true });
        if (!meta) return null;
        if ((meta.size ?? 0) > maxBytes) return 'too-large';
        const full = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (!full || !full.source) return null;
        return {
          raw: full.source,
          internalDate: meta.internalDate ? new Date(meta.internalDate) : new Date(),
          messageId: meta.envelope?.messageId ?? '',
        };
      },

      onNew: (cb) => void client.on('exists', cb),
      onClose: (cb) => void client.on('close', cb),
      async close() {
        await client.logout().catch(() => client.close());
      },
    };
  };
}
