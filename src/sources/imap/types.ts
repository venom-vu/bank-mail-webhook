/** Thin seam over the IMAP library so the sync logic can be tested without a server. */

export interface FetchedMessage {
  raw: Buffer;
  internalDate: Date;
  messageId: string;
}

export interface ImapSession {
  /** UIDVALIDITY of the opened mailbox; UIDs are only comparable within one value. */
  readonly uidValidity: string;
  /** Highest UID in the mailbox, 0 when empty. */
  maxUid(): Promise<number>;
  /** UIDs of mails from any of `senders`, ascending, at or above `minUid` / since `since`. */
  searchUids(q: { senders: readonly string[]; minUid?: number; since?: Date }): Promise<number[]>;
  /** null when the mail vanished (expunged); 'too-large' when over `maxBytes`. */
  getMessage(uid: number, maxBytes: number): Promise<FetchedMessage | 'too-large' | null>;
  /** Called when the server reports new mail (IDLE). */
  onNew(cb: () => void): void;
  /** Called when the connection drops. */
  onClose(cb: () => void): void;
  close(): Promise<void>;
}

export type ImapConnect = () => Promise<ImapSession>;

/** Wrong credentials: retrying will not help, so startup fails instead. */
export class ImapAuthError extends Error {
  constructor() {
    super('IMAP authentication failed');
    this.name = 'ImapAuthError';
  }
}
