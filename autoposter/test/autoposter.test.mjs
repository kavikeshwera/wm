import { sentencesOf, timeWords } from '../src/reel.mjs';
import { minutesSinceLast, reelIsNext, usedStories } from '../src/slots.mjs';
import { isDated, oldDisaster, rightTime, wrongYear } from '../src/photos.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanText, parseFeed } from '../src/feeds.mjs';
import { parseTrends, trendFor } from '../src/trends.mjs';
import { isDue } from '../src/reel-state.mjs';
import { tokens as words } from '../src/select.mjs';
import { rankStories, sameStory, tokens } from '../src/select.mjs';
import { buildCaption, findProblem, writePost } from '../src/write.mjs';
import { creditOf, licenceOk, usable } from '../src/photos.mjs';
import { renderCard } from '../src/card.mjs';
import { findCountry, findState } from '../src/places.mjs';

const NOW = Date.parse('2026-12-26T12:00:00Z');
const PAGE = {
  language: 'English', lead_sources: ['BBC World'], min_publishers: 2, max_age_hours: 14, same_story_hours: 36, ai_label: 'AI summary.',
};
const item = (o) => ({
  title: 'Japan earthquake damages homes in Ishikawa', url: 'https://www.bbc.co.uk/news/articles/a1?at_medium=RSS', time: NOW - 3_600_000,
  outlet: 'BBC World', feed: 'BBC World', publisher: 'bbc.co.uk', group: 'politics', viaGoogle: false,
  description: 'A magnitude 6.1 earthquake struck Ishikawa on Saturday, damaging at least 40 homes, officials said.', ...o,
});
const second = item({ title: 'Earthquake in Japan damages dozens of homes in Ishikawa', url: 'https://apnews.com/x', outlet: 'AP News', feed: 'AP News', publisher: 'apnews.com' });

test('feeds: decodes text and keeps the outlet behind a Google News link', () => {
  assert.equal(cleanText('&lt;p&gt;Tom &amp;amp; Jerry&#8217;s&lt;/p&gt;'), 'Tom & Jerry’s');
  const xml = `<rss><channel><item><title>Big thing happens - Reuters</title><link>https://news.google.com/rss/articles/abc</link>
    <pubDate>Sat, 26 Dec 2026 11:00:00 GMT</pubDate><source url="https://www.reuters.com">Reuters</source></item></channel></rss>`;
  const [i] = parseFeed(xml, { name: 'Reuters World' }, 'politics');
  assert.deepEqual([i.title, i.outlet, i.publisher, i.viaGoogle], ['Big thing happens', 'Reuters', 'reuters.com', true]);
});

test('select: needs a second publisher and never repeats a story', () => {
  assert.ok(sameStory(tokens(item({}).title), tokens(second.title)));
  assert.equal(rankStories([item({})], PAGE, { now: NOW }).length, 0);
  assert.equal(rankStories([item({}), item({ feed: 'BBC Asia' })], PAGE, { now: NOW }).length, 0);
  assert.equal(rankStories([item({}), second], PAGE, { now: NOW }).length, 1);
  const both = { ...PAGE, lead_sources: ['BBC World', 'AP News'] };
  assert.equal(rankStories([item({}), second], both, { now: NOW }).length, 1);
  const history = [{ time: new Date(NOW - 7_200_000).toISOString(), url: 'https://example.com/z', title: second.title }];
  assert.equal(rankStories([item({}), second], PAGE, { now: NOW, history }).length, 0);
});

test('select: ignores old items and opinion', () => {
  const old = NOW - 20 * 3_600_000;
  assert.equal(rankStories([item({ time: old }), { ...second, time: old }], PAGE, { now: NOW }).length, 0);
  assert.equal(rankStories([item({ title: 'Opinion: Japan earthquake damages homes in Ishikawa' }), second], PAGE, { now: NOW }).length, 0);
});

