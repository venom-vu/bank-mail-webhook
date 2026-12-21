import { simpleParser } from 'mailparser';
import type { ParsedMail } from '../plugins/types.js';

/** MIME-decodes a raw RFC822 message. Nothing is fetched from the network. */
export async function parseMail(raw: Buffer, fallbackDate: Date): Promise<ParsedMail> {
  const m = await simpleParser(raw, { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true });
  return {
    messageId: m.messageId ?? '',
    from: m.from?.value[0]?.address?.toLowerCase() ?? '',
    subject: m.subject ?? '',
    date: m.date ?? fallbackDate,
    text: m.text ?? '',
    html: typeof m.html === 'string' ? m.html : null,
  };
}
