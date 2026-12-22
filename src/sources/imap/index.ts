import type { MailOutcome, MailSource, RawMail } from '../../plugins/types.js';
import { ImapAuthError, type ImapConnect, type ImapSession } from './types.js';

export interface ImapSourceOptions {
  connect: ImapConnect;
  state: { getState(key: string): Promise<string | null>; setState(key: string, value: string): Promise<void> };
  stateKey: string;
  /** Only mail from these addresses is ever downloaded. */
  senders: readonly string[];
  pollIntervalMs: number;
  backfillDays: number;
  maxMessageBytes: number;
  log?: (message: string, fields: Record<string, unknown>) => void;
  now?: () => Date;
  /** Reconnect delay bounds. */
  backoffMs?: { initial: number; max: number };
}

interface Position {
  uidValidity: string;
  lastUid: number;
}

/**
 * Reads bank mail over IMAP. New mail is noticed through IDLE; a periodic poll
 * covers silently dead connections. The position (last UID) is stored in the DB and
 * advanced only after the handler succeeded, so a crash re-reads at most one mail,
 * which the pipeline dedupes.
 */
export class ImapSource implements MailSource {
  readonly name = 'imap';

  private onMail?: (mail: RawMail) => Promise<MailOutcome | void>;
  private session: ImapSession | null = null;
  private stopped = false;
  private dirty = false;
  private wake: (() => void) | null = null;
  private loopDone: Promise<void> = Promise.resolve();
  private lastSyncAt: Date | null = null;
  private deferred = false;

  constructor(private readonly o: ImapSourceOptions) {}

  /** For health checks. `lastSyncAt` is the end of the last complete pass over the mailbox. */
  status(): { connected: boolean; lastSyncAt: Date | null; deferred: boolean } {
    return { connected: this.session !== null, lastSyncAt: this.lastSyncAt, deferred: this.deferred };
  }

  private log(message: string, fields: Record<string, unknown> = {}): void {
    this.o.log?.(message, fields);
  }

  async start(onMail: (mail: RawMail) => Promise<MailOutcome | void>): Promise<void> {
    this.onMail = onMail;
    this.stopped = false;
    let settle!: (err?: Error) => void;
    const first = new Promise<void>((resolve, reject) => {
      settle = (err) => (err ? reject(err) : resolve());
    });
    this.loopDone = this.loop(settle);
    await first;
  }

  /** Reserved for mailbox actions (flag/move). The mailbox is read-only today, so this does nothing. */
  async ack(_mail: RawMail, _outcome: MailOutcome): Promise<void> {}

  async stop(): Promise<void> {
    this.stopped = true;
    this.wake?.();
    await this.loopDone;
    await this.dropSession();
  }

  private async loop(settleFirst: (err?: Error) => void): Promise<void> {
    const { initial, max } = this.o.backoffMs ?? { initial: 1000, max: 60_000 };
    let delay = initial;
    let firstSettled = false;
    const settle = (err?: Error) => {
      if (!firstSettled) {
        firstSettled = true;
        settleFirst(err);
      }
    };

    while (!this.stopped) {
      try {
        await this.ensureSession();
        await this.drain();
        delay = initial;
        settle();
        await this.sleep(this.o.pollIntervalMs, true);
      } catch (err) {
        if (err instanceof ImapAuthError && !firstSettled) {
          this.stopped = true;
          settle(err);
          break;
        }
        settle();
        this.log('imap error, will reconnect', {
          error: err instanceof Error ? err.name : 'unknown',
          detail: err instanceof Error ? err.message.slice(0, 200) : '',
          retryInMs: delay,
        });
        await this.dropSession();
        await this.sleep(delay, false);
        delay = Math.min(delay * 2, max);
      }
    }
    settle();
  }

  /** Sleeps until the timeout, a wake-up (new mail, close, stop) or, when `honourDirty`, returns at once if mail arrived meanwhile. */
  private sleep(ms: number, honourDirty: boolean): Promise<void> {
    if (this.stopped || (honourDirty && this.dirty)) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wake = done;
    });
  }

  private async ensureSession(): Promise<void> {
    if (this.session) return;
    const session = await this.o.connect();
    session.onNew(() => {
      this.dirty = true;
      this.wake?.();
    });
    session.onClose(() => {
      if (this.session === session) this.session = null;
      this.dirty = true;
      this.wake?.();
    });
    this.session = session;
    this.log('imap connected', {});
  }

  private async dropSession(): Promise<void> {
    const s = this.session;
    this.session = null;
    await s?.close().catch(() => undefined);
  }

  private async loadPosition(): Promise<Position | null> {
    const raw = await this.o.state.getState(this.o.stateKey);
    if (!raw) return null;
    try {
      const p = JSON.parse(raw) as Partial<Position>;
      return typeof p.uidValidity === 'string' && Number.isInteger(p.lastUid) ? (p as Position) : null;
    } catch {
      return null;
    }
  }

  private savePosition(p: Position): Promise<void> {
    return this.o.state.setState(this.o.stateKey, JSON.stringify(p));
  }

  /** Where to start when there is no usable position: right after the newest mail, or after the backfill window. */
  private async baseline(s: ImapSession): Promise<number> {
    if (this.o.backfillDays > 0) {
      const now = (this.o.now ?? (() => new Date()))();
      const since = new Date(now.getTime() - this.o.backfillDays * 86_400_000);
      const uids = await s.searchUids({ senders: this.o.senders, since });
      if (uids.length > 0) return Math.min(...uids) - 1;
    }
    return s.maxUid();
  }

  private async drain(): Promise<void> {
    const s = this.session;
    if (!s || !this.onMail) return;
    this.dirty = false;
    this.deferred = false;

    const saved = await this.loadPosition();
    let pos: Position;
    if (saved && saved.uidValidity === s.uidValidity) {
      pos = saved;
    } else {
      pos = { uidValidity: s.uidValidity, lastUid: await this.baseline(s) };
      this.log(saved ? 'imap uidvalidity changed, position reset' : 'imap position initialised', { lastUid: pos.lastUid });
      await this.savePosition(pos);
    }

    const after = pos.lastUid;
    const uids = (await s.searchUids({ senders: this.o.senders, minUid: after + 1 }))
      .filter((u) => u > after)
      .sort((a, b) => a - b);

    for (const uid of uids) {
      const msg = await s.getMessage(uid, this.o.maxMessageBytes);
      if (msg === 'too-large') {
        this.log('mail skipped: too large', { uid });
      } else if (msg) {
        const outcome = await this.onMail({ raw: msg.raw, messageId: msg.messageId, receivedAt: msg.internalDate, ref: `${s.uidValidity}:${uid}` });
        if (outcome === 'retry') {
          // No verdict yet (transient DNS failure): hold the position here, keep order, and
          // offer this mail again on the next poll instead of skipping it for good.
          this.log('mail deferred, will retry', { uid });
          this.deferred = true;
          // The mailbox itself was reachable, so this still counts as a sync.
          this.lastSyncAt = (this.o.now ?? (() => new Date()))();
          return;
        }
      }
      pos = { ...pos, lastUid: uid };
      await this.savePosition(pos);
    }
    this.lastSyncAt = (this.o.now ?? (() => new Date()))();
  }
}