const story = { lead: item({}), others: [second] };
const good = {
  usable: true, headline: 'Earthquake damages 40 homes in Japan', hashtags: ['Japan', '#Earthquake'],
  summary: 'At least 40 homes in Ishikawa were damaged after a magnitude 6.1 quake hit the area. Officials in Japan gave the figures on Saturday.',
};

test('write: rejects invented numbers, copied text and links', () => {
  assert.equal(findProblem(good, story), null);
  assert.match(findProblem({ ...good, summary: good.summary.replace('40', '400') }, story), /400 is not in/);
  assert.match(findProblem({ ...good, summary: `${story.lead.description} More people were checking on neighbours.` }, story), /copies/);
  assert.match(findProblem({ ...good, summary: `${good.summary} https://evil.example` }, story), /link/);
});

test('write: retries once, skips after two bad drafts, falls back when Gemini is down', async () => {
  const opts = { key: 'k', models: ['m'], log: () => {}, wait: 0 };
  let calls = 0;
  const bad = { ...good, headline: 'Earthquake kills 999 in Japan' };
  assert.equal((await writePost(story, PAGE, { ...opts, ask: async () => (calls++ ? good : bad) })).ai, true);
  assert.equal(await writePost(story, PAGE, { ...opts, ask: async () => bad }), null);
  const plain = await writePost(story, PAGE, { ...opts, ask: async () => { throw new Error('HTTP 429'); } });
  assert.equal(plain.ai, false);
  assert.equal(plain.headline, story.lead.title);
});

test('caption: credits the source with a clean link', () => {
  const text = buildCaption({ ...good, hashtags: ['Japan'], ai: true }, story, PAGE);
  assert.match(text, /Source: BBC World\nhttps:\/\/www\.bbc\.co\.uk\/news\/articles\/a1\n/);
  assert.match(text, /Also reported by AP News/);
  assert.match(text, /AI summary\./);
});

test('card: finds the country and renders a JPEG', async () => {
  assert.equal(findCountry('South Sudan peace talks resume').properties.name, 'S. Sudan');
  assert.equal(findCountry('Dozens of Chadian soldiers killed').properties.name, 'Chad');
  assert.equal(findCountry('Georgia votes in state runoff'), null);
  const jpg = await renderCard({ headline: good.headline, story, brand: 'Test' });
  assert.equal(jpg.subarray(0, 2).toString('hex'), 'ffd8');
});

test('US page: keeps US stories, limits politics and crime, finds states', () => {
  const us = { ...PAGE, country: 'United States of America', limit_topics: ['politics', 'crime'], prefer_topics: ['weather'], max_limited_per_day: 1 };
  const pair = (title) => [item({ title, group: 'us' }), { ...second, title }];
  assert.equal(rankStories(pair('Japan earthquake damages homes in Ishikawa'), us, { now: NOW }).length, 0);
  const all = [...pair('Senate Republicans pass annual spending package'), ...pair('Winter storm closes highways across Ohio')];
  assert.deepEqual(rankStories(all, us, { now: NOW }).map((s) => s.topic), ['weather', 'politics']);
  const history = [{ time: new Date(NOW - 3_600_000).toISOString(), url: 'https://e.com/q', title: 'Something else entirely', topic: 'crime' }];
  assert.deepEqual(rankStories(all, us, { now: NOW, history }).map((s) => s.topic), ['weather']);
  assert.equal(findState('Snow hits West Virginia').properties.name, 'West Virginia');
  assert.equal(findState('Washington weighs new rules'), null);
});

