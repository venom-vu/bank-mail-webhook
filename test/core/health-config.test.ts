import { expect, it } from 'vitest';
import { loadServiceConfig, parseConfig } from '../../src/core/config.js';

const base = {
  imap: { host: 'h', user: 'u', password: 'p' },
  banks: ['acb'],
  webhooks: [{ name: 'w', url: 'https://example.com/h', secret: '0123456789abcdef' }],
};
it('base config is valid (so the negative cases below fail for the right reason)', () => {
  expect(parseConfig(base).alerts).toBeUndefined();
});
it('config.example.yml loads and enables health', () => {
  const c = loadServiceConfig('config.example.yml', { IMAP_PASSWORD: 'pw', FLOWXIS_WEBHOOK_SECRET: '0123456789abcdef' });
  expect(c.health).toEqual({ port: 8080, host: '127.0.0.1' });
  expect(c.alerts).toBeUndefined();
});
it('rejects a short alert secret', () => {
  expect(() => parseConfig({ ...base, alerts: { url: 'https://a.example', secret: 'short' } })).toThrow(/at least 16/);
});
it('rejects a bad health port', () => {
  expect(() => parseConfig({ ...base, health: { port: 70000 } })).toThrow();
});
it('accepts alerts with defaults', () => {
  expect(parseConfig({ ...base, alerts: { url: 'https://a.example', secret: '0123456789abcdef' } }).alerts?.timeoutSeconds).toBe(10);
});
