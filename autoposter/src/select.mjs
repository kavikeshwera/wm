// Groups reports of the same event and ranks events by how many independent publishers carry them.
import { findCountry } from './places.mjs';
import { topicOf } from './topics.mjs';
import { trendFor } from './trends.mjs';
import { classifyByKeyword } from './worldmonitor.mjs';

const STOP = new Set(('the and for with from that this into over after before amid says said say will would could has have had are was were '
  + 'its his her their our your you who what when where why how not but new now out off than then more most about against between during '
  + 'under near down all also been being can may might first last year years day days week month live latest news update updates report reports '
  + 'people world video watch two three four five one').split(' '));

export function tokens(text) {
  const words = text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/['’]s\b/g, '')
    .match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter((w) => w.length > 2 && !STOP.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w)));
}

export function sameStory(a, b) {
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared >= 3 && shared / Math.min(a.size, b.size) >= 0.5;
}

// Formats that make poor or misleading standalone posts.
const NOT_NEWS = /\b(opinion|editorial|analysis|explainer|explained|podcast|quiz|crossword|horoscope|recipe|review|obituary|newsletter|sponsored|in pictures|in photos|photos of|as it happened|live updates?|briefing|letters?|what we know|what to know|things to know|key takeaways|how to|week in|predictions?)\b|^(live|video|watch|listen|gallery|podcast)\b|\?$/i;
const NOT_NEWS_URL = /\/(opinion|commentisfree|live|av|videos?|podcasts?|audio|lifeandstyle|recipes|gallery|picture|quiz|newsletters?)\//i;

export const canonicalUrl = (url) => {
  const u = new URL(url);
  return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/$/, '')}`;
};

const WEIGHT = { critical: 6, high: 4, medium: 2, low: 1, info: 0 };

export function rankStories(items, page, { now = Date.now(), history = [], trends = [] } = {}) {
  const maxAge = page.max_age_hours * 3_600_000;
  const fresh = items
    .filter((i) => i.time <= now + 600_000 && now - i.time <= maxAge)
    .map((i) => ({ ...i, tokens: tokens(i.title) }));

  const recent = history.filter((h) => now - Date.parse(h.time) < page.same_story_hours * 3_600_000);
  const usedUrls = new Set(history.map((h) => canonicalUrl(h.url)));
  const usedTitles = recent.flatMap((h) => [h.title, ...(h.related ?? [])]).map(tokens);
  const lastGroup = history.at(-1)?.group;
  const leads = new Set(page.lead_sources);
  const limited = new Set(page.limit_topics);
  const preferred = new Set(page.prefer_topics);
  const limitedToday = history.filter((h) => limited.has(h.topic) && now - Date.parse(h.time) < 86_400_000).length;
  const limitReached = limitedToday >= (page.max_limited_per_day ?? Infinity);

  // Each recent post on a topic makes the next one on it less likely, so the Page does not turn into one long storm.
  // A trending page posts hourly, so there only the last hours count.
  const topicCount = {};
  const topicWindow = page.trending ? 5 * 3_600_000 : 86_400_000;
  for (const h of history) if (h.topic && now - Date.parse(h.time) < topicWindow) topicCount[h.topic] = (topicCount[h.topic] ?? 0) + 1;

  // A second angle on a person or event already posted today should wait for something new.
  const todayTitles = history.filter((h) => now - Date.parse(h.time) < 86_400_000).map((h) => tokens(`${h.title} ${h.headline ?? ''}`));
  const followUp = (t) => todayTitles.some((p) => [...t].filter((w) => p.has(w)).length >= 2);

  // Google orders its top stories by how big they are right now.
  const top = fresh.filter((i) => i.feed === 'Google Top Stories').sort((a, b) => a.rank - b.rank);

  const stories = [];
  for (const lead of fresh) {
    if (!leads.has(lead.feed) || lead.viaGoogle) continue;
    if (lead.description.length < 60 || NOT_NEWS.test(lead.title) || NOT_NEWS_URL.test(lead.url)) continue;
    if (usedUrls.has(canonicalUrl(lead.url)) || usedTitles.some((t) => sameStory(t, lead.tokens))) continue;

    const topic = topicOf(lead.title);
    const trend = trendFor(lead.tokens, trends);
    const topRank = page.trending ? top.find((t) => sameStory(t.tokens, lead.tokens))?.rank ?? null : null;
    const big = trend || topRank !== null;
    let abroad = false;
    const wanted = preferred.has(topic) || topic === 'entertainment' || topic === 'sports' || big;
    if (limited.has(topic) && limitReached) continue;
    if (page.country) {
      const place = findCountry(lead.title);
      abroad = Boolean(place && place.properties.name !== page.country);
      // News from abroad only when Americans are following it.
      if (abroad && !(page.trending && big)) continue;
      // Business and tech feeds are international, so without a place they must at least be a topic we want.
      if (!place && lead.group !== 'us' && !wanted) continue;
    }

    const byPublisher = new Map([[lead.publisher, lead]]);
    for (const other of fresh) {
      if (sameStory(lead.tokens, other.tokens)) {
        const kept = byPublisher.get(other.publisher);
        if (!kept || (kept !== lead && other.description.length > kept.description.length)) byPublisher.set(other.publisher, other);
      }
    }
    // Sensitive topics need a second, independent outlet; others may run on one trusted one.
    const needed = page.confirm_topics?.includes(topic) ? 2 : preferred.has(topic) ? page.min_publishers_preferred ?? page.min_publishers : page.min_publishers;
    if (byPublisher.size < needed) continue;

    const threat = classifyByKeyword(lead.title);
    const ageHours = (now - lead.time) / 3_600_000;
    stories.push({
      lead,
      topic,
      trend,
      topRank,
      abroad,
      others: [...byPublisher.values()].slice(1, 6),
      publishers: byPublisher.size,
      score: byPublisher.size * 5 + WEIGHT[threat.level] - ageHours * 0.6 
        + (preferred.has(topic) ? 8 : 0) - (limited.has(topic) ? 12 : 0)
        + (trend ? (page.trending ? 30 : 10) : 0) + (topRank === null ? 0 : Math.max(5, 30 - topRank)) - (followUp(lead.tokens) ? 12 : 0)
        - (topicCount[topic] ?? 0) * 4
        - ((topic ? topic === history.at(-1)?.topic : lead.group === lastGroup) ? 3 : 0),
    });
  }
  // Keep only the best report of each event, so a skipped story is followed by a different one.
  const distinct = [];
  for (const s of stories.sort((a, b) => b.score - a.score)) {
    if (!distinct.some((d) => [d.lead, ...d.others].some((r) => sameStory(r.tokens, s.lead.tokens)))) distinct.push(s);
  }
  return distinct;
}