test('photos: only reusable licences, with a credit', () => {
  for (const ok of ['CC0', 'Public domain', 'CC BY 4.0', 'CC BY 2.0']) assert.ok(licenceOk(ok), ok);
  for (const no of ['CC BY-SA 4.0', 'CC BY-NC 2.0', 'CC BY-ND 2.0', 'GFDL', 'Fair use', '']) assert.ok(!licenceOk(no), no);
  const p = { image: 'x', jpeg: true, page: 'p', width: 2000, height: 1300, licence: 'CC BY 4.0', author: 'Jane Doe', via: 'Flickr' };
  assert.ok(usable(p, new Set()));
  assert.ok(!usable(p, new Set(['p'])));
  assert.ok(!usable({ ...p, author: '' }, new Set()));
  assert.equal(creditOf(p), 'Jane Doe / CC BY 4.0 / Flickr');
  assert.equal(creditOf({ ...p, licence: 'Pixabay licence', via: 'Pixabay' }), 'Jane Doe / Pixabay');
});

test('reel: due once a day in the evening, Eastern time', () => {
  const o = { timezone: 'America/New_York', hours: [17, 23] };
  const evening = Date.parse('2026-12-27T00:30:00Z'); // 7:30 PM on Dec 26
  assert.equal(isDue([], { ...o, now: evening }), true);
  assert.equal(isDue([], { ...o, now: Date.parse('2026-12-26T14:00:00Z') }), false);
  assert.equal(isDue([{ time: '2026-12-26T14:40:00Z' }], { ...o, now: evening }), false);
  assert.equal(isDue([{ time: '2026-12-26T02:00:00Z' }], { ...o, now: evening }), true);
});

test('trends: matches full search terms and listed reports, not single vague words', () => {
  const trends = parseTrends(`<rss><channel><item><title>rose parade</title></item><item><title>texas</title>
    <ht:news_item><ht:news_item_title>Texas grid operator warns of blackouts tonight</ht:news_item_title></ht:news_item></item></channel></rss>`);
  assert.equal(trendFor(words('Storm could postpone Rose Parade in Pasadena'), trends), 'rose parade');
  assert.equal(trendFor(words('Texas teacher wins lottery'), trends), null);
  assert.equal(trendFor(words('Grid operator in Texas warns blackouts possible'), trends), 'texas');
});

test('photos: an old year never illustrates this year', () => {
  assert.equal(wrongYear('Times Square New Year 2022', 'Cities celebrate the arrival of 2027', 2027), true);
  assert.equal(wrongYear('NYE2022 fireworks', 'Storm hits Texas', 2027), true);
  assert.equal(wrongYear('Happy 2027', 'Cities celebrate', 2027), false);
  assert.equal(wrongYear('IMG_1202245 bridge', 'Bridge reopens', 2027), false);
  assert.equal(wrongYear('1969 moon landing', 'NASA marks the 1969 landing', 2027), false);
  assert.equal(isDated('Rose Parade postponed by storm'), true);
  const cities = 'Cities celebrate the arrival of 2027';
  assert.equal(rightTime({ title: 'fireworks', year: null, via: 'Flickr' }, cities), false);
  assert.equal(rightTime({ title: 'fireworks', year: 2022, via: 'Wikimedia Commons' }, cities), false);
  assert.equal(rightTime({ title: 'fireworks, night', year: null, via: 'Pixabay' }, cities), true);
  assert.equal(rightTime({ title: 'guitar', year: 2015, via: 'Wikimedia Commons' }, 'Musician dies at 73'), true);
});

test('slots: 4 Reels, then 1 post, and no story twice', () => {
  const posts = [{ time: '2027-01-01T00:00:00Z', url: 'https://a.b/0', title: 'x' }];
  const reels = [];
  let order = '';
  for (let h = 1; h <= 20; h++) {
    const time = new Date(Date.parse('2027-01-01T00:00:00Z') + h * 3_600_000).toISOString();
    if (reelIsNext(posts, reels, 4)) { reels.push({ time, stories: [{ url: `https://a.b/${h}`, title: 'y' }] }); order += 'R'; } else { posts.push({ time, url: `https://a.b/${h}`, title: 'z' }); order += 'P'; }
  }
  assert.equal(order, 'RRRRPRRRRPRRRRPRRRRP');
  assert.equal(usedStories(posts, reels).length, 21);
  // A scheduled greeting is an extra: it changes neither the order nor the timing.
  const greeting = { time: '2027-01-01T20:30:00Z', url: 'request:hello', title: 'hi' };
  assert.equal(minutesSinceLast([greeting, ...posts], reels, Date.parse('2027-01-01T21:00:00Z')), 60);
});

