const MAX_INPUT = 1000;

/** Compiles a user-supplied order-code pattern (case-insensitive); throws on invalid input. */
export function compileMatcher(pattern: string): RegExp {
  return new RegExp(pattern, 'i');
}

/**
 * Returns the matched code, upper-cased, or null. Uses capture group 1 when the
 * pattern has one that participated, otherwise the whole match. Never throws.
 */
export function extractCode(content: string, matcher: RegExp): string | null {
  const m = matcher.exec(content.slice(0, MAX_INPUT));
  if (!m) return null;
  return (m[1] ?? m[0]).toUpperCase();
}
