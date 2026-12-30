// Decides whether today's Reel is due, and publishes the finished file. Kept apart from reel.mjs so the
// twice-hourly check needs no video tools.
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { publishReel, recentReels } from './facebook.mjs';

const config = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));
const page = config.pages.find((p) => p.id === 'news');
const file = join(process.env.STATE_DIR ?? '.', 'reels.json');
const MARK = 'US news in under a minute';

export async function reelHistory(path = file) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

export function isDue(history, { now = Date.now(), timezone, hours }) {
  const local = (t, options) => new Date(t).toLocaleString('en-US', { timeZone: timezone, ...options });
  const hour = Number(local(now, { hour: 'numeric', hourCycle: 'h23' }));
  const day = (t) => local(t, { dateStyle: 'short' });
  const last = history.at(-1);
  return hour >= hours[0] && hour < hours[1] && !(last && day(Date.parse(last.time)) === day(now));
}

const credentials = () => {
  const c = JSON.parse(process.env.FB_PAGES || '{}')[page.id];
  if (c?.token && process.env.GITHUB_ACTIONS) console.log(`::add-mask::${c.token}`);
  return c;
};

const command = process.argv[1]?.endsWith('reel-state.mjs') ? process.argv[2] : null;

if (command === 'due') {
  // Reels and posts share the same slots: never right after a post.
  const posts = process.env.POSTS_FILE ? await reelHistory(process.env.POSTS_FILE) : [];
  const spaced = Date.now() - Date.parse(posts.at(-1)?.time ?? 0) >= page.min_minutes_between_posts * 60_000;
  const due = spaced && page.enabled && page.reel?.enabled && Boolean(process.env.FB_PAGES)
    && isDue(await reelHistory(), { timezone: page.timezone, hours: page.reel.post_hours });
  console.log(due ? "Today's Reel is due." : 'No Reel due now.');
  await appendFile(process.env.GITHUB_OUTPUT, `due=${due}\n`);
}

if (command === 'publish') {
  const creds = credentials();
  if (!creds?.token) throw new Error('The FB_PAGES secret is missing.');
  const dir = process.env.REEL_DIR;
  // The Page is the final guard in case an earlier run published but could not save its history.
  const recent = (await recentReels(config.graph_version, creds))
    .some((r) => r.description?.startsWith(MARK) && Date.now() - Date.parse(r.created_time) < 14 * 3_600_000);
  if (recent) {
    console.log('A Reel is already on the Page today.');
  } else {
    const id = await publishReel(config.graph_version, creds, { description: await readFile(`${dir}/caption.txt`, 'utf8'), video: await readFile(`${dir}/reel.mp4`) });
    const stories = JSON.parse(await readFile(`${dir}/stories.json`, 'utf8'));
    const history = await reelHistory();
    history.push({ time: new Date().toISOString(), id, stories });
    await writeFile(file, `${JSON.stringify(history.slice(-120), null, 1)}\n`);
    console.log(`Published Reel ${id}`);
  }
}
