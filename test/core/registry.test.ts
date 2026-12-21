import { describe, expect, it } from 'vitest';
import { Registry } from '../../src/core/registry.js';

describe('Registry', () => {
  it('registers and retrieves by name', () => {
    const r = new Registry<{ name: string }>('parser');
    r.register({ name: 'a' });
    expect(r.get('a').name).toBe('a');
  });
  it('rejects duplicates and unknown names', () => {
    const r = new Registry<{ name: string }>('parser');
    r.register({ name: 'a' });
    expect(() => r.register({ name: 'a' })).toThrow(/already registered/);
    expect(() => r.get('b')).toThrow(/Unknown parser/);
  });
});
