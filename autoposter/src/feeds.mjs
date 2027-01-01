// Reads the RSS catalogue World Monitor already maintains and returns normalised items.
import { XMLParser } from 'fast-xml-parser';
import { VARIANT_FEEDS } from './worldmonitor.mjs';

const UA = 'Mozilla/5.0 (compatible; WorldMonitor-Autoposter/1.0; +https://github.com/kavikeshwera/wm)';
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  parseTagValue: false,
  // Feeds are untrusted input: decode entities ourselves instead of expanding DTD entities.
  processEntities: false,
});

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘',
  rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', eacute: 'é', pound: '£', euro: '€',
};
const decodeOnce = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? m;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 31 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
});

export function cleanText(value) {
  const raw = typeof value === 'object' && value ? value['#text'] ?? '' : value ?? '';
  return decodeOnce(decodeOnce(String(raw)).replace(/<[^>]*>/g, ' '))
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

const TWO_PART_TLD = /\.(co|com|org|net|gov|ac)\.[a-z]{2}$/;
export function publisherOf(url) {
  const host = new URL(url).hostname.replace(/^www\./, '');
  const parts = host.split('.');
  return parts.slice(TWO_PART_TLD.test(host) ? -3 : -2).join('.');
}

export function parseFeed(xml, feed, group) {
  const doc = parser.parse(xml);
  const channel = doc?.rss?.channel ?? doc?.['rdf:RDF'] ?? doc?.feed;
  if (!channel) throw new Error('not an RSS or Atom feed');
  const items = [];
  for (const it of list(channel.item ?? channel.entry)) {
    const atomLink = list(it.link).find((l) => l?.['@href'] && (l['@rel'] ?? 'alternate') === 'alternate');
    const link = atomLink?.['@href'] ?? cleanText(list(it.link)[0]);
    const url = decodeOnce(link || '');
    const time = Date.parse(cleanText(it.pubDate ?? it['dc:date'] ?? it.published ?? it.updated));
    let title = cleanText(it.title);
    if (!/^https?:\/\//.test(url) || !title || Number.isNaN(time)) continue;

    let outlet = feed.name;
    let publisher = publisherOf(url);
    const viaGoogle = publisher === 'google.com';
    if (viaGoogle) {
      // Google News only gives a headline and the outlet, so it corroborates but never leads.
      const src = it.source;
      outlet = cleanText(src) || feed.name;
      try { publisher = publisherOf(src?.['@url']); } catch { publisher = outlet.toLowerCase(); }
      if (title.endsWith(` - ${outlet}`)) title = title.slice(0, -outlet.length - 3);
    }
    items.push({
      title, url, time, outlet, publisher, group, viaGoogle,
      feed: feed.name,
      rank: items.length,
      description: viaGoogle ? '' : cleanText(it.description ?? it.summary).slice(0, 900),
    });
  }
  return items;
}

// Google News answers 429 to bursts, so its feeds are read one at a time.
let googleQueue = Promise.resolve();
function googleTurn() {
  const turn = googleQueue;
  googleQueue = turn.then(() => new Promise((done) => { setTimeout(done, 1200); }));
  return turn;
}

async function fetchOne(feed, group) {
  if (feed.url.startsWith('https://news.google.com/')) await googleTurn();
  const res = await fetch(feed.url, {
    headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseFeed(await res.text(), feed, group);
}

export async function loadItems(groups, extra = [], log = console.log) {
  const queue = [];
  const seen = new Set();
  const sets = [...groups.map((g) => [g, VARIANT_FEEDS.full[g] ?? []]), ['extra', extra]];
  for (const [group, feeds] of sets) {
    for (const feed of feeds) {
      if ((feed.lang && feed.lang !== 'en') || seen.has(feed.url)) continue;
      seen.add(feed.url);
      queue.push([feed, group]);
    }
  }
  const total = queue.length;
  const items = [];
  const failed = [];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      try {
        items.push(...await fetchOne(...job));
      } catch (err) {
        failed.push(`${job[0].name} (${err.message})`);
      }
    }
  }));
  log(`Feeds: ${total - failed.length}/${total} read, ${items.length} items.`);
  if (failed.length) log(`Skipped feeds: ${failed.join('; ')}`);
  return items;
}
