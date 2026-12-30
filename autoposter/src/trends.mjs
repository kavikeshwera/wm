// What Americans are searching for right now, from Google Trends' public feed. Optional: without it, ranking works as before.
import { XMLParser } from 'fast-xml-parser';
import { cleanText } from './feeds.mjs';
import { sameStory, tokens } from './select.mjs';

const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

export function parseTrends(xml) {
  const doc = new XMLParser({ parseTagValue: false, processEntities: false }).parse(xml);
  return list(doc?.rss?.channel?.item).map((it) => ({
    term: cleanText(it.title),
    words: tokens(cleanText(it.title)),
    reports: list(it['ht:news_item']).map((n) => tokens(cleanText(n['ht:news_item_title']))),
  })).filter((t) => t.term);
}

export async function loadTrends(url, log = console.log) {
  if (!url) return [];
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WorldMonitor-Autoposter/1.0)' }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const trends = parseTrends(await res.text());
    log(`Trending searches: ${trends.slice(0, 10).map((t) => t.term).join(', ')}`);
    return trends;
  } catch (err) {
    log(`Trends not available (${err.message})`);
    return [];
  }
}

// One search word is too vague ("texas"), so it only counts through the news reports Google lists for it.
export function trendFor(titleTokens, trends) {
  return trends.find((t) => (t.words.size >= 2 && [...t.words].every((w) => titleTokens.has(w)))
    || t.reports.some((r) => sameStory(r, titleTokens)))?.term ?? null;
}
