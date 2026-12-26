import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { loadItems } from './feeds.mjs';
import { rankStories } from './select.mjs';
import { buildCaption, cleanLink, writePost } from './write.mjs';
import { findPhotos } from './photos.mjs';
import { renderCard } from './card.mjs';
import { getPage, publishPhoto, recentMessages } from './facebook.mjs';

const args = new Set(process.argv.slice(2));
const forcePreview = args.has('--preview');
const now = args.has('--now');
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

const loadHistory = async (file) => {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err; // A damaged history must stop the run; carrying on could repeat posts.
  }
};

async function runPage(page, creds) {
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

  const today = history.filter((h) => time - Date.parse(h.time) < 86_400_000).length;
  const sinceLast = (time - Date.parse(history.at(-1)?.time ?? 0)) / 60_000;
  if (!now && live && today >= page.max_posts_per_day) return log('Daily limit reached.');
  if (!now && live && sinceLast < page.min_minutes_between_posts) return log('Last post is too recent.');

  let brand = page.brand;
  let onPage = [];
  if (live) {
    brand = (await getPage(config.graph_version, creds)).name;
    onPage = await recentMessages(config.graph_version, creds);
  }

  const stories = rankStories(await loadItems(page.feed_groups, page.extra_feeds, log), page, { history: live ? history : history.slice(-3) });
  log(`Eligible stories: ${stories.length}`);
  stories.slice(0, 20).forEach((s, i) => log(`  ${i + 1}. [${s.publishers}${s.topic ? ` ${s.topic}` : ''}] ${s.lead.title} (${s.lead.outlet})`));

  for (const story of stories.slice(0, 5)) {
    if (onPage.some((m) => m.includes(cleanLink(story.lead.url)))) continue;
    const post = await writePost(story, page, { key: process.env.GEMINI_API_KEY, models: config.gemini_models, log });
    if (!post) { log(`Skipped: ${story.lead.title}`); continue; }

    const [photo] = await findPhotos(post.photoSearches, post.headline, {
      key: process.env.GEMINI_API_KEY, models: config.gemini_models, country: page.country, pixabay: process.env.PIXABAY_API_KEY, used: new Set(history.map((h) => h.photo)), log,
    });
    const caption = buildCaption(post, story, page, photo);
    const image = await renderCard({ headline: post.headline, story, brand, page, photo });
    const postId = live ? await publishPhoto(config.graph_version, creds, { caption, image }) : null;

    history.push({
      time: new Date(time).toISOString(), url: story.lead.url, title: story.lead.title,
      related: story.others.map((o) => o.title), group: story.lead.group, topic: story.topic, headline: post.headline, ai: post.ai, photo: photo?.page, postId,
    });
    await writeFile(file, `${JSON.stringify(history.slice(-300), null, 1)}\n`);
    await writeFile(join(dir, `latest-${mode}.jpg`), image);
    await writeFile(join(dir, `latest-${mode}.txt`), `${caption}\n`);
    log(live ? `Published ${postId}: ${post.headline}` : `Preview saved: ${post.headline}`);
    return;
  }
  log('No suitable new story this time.');
}

await mkdir(stateDir, { recursive: true });
let failed = false;
try {
  const credentials = readCredentials();
  for (const page of config.pages.filter((p) => p.enabled)) {
    try {
      await runPage(page, credentials[page.id]);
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
