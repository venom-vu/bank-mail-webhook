const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Visible text of each innermost <td>, whitespace-collapsed, in document order. */
export function leafCells(html: string): string[] {
  const out: string[] = [];
  const re = /<td\b[^>]*>((?:(?!<td\b)[\s\S])*?)<\/td>/gi;
  for (const m of html.matchAll(re)) {
    const text = decodeEntities((m[1] ?? '').replace(/<[^>]*>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();
    out.push(text);
  }
  return out;
}
