// Minimal local webhook receiver for trying bank-mail-webhook without any third-party service.
//   TEST_SECRET=<the webhook secret from config.yml> node examples/dev-receiver.mjs
// Prints every event and whether its HMAC signature is valid. Not for production use.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

const SECRET = process.env.TEST_SECRET;
const PORT = Number(process.env.PORT ?? 8787);
if (!SECRET) throw new Error('Set TEST_SECRET to the webhook secret from config.yml');

/** Returns null when valid, otherwise why not. */
function check(header, raw) {
  if (!header) return 'no X-BMW-Signature header (not sent by bank-mail-webhook)';
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header);
  if (!m) return 'malformed signature header';
  if (Math.abs(Date.now() / 1000 - Number(m[1])) > 300) return 'timestamp too old or too far ahead (check the clock)';
  const expected = createHmac('sha256', SECRET).update(`${m[1]}.`).update(raw).digest();
  return timingSafeEqual(expected, Buffer.from(m[2], 'hex')) ? null : 'wrong secret: TEST_SECRET differs from the secret in config.yml/.env';
}

createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    if (req.method !== 'POST') {
      console.log(`ignored ${req.method} ${req.url} (only POST is expected)`);
      res.statusCode = 405;
      return res.end();
    }
    const raw = Buffer.concat(chunks);
    const problem = check(req.headers['x-bmw-signature'], raw);
    if (problem) console.log(`REJECTED POST ${req.url}: ${problem}${raw.length ? ' | body: ' + raw : ''}`);
    else console.log(`VALID signature, POST ${req.url}: ${raw}`);
    res.statusCode = problem ? 401 : 200;
    res.end();
  });
}).listen(PORT, '127.0.0.1', () => console.log(`listening on http://127.0.0.1:${PORT}`));
