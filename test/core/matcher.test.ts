import { describe, expect, it } from 'vitest';
import { compileMatcher, extractCode } from '../../src/core/matcher.js';

describe('extractCode', () => {
  const re = compileMatcher('ORD\\d{6}');

  it('returns the first match', () => {
    expect(extractCode('ORD123456 nap tien ORD999999', re)).toBe('ORD123456');
  });
  it('returns null when nothing matches', () => {
    expect(extractCode('NGUYEN VAN A chuyen tien', re)).toBeNull();
  });
  it('is case-insensitive and upper-cases the result', () => {
    expect(extractCode('nap ord123456 cam on', re)).toBe('ORD123456');
  });
  it('uses capture group 1 when present', () => {
    const grouped = compileMatcher('ORD[ -]?(\\d{6})');
    expect(extractCode('ord 123456', grouped)).toBe('123456');
    expect(extractCode('ORD-123456', grouped)).toBe('123456');
  });
  it('rejects invalid patterns', () => {
    expect(() => compileMatcher('(')).toThrow();
  });
});
