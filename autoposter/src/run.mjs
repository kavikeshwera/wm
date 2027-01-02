import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { loadItems } from './feeds.mjs';
import { rankStories } from './select.mjs';
import { minutesSinceLast, usedMedia, usedStories } from './slots.mjs';
import { loadTrends } from './trends.mjs';
import { buildCaption, cleanLink, writePost } from './write.mjs';
import { findPhotos } from './photos.mjs';
import { renderCard } from './card.mjs';
import { getPage, publishPhoto, recentMessages } from './facebook.mjs';

const args = new Set(process.argv.slice(2));
const forcePreview = args.has('--preview');
const now = args.has('--now');
// --request=name publishes requests/name.json, a post somebody asked for, instead of picking a story.
const request = process.argv.find((a) => a.startsWith('--request='))?.slice(10);
const stateDir = resolve(process.env.STATE_DIR ?? 'state');
const config = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));

const lines = [];
const log = (msg) => { lines.push(msg); console.log(msg); };

function readCredentials() {
  if (!process.env.FB_PAGES?.trim()) return {};
  let pages;
  try { pages = JSON.parse(process.env.FB_PAGES); } catch { throw new Error('The FB_PAGES secret is not valid JSON. Run the connect helper again.'); }
  for (const p of Object.values(pages)) {
    if (process.env.GITHUB_ACTIONS && p?.token) console.log(`::add-mask::${p.token}`);
  }
  return pages;
}

async function requestedPost(name) {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error('A request name may only use a-z, 0-9 and dashes.');
  const r = JSON.parse(await readFile(new URL(`../requests/${name}.json`, import.meta.url), 'utf8'));
  // A greeting: finished picture and text, no news source, usually scheduled.
  if (r.card) return { pageId: r.page, greeting: { ...r, key: `request:${name}`, image: await readFile(new URL(`../requests/${r.card}`, import.meta.url)) } };
  let photo;
  if (r.photo?.file) {
    photo = { ...r.photo, bytes: await readFile(new URL(`../requests/${r.photo.file}`, import.meta.url)) };
  } else if (r.photo) {
    const res = await fetch(r.photo.url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`The photo could not be downloaded: HTTP ${res.status}`);
    photo = { label: 'Image', ...r.photo, bytes: Buffer.from(await res.arrayBuffer()) };
  } else {
    [photo] = await findPhotos(r.photo_searches ?? [], r.photo_subject ?? r.headline, { people: r.people, real: r.real_searches, key: process.env.GEMINI_API_KEY, models: config.gemini_models, pixabay: process.env.PIXABAY_API_KEY, log });
  }
  return {
    pageId: r.page,
    post: { headline: r.headline, summary: r.summary, hashtags: r.hashtags, ai: true },
    story: { lead: { url: r.url, title: r.headline, description: '', outlet: r.outlet, group: 'request', time: Date.now() }, others: [], topic: r.topic, label: r.label },
    photo,
  };
}

const loadHistory = async (file) => {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err; // A damaged history must stop the run; carrying on could repeat posts.
  }
};

