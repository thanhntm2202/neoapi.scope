import type { NewsSource, RawEntry } from './types';

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  eacute: 'é',
  agrave: 'à',
  aacute: 'á',
  circ: '^',
  tilde: '~',
};

export function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named ?? whole;
  });
}

function unwrapCdata(value: string): string {
  const trimmed = value.trim();
  const match = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(trimmed);
  if (match) return match[1];
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

export function stripHtml(input: string): string {
  const noScript = input
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/p>/gi, ' ');
  const noTags = noScript.replace(/<[^>]*>/g, ' ');
  return decodeEntities(noTags).replace(/\s+/g, ' ').trim();
}

function escapeRe(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tagText(block: string, names: string[]): string {
  for (const name of names) {
    const re = new RegExp(`<${escapeRe(name)}(?:\\s[^>]*)?>([\\s\\S]*?)</${escapeRe(name)}>`, 'i');
    const match = re.exec(block);
    if (match && match[1].trim()) return unwrapCdata(match[1]).trim();
  }
  return '';
}

function atomLink(block: string): string {
  const tags = block.match(/<link\b[^>]*>/gi) ?? [];
  let fallback = '';
  for (const tag of tags) {
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!href) continue;
    const rel = /rel\s*=\s*["']([^"']+)["']/i.exec(tag);
    const relValue = rel ? rel[1].toLowerCase() : 'alternate';
    if (relValue === 'alternate') return decodeEntities(href[1]);
    if (!fallback) fallback = decodeEntities(href[1]);
  }
  return fallback;
}

function parseDate(value: string, fallback: number): number {
  if (!value) return fallback;
  const ts = Date.parse(value);
  if (Number.isFinite(ts)) return ts;
  const cleaned = value.replace(/\s+(GMT|UTC)\s*([+-]\d{2}:?\d{2})?$/i, '').trim();
  const retry = Date.parse(cleaned);
  return Number.isFinite(retry) ? retry : fallback;
}

function blocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'gi');
  const out: string[] = [];
  let match = re.exec(xml);
  while (match) {
    out.push(match[1]);
    match = re.exec(xml);
  }
  return out;
}

/**
 * Parser RSS 2.0 / Atom không phụ thuộc thư viện ngoài.
 * Chịu được CDATA, entity, namespace (dc:date, content:encoded), thiếu pubDate.
 */
export function parseFeed(xml: string, source: NewsSource, now: number = Date.now()): RawEntry[] {
  if (!xml || !xml.trim()) return [];
  const cleaned = xml.replace(/^\uFEFF/, '').replace(/<\?xml[\s\S]*?\?>/i, '');
  const itemBlocks = blocks(cleaned, 'item');
  const entries = itemBlocks.length ? itemBlocks : blocks(cleaned, 'entry');
  const out: RawEntry[] = [];

  for (const block of entries) {
    const title = stripHtml(tagText(block, ['title']));
    if (!title) continue;

    let link = tagText(block, ['link']);
    if (!link || !/^https?:\/\//i.test(link)) link = atomLink(block);
    link = decodeEntities(link).trim();
    if (!/^https?:\/\//i.test(link)) continue;

    const summaryRaw = tagText(block, ['description', 'content:encoded', 'summary', 'content']);
    const summary = stripHtml(summaryRaw).slice(0, 600);

    const dateText = tagText(block, ['pubDate', 'published', 'dc:date', 'date', 'updated']);
    const publishedAt = parseDate(dateText, now);
    const guid = tagText(block, ['guid', 'id']) || link;

    out.push({ title, link, summary, publishedAt, guid: `${source.id}:${guid}` });
  }
  return out;
}