test('trending: any category, big stories first, news from abroad only when it is big', () => {
  const page = { ...PAGE, country: 'United States of America', trending: true, prefer_topics: [], limit_topics: [], min_publishers: 1 };
  const one = (title, n, extra = {}) => ({ title, url: `https://e.com/${n}`, time: NOW - 3_600_000, outlet: 'E', publisher: 'e.com', group: 'us', viaGoogle: false, feed: page.lead_sources[0], rank: n, description: 'x'.repeat(80), ...extra });
  const items = [
    one('Senate approves budget package after marathon session', 1),
    one('Quarterback Smith leads Chiefs touchdown comeback against Bills', 2),
    one('France pension strike closes Paris metro stations', 3),
    one('Japan earthquake triggers tsunami warning along coast', 4),
    one('Chiefs comeback: quarterback Smith touchdown beats Bills', 0, { feed: 'Google Top Stories', viaGoogle: true, publisher: 'g.com', url: 'https://g.com/1', description: '' }),
    one('Tsunami warning along Japan coast after earthquake', 5, { feed: 'Google Top Stories', viaGoogle: true, publisher: 'g.com', url: 'https://g.com/2', description: '' }),
  ];
  const ranked = rankStories(items, page, { now: NOW });
  assert.deepEqual(ranked.map((s) => s.lead.url.at(-1)), ['2', '4', '1']);
  assert.equal(ranked[1].abroad, true);
});

test('captions: every word is timed, in order, inside its sentence', () => {
  const chunks = timeWords([{ text: 'Heavy rain floods the stadium area.', start: 0, seconds: 3 }, { text: 'The game moves to Saturday.', start: 3.2, seconds: 2 }]);
  const words = chunks.flatMap((c) => c.words);
  assert.equal(words.length, 11);
  assert.ok(words.every((w, i) => w.to > w.from && (!i || w.from >= words[i - 1].from)));
  assert.equal(words.find((w) => w.w === 'The').from, 3.2);
  assert.ok(Math.abs(words.at(-1).to - 5.2) < 1e-6);
});

test('sentences: abbreviations do not split', () => {
  assert.deepEqual(sentencesOf('The game moves to Saturday, Jan. 2. U.S. officials agreed with St. Louis. It cost $3.5 million!'),
    ['The game moves to Saturday, Jan. 2.', 'U.S. officials agreed with St. Louis.', 'It cost $3.5 million!']);
});

test('photos: an archive disaster never stands in for a new one', () => {
  const storm = 'Winter storm batters California with rain';
  assert.equal(oldDisaster({ title: 'File:Guerneville California flooding.jpg', via: 'Wikimedia Commons' }, storm), true);
  assert.equal(oldDisaster({ title: 'File:Rose Bowl stadium.jpg', via: 'Wikimedia Commons' }, storm), false);
  assert.equal(oldDisaster({ title: 'File:FDNY fire truck.jpg', via: 'Wikimedia Commons' }, 'Explosion in New York injures 8'), false);
  assert.equal(oldDisaster({ title: 'File:1906 fire.jpg', via: 'Wikimedia Commons' }, 'Google raises prices'), false);
});

test('photos: no promotion videos', () => {
  const via = 'Wikimedia Commons';
  assert.equal(rightTime({ title: 'File:America is BACK. 🇺🇸.webm', via }, 'Trump speaks on Iran'), false);
  assert.equal(rightTime({ title: 'File:White House north lawn.webm', via }, 'Trump speaks on Iran'), true);
});