async function runPage(page, creds, asked) {
  const live = Boolean(creds?.id && creds?.token) && !forcePreview;
  const mode = live ? 'live' : 'preview';
  const dir = join(stateDir, page.id);
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${mode}.json`);
  const history = await loadHistory(file);
  const time = Date.now();
  log(`\n[${page.id}] ${live ? 'LIVE' : 'PREVIEW: nothing will be sent to Facebook'}`);

  // GitHub may start a run hours late, so the Page's own clock decides whether posting is allowed.
  const hour = Number(new Date(time).toLocaleString('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: page.timezone ?? 'UTC' }));
  if (!now && live && page.post_hours && (hour < page.post_hours[0] || hour >= page.post_hours[1])) return log('Outside posting hours.');

  const today = history.filter((h) => !h.url.startsWith('request:') && time - Date.parse(h.time) < 86_400_000).length;
  // Reels and posts share the same slots, so the newest of either counts.
  const reels = process.env.REELS_FILE ? await loadHistory(process.env.REELS_FILE) : [];
  const sinceLast = minutesSinceLast(history, reels, time);
  if (!now && live && today >= page.max_posts_per_day) return log('Daily limit reached.');
  if (!now && live && sinceLast < page.min_minutes_between_posts) return log('Last post is too recent.');

  let brand = page.brand;
  let onPage = [];
  if (live) {
    brand = (await getPage(config.graph_version, creds)).name;
    onPage = await recentMessages(config.graph_version, creds);
  }

  const publish = async (story, post, photo) => {
    const caption = buildCaption(post, story, page, photo);
    const image = await renderCard({ headline: post.headline, story, brand, page, photo });
    const postId = live ? await publishPhoto(config.graph_version, creds, { caption, image }) : null;

    history.push({
      time: new Date(time).toISOString(), url: story.lead.url, title: story.lead.title,
      related: story.others.map((o) => o.title), group: story.lead.group, topic: story.topic, headline: post.headline, ai: post.ai, photo: photo?.page, postId,
    });
    await writeFile(file, `${JSON.stringify([...history.filter((h) => h.url.startsWith('request:')), ...history.filter((h) => !h.url.startsWith('request:')).slice(-300)], null, 1)}\n`);
    await writeFile(join(dir, `latest-${mode}.jpg`), image);
    if (photo && !live) await writeFile(join(dir, 'latest-photo.jpg'), photo.bytes);
    await writeFile(join(dir, `latest-${mode}.txt`), `${caption}\n`);
    log(live ? `Published ${postId}: ${post.headline}` : `Preview saved: ${post.headline}`);
  };

  if (asked?.greeting) {
    const { key, headline, caption, image, publish_at: publishAt } = asked.greeting;
    if (live && history.some((h) => h.url === key)) return log('This post was already sent to Facebook.');
    if (publishAt && Date.parse(publishAt) - time < 15 * 60_000) throw new Error('The publishing time is too close or already past.');
    const postId = live ? await publishPhoto(config.graph_version, creds, { caption, image, publishAt }) : null;
    // Kept at the front, so it does not count as the latest post and block the next news slot.
    history.unshift({ time: new Date(time).toISOString(), url: key, title: headline, related: [], headline, publishAt, postId });
    await writeFile(file, `${JSON.stringify(history, null, 1)}\n`);
    return log(live ? `${publishAt ? `Scheduled for ${publishAt}` : 'Published'} ${postId}: ${headline}` : `Preview: ${headline}`);
  }

  if (asked) {
    const link = cleanLink(asked.story.lead.url);
    if (onPage.some((m) => m.includes(link)) || (live && history.some((h) => h.url === asked.story.lead.url))) return log('This link was already posted.');
    return publish(asked.story, asked.post, asked.photo);
  }

  // Posts somebody asked for take the next free slots, in order.
  for (const name of live ? page.queue ?? [] : []) {
    let next;
    try { next = await requestedPost(name); } catch (err) { log(`Queued post ${name} skipped: ${err.message}`); continue; }
    const link = cleanLink(next.story.lead.url);
    if (history.some((h) => h.url === next.story.lead.url) || onPage.some((m) => m.includes(link))) continue;
    return publish(next.story, next.post, next.photo);
  }

  const trends = await loadTrends(page.trends_url, log);
  const stories = rankStories(await loadItems(page.feed_groups, page.extra_feeds, log), page, { history: live ? usedStories(history, reels) : history.slice(-3), trends });
  log(`Eligible stories: ${stories.length}`);
  stories.slice(0, 20).forEach((s, i) => log(`  ${i + 1}. [${s.publishers}${s.topic ? ` ${s.topic}` : ''}${s.trend ? ` TRENDING ${s.trend}` : ''}${s.topRank == null ? '' : ` TOP ${s.topRank + 1}`}] ${s.lead.title} (${s.lead.outlet})`));

  // The biggest story with a picture of its actual subject wins; a general picture is only the fallback.
  let fallback = null;
  for (const story of stories.slice(0, 4)) {
    if (onPage.some((m) => m.includes(cleanLink(story.lead.url)))) continue;
    const post = await writePost(story, page, { key: process.env.GEMINI_API_KEY, models: config.gemini_models, log });
    if (!post) { log(`Skipped: ${story.lead.title}`); continue; }

    const [photo] = await findPhotos(post.photoSearches, post.headline, {
      key: process.env.GEMINI_API_KEY, models: config.gemini_models, country: story.abroad ? null : page.country, people: post.people, real: post.realSearches,
      pixabay: process.env.PIXABAY_API_KEY, used: usedMedia(history, reels), log,
    });
    if (photo?.real) return publish(story, post, photo);
    if (!fallback || (photo && !fallback.photo)) fallback = { story, post, photo };
  }
  if (fallback) return publish(fallback.story, fallback.post, fallback.photo);
  log('No suitable new story this time.');
}

await mkdir(stateDir, { recursive: true });
let failed = false;
try {
  const credentials = readCredentials();
  const asked = request ? await requestedPost(request) : null;
  for (const page of config.pages.filter((p) => p.enabled && (!asked || p.id === asked.pageId))) {
    try {
      await runPage(page, credentials[page.id], asked);
    } catch (err) {
      failed = true;
      log(`[${page.id}] FAILED: ${err.message}`);
      if (err.code === 190) log('Facebook rejected the page token. Run the connect helper again and update the FB_PAGES secret.');
    }
  }
} catch (err) {
  failed = true;
  log(err.message);
}
await writeFile(join(stateDir, 'last-run.txt'), `${new Date().toISOString()}\n${lines.join('\n')}\n`);
process.exitCode = failed ? 1 : 0;
