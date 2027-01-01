// Decides whether the next slot is a Reel, and publishes the finished file. Kept apart from reel.mjs so the
// hourly check needs no video tools.
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { publishReel, recentReels } from './facebook.mjs';
import { minutesSinceLast, reelIsNext } from './slots.mjs';

const config = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));
const page = config.pages.find((p) => p.id === 'news');
const file = join(process.env.STATE_DIR ?? '.', 'reels.json');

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
  const posts = process.env.POSTS_FILE ? await reelHistory(process.env.POSTS_FILE) : [];
  const reels = await reelHistory();
  const due = Boolean(page.enabled && page.reel?.enabled && process.env.FB_PAGES)
    && minutesSinceLast(posts, reels) >= page.min_minutes_between_posts && reelIsNext(posts, reels, page.reel.reels_per_post);
  console.log(due ? 'The next slot is a Reel.' : 'No Reel due now.');
  await appendFile(process.env.GITHUB_OUTPUT, `due=${due}\n`);
}

if (command === 'publish') {
  const creds = credentials();
  if (!creds?.token) throw new Error('The FB_PAGES secret is missing.');
  const dir = process.env.REEL_DIR;
  const stories = JSON.parse(await readFile(`${dir}/stories.json`, 'utf8'));
  // The Page is the final guard in case an earlier run published but could not save its history.
  const recent = (await recentReels(config.graph_version, creds)).some((r) => Date.now() - Date.parse(r.created_time) < 30 * 60_000
    || r.description?.includes(stories[0].url));
  if (recent) {
    console.log('This Reel, or one from the last half hour, is already on the Page.');
  } else {
    const id = await publishReel(config.graph_version, creds, { description: await readFile(`${dir}/caption.txt`, 'utf8'), video: await readFile(`${dir}/reel.mp4`) });
    const history = await reelHistory();
    history.push({ time: new Date().toISOString(), id, kind: (await readFile(`${dir}/kind.txt`, 'utf8')).trim(), stories, media: JSON.parse(await readFile(`${dir}/media.json`, 'utf8')) });
    await writeFile(file, `${JSON.stringify(history.slice(-500), null, 1)}\n`);
    console.log(`Published Reel ${id}`);
  }
}
