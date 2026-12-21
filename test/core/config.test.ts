import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { expandEnv, inlineConfigText, loadConfig, loadServiceConfig, parseConfig, parseConfigYaml } from '../../src/core/config.js';

const hook = { name: 'flowxis', url: 'https://example.com/hook', secret: '0123456789abcdef' };
const valid = {
  imap: { host: 'imap.gmail.com', user: 'a@b.c', password: 'app-password' },
  banks: ['sacombank'],
  webhooks: [hook],
};

describe('parseConfig', () => {
  it('applies defaults', () => {
    const c = parseConfig(valid);
    expect(c.imap.port).toBe(993);
    expect(c.emitDirections).toEqual(['in']);
    expect(c.webhooks[0]).toMatchObject({ deliverUnmatched: false, includeRaw: false, maxAttempts: 8 });
  });
  it('rejects a short webhook secret', () => {
    expect(() => parseConfig({ ...valid, webhooks: [{ ...hook, secret: 'short' }] })).toThrow();
  });
  it('rejects an invalid per-webhook regex', () => {
    expect(() => parseConfig({ ...valid, webhooks: [{ ...hook, pattern: '(' }] })).toThrow();
  });
  it('rejects duplicate webhook names', () => {
    expect(() => parseConfig({ ...valid, webhooks: [hook, { ...hook, name: 'FlowXis' }] })).toThrow(/duplicate/);
  });
  it('requires at least one bank and one webhook', () => {
    expect(() => parseConfig({ ...valid, banks: [] })).toThrow();
    expect(() => parseConfig({ ...valid, webhooks: [] })).toThrow();
  });
});

describe('expandEnv / loadConfig', () => {
  it('expands nested variables and fails on missing ones', () => {
    expect(expandEnv({ a: ['x-${V}'] }, { V: '1' })).toEqual({ a: ['x-1'] });
    expect(() => expandEnv('${NOPE}', {})).toThrow(/NOPE/);
  });
  it('loads the example config', () => {
    const c = loadConfig('config.example.yml', { IMAP_PASSWORD: 'pw', FLOWXIS_WEBHOOK_SECRET: '0123456789abcdef' });
    expect(c.webhooks[0]?.pattern).toBe('FLX-?(\\d{6})');
  });
  it('loads a file from disk', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bmw-'));
    const file = join(dir, 'c.yml');
    writeFileSync(file, 'imap: {host: h, user: u, password: "${P}"}\nbanks: [sacombank]\nwebhooks:\n  - {name: a, url: "https://x.io/h", secret: "0123456789abcdef"}\n');
    expect(loadConfig(file, { P: 'pw' }).imap.password).toBe('pw');
  });
});

describe('inline config from the environment', () => {
  const yaml = 'imap: {host: h, user: u, password: "${P}"}\nbanks: [acb]\nwebhooks:\n  - {name: a, url: "https://x.io/h", secret: "0123456789abcdef"}\n';

  it('parses YAML text and expands variables', () => {
    expect(parseConfigYaml(yaml, { P: 'pw' }).imap.password).toBe('pw');
    expect(() => parseConfigYaml(yaml, {})).toThrow(/P is not set/);
  });
  it('prefers the inline YAML over the file', () => {
    expect(loadServiceConfig('/does/not/exist.yml', { BMW_CONFIG_YAML: yaml, P: 'pw' }).banks).toEqual(['acb']);
  });
  it('falls back to the file when the variable is empty or unset', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'bmw-')), 'c.yml');
    writeFileSync(f, yaml.replace('acb', 'sacombank'));
    expect(loadServiceConfig(f, { BMW_CONFIG_YAML: '  ', P: 'pw' }).banks).toEqual(['sacombank']);
    expect(loadServiceConfig(f, { P: 'pw' }).banks).toEqual(['sacombank']);
  });

  it('accepts base64, which survives panels that mangle $ and newlines', () => {
    const tricky = yaml.replace('"https://x.io/h"', '"https://x.io/h"').replace('banks: [acb]', "banks: [acb]\n# pattern uses $ and ${NOT_EXPANDED_HERE}? no: comment only");
    const b64 = Buffer.from(tricky).toString('base64');
    expect(loadServiceConfig('/does/not/exist.yml', { BMW_CONFIG_B64: b64, P: 'pw' }).imap.password).toBe('pw');
    expect(inlineConfigText({ BMW_CONFIG_B64: `  ${b64}\n`, BMW_CONFIG_YAML: 'ignored' })).toBe(tricky);
  });
  it('prefers base64 over plain YAML, and treats unset or blank as no inline config', () => {
    expect(inlineConfigText({ BMW_CONFIG_B64: Buffer.from('a: 1').toString('base64'), BMW_CONFIG_YAML: 'b: 2' })).toBe('a: 1');
    expect(inlineConfigText({})).toBeNull();
    expect(inlineConfigText({ BMW_CONFIG_B64: ' ', BMW_CONFIG_YAML: ' ' })).toBeNull();
  });
  it('fails loudly on a base64 value that decodes to nothing', () => {
    expect(() => inlineConfigText({ BMW_CONFIG_B64: '!!!!' })).toThrow(/empty after decoding/);
  });
});
