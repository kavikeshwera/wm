// Builds a vertical news Reel (1080x1920) from today's top stories. It only writes files; reel-state.mjs publishes.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { BODY, chip, fade, HEAD, wrap } from './card.mjs';
import { loadItems } from './feeds.mjs';
import { findClips, findPhotos } from './photos.mjs';
import { isDue, reelHistory } from './reel-state.mjs';
import { rankStories } from './select.mjs';
import { usedMedia, usedStories } from './slots.mjs';
import { loadTrends } from './trends.mjs';
import { TOPIC_LABELS } from './topics.mjs';
import { cleanLink, writePost } from './write.mjs';

const [W, H, FPS] = [1080, 1920, 30];
const [M, PANEL] = [72, 1000];
const INK = '#0b2545';
const HOT = '#e4572e';
const PEACH = '#ffb199';
const ease = (t) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;

// Whole sentences only, up to about 12 seconds of speech.
export function spokenText(summary, maxWords = 42) {
  const sentences = summary.match(/[^.!?]+(?:[.!?](?!\s|$)[^.!?]*)*[.!?]+/g) ?? [summary];
  let out = sentences[0].trim();
  for (const s of sentences.slice(1)) {
    if (`${out} ${s}`.split(/\s+/).length > maxWords) break;
    out += ` ${s.trim()}`;
  }
  return out;
}

export function captionChunks(text, size = 30) {
  const chunks = [''];
  for (const word of text.split(/\s+/)) {
    const last = chunks.at(-1);
    if (last && (last.length + word.length + 1 > size || /[.!?]$/.test(last))) chunks.push(word);
    else chunks[chunks.length - 1] = last ? `${last} ${word}` : word;
  }
  const total = chunks.join('').length;
  let at = 0;
  return chunks.map((c) => { const from = at / total; at += c.length; return { text: c, from }; });
}

// Stills through the whole clip, so a year on a sign is noticed even if it is only on screen for a moment.
export async function clipFrames(bytes) {
  const dir = await mkdtemp(join(tmpdir(), 'clip-'));
  try {
    await writeFile(join(dir, 'clip.mp4'), bytes);
    execFileSync('ffmpeg', ['-v', 'error', '-i', join(dir, 'clip.mp4'), '-vf', 'fps=1/2,scale=1280:-2', '-frames:v', '8', join(dir, '%02d.jpg')]);
    const files = (await readdir(dir)).filter((f) => f.endsWith('.jpg')).sort();
    if (!files.length) throw new Error('no frames');
    return await Promise.all(files.map((f) => readFile(join(dir, f))));
  } finally { await rm(dir, { recursive: true, force: true }); }
}

// Plays a clip into its own canvas, one frame per call, so it can be drawn like a photo. Short clips loop.
export function openClip(file) {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(W, H);
  const size = W * H * 4;
  const ff = spawn('ffmpeg', ['-v', 'error', '-stream_loop', '-1', '-i', file, '-an', '-vf',
    `fps=${FPS},scale=${W}:${H}:force_original_aspect_ratio=increase:flags=bicubic,crop=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
  { stdio: ['ignore', 'pipe', 'ignore'] });
  const chunks = ff.stdout[Symbol.asyncIterator]();
  let rest = Buffer.alloc(0);
  canvas.isClip = true;
  canvas.advance = async () => {
    const parts = [rest];
    let have = rest.length;
    while (have < size) {
      const { value, done } = await chunks.next();
      if (done) return; // Keep showing the last good frame.
      parts.push(value);
      have += value.length;
    }
    const all = Buffer.concat(parts);
    image.data.set(all.subarray(0, size));
    rest = all.subarray(size);
    ctx.putImageData(image, 0, 0);
  };
  canvas.close = () => ff.kill('SIGKILL');
  return canvas;
}

function photo(ctx, img, height, zoomed) {
  const zoom = img.isClip ? 1 : zoomed;
  const k = Math.max(W / img.width, height / img.height) * zoom;
  ctx.drawImage(img, (W - img.width * k) / 2, (height - img.height * k) * 0.42, img.width * k, img.height * k);
}

function brandTab(ctx, brand) {
  ctx.font = `46px ${HEAD}`;
  ctx.fillStyle = INK;
  ctx.fillRect(0, 230, ctx.measureText(brand).width + M + 32, 80);
  ctx.fillStyle = '#fff';
  ctx.fillText(brand, M, 286);
}

export function drawScene(ctx, scene, t, { brand, index, count, previous }) {
  ctx.textAlign = 'left';
  ctx.fillStyle = INK;
  ctx.fillRect(0, 0, W, H);
  const p = t / scene.seconds;

  if (scene.kind === 'end') {
    ctx.textAlign = 'center';
    ctx.fillStyle = HOT;
    ctx.fillRect(W / 2 - 60, 760, 120 * ease(t * 2), 10);
    ctx.fillStyle = '#fff';
    ctx.font = `150px ${HEAD}`;
    ctx.fillText(brand, W / 2, 940);
    ctx.font = `52px ${BODY}`;
    ctx.fillStyle = PEACH;
    ctx.fillText('Follow for daily US news in brief', W / 2, 1040);
    return;
  }

  const height = H;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, height);
  ctx.clip();
  // Each picture pushes the last one out to the left; a story's pictures share its time equally.
  const media = scene.media ?? [{ img: scene.img }];
  const part = scene.seconds / media.length;
  const at = Math.min(media.length - 1, Math.floor(t / part));
  const now = media[at].img;
  const since = t - at * part;
  const before = at ? media[at - 1].img : previous?.media.at(-1).img;
  photo(ctx, now, height, 1.02 + 0.09 * (since / scene.seconds));
  const slide = ease(since / 0.45);
  if (before && slide < 1) {
    ctx.fillStyle = INK;
    ctx.fillRect(0, 0, W, height);
    ctx.save();
    ctx.translate(-W * slide, 0);
    photo(ctx, before, height, 1.065);
    ctx.translate(W, 0);
    photo(ctx, now, height, 1.02);
    ctx.restore();
  }
  ctx.restore();

  if (scene.kind === 'open') {
    ctx.fillStyle = 'rgba(11,37,69,0.55)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#fff';
    ctx.font = `176px ${HEAD}`;
    ['US news in', 'under a', 'minute'].forEach((line, i) => {
      ctx.globalAlpha = ease((t - i * 0.12) * 3);
      ctx.fillText(line, M, 820 + i * 172 + 40 * (1 - ctx.globalAlpha));
    });
    ctx.globalAlpha = 1;
    ctx.font = `50px ${BODY}`;
    ctx.fillStyle = PEACH;
    ctx.fillText(scene.date, M, 1270);
    brandTab(ctx, brand);
    return;
  }

  fade(ctx, W, PANEL - 420, H);
  brandTab(ctx, brand);
  // One segment per story, filling as it plays.
  const gap = 12;
  const seg = (W - 60 - gap * (count - 1)) / count;
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fillRect(30 + i * (seg + gap), 196, seg, 8);
    ctx.fillStyle = HOT;
    ctx.fillRect(30 + i * (seg + gap), 196, seg * (i < index ? 1 : i === index ? p : 0), 8);
  }

  chip(ctx, scene.label, M, PANEL + 10, 40);

  let size = 100;
  let lines;
  do { size -= 4; ctx.font = `${size}px ${HEAD}`; lines = wrap(ctx, scene.headline, W - M * 2); } while (lines.length > 3 && size > 60);
  ctx.fillStyle = '#fff';
  lines.forEach((line, i) => {
    const a = ease((t - 0.15 - i * 0.08) * 3);
    ctx.globalAlpha = a;
    ctx.fillText(line, M, PANEL + 106 + size * (i + 0.88) + 24 * (1 - a));
  });
  ctx.globalAlpha = 1;

  // Source and photo credit sit under the headline, clear of Facebook's own buttons.
  ctx.font = `28px ${BODY}`;
  ctx.fillStyle = '#fff';
  ctx.fillText(`Source: ${scene.source}`, M, PANEL + 580);
  ctx.font = `22px ${BODY}`;
  ctx.fillStyle = '#b9cad8';
  let credit = `${now.isClip ? 'File video' : 'File photo'}: ${media[at].credit}`;
  while (ctx.measureText(credit).width > W - M * 2) credit = `${credit.slice(0, -2).trimEnd()}…`;
  ctx.fillText(credit, M, PANEL + 618);

  const spoken = Math.min(1, Math.max(0, (t - scene.lead) / scene.speech));
  const chunk = scene.chunks.findLast((c) => c.from <= spoken);
  if (chunk) {
    ctx.font = `54px ${BODY}`;
    const w = Math.min(ctx.measureText(chunk.text).width + 40, W - M * 2 + 40);
    ctx.fillStyle = '#fff';
    ctx.fillRect(M - 20, PANEL + 430, w, 84);
    ctx.fillStyle = INK;
    ctx.fillText(chunk.text, M, PANEL + 490);
  }
}

const say = (text, file) => {
  execFileSync('python3', ['-m', 'piper', '-m', process.env.PIPER_VOICE, '--data-dir', process.env.PIPER_DIR, '-f', file], { input: text });
  return Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }));
};

async function load(media, file) {
  if (!media.video) return loadImage(media.bytes);
  await writeFile(file, media.bytes);
  return openClip(file);
}

async function main() {
  const out = process.env.REEL_DIR;
  await mkdir(out, { recursive: true });
  const log = [];
  const note = (m) => { log.push(m); console.log(m); };
  const config = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));
  const page = config.pages.find((p) => p.id === 'news');
  const gemini = { key: process.env.GEMINI_API_KEY, models: config.gemini_models, log: note };

  const reels = process.env.STATE_DIR ? await reelHistory() : [];
  const posts = process.env.POSTS_FILE ? await reelHistory(process.env.POSTS_FILE) : [];
  // Once an evening: a round-up of the day's biggest stories. It may repeat stories told alone earlier, but no earlier round-up.
  const roundups = reels.filter((r) => r.stories.length >= 3);
  const kind = process.env.REEL_KIND || 'auto';
  let roundup = kind === 'roundup' || (kind === 'auto' && isDue(roundups, { timezone: page.timezone, hours: page.reel.roundup_hours }));
  note(roundup ? 'Making a round-up.' : 'Making a single-story Reel.');
  const stories = rankStories(await loadItems(page.feed_groups, page.extra_feeds, note), page, {
    history: roundup ? usedStories([], roundups) : usedStories(posts, reels), trends: await loadTrends(page.trends_url, note),
  }).filter((s) => s.topic !== 'crime'); // Killings and assaults are told as photo posts, not with a cheerful voice and stock clips.
  note(`Eligible stories: ${stories.length}. Biggest: ${stories.slice(0, 8).map((s) => `${s.lead.title}${s.trend ? ` (trending: ${s.trend})` : ''}${s.topRank == null ? '' : ` (top ${s.topRank + 1})`}`).join(' | ')}`);
  // Different topics first, everyday ones before politics and conflict, then second stories to fill up.
  const seen = new Set();
  const first = stories.filter((s) => !seen.has(s.topic) && seen.add(s.topic));
  const limited = (s) => page.limit_topics.includes(s.topic);
  const mixed = [...first.filter((s) => !limited(s)), ...first.filter(limited), ...stories.filter((s) => !first.includes(s) && !limited(s) && s.topic !== 'weather')];
  const scenes = [];
  const used = usedMedia(posts, reels);
  for (const story of (roundup ? mixed : stories).slice(0, 12)) {
    if (scenes.length === (roundup ? 4 : 1)) break;
    const post = await writePost(story, page, gemini);
    if (!post?.ai) continue;
    const want = roundup ? 2 : 3;
    const options = { ...gemini, country: story.abroad ? null : page.country, pixabay: process.env.PIXABAY_API_KEY, used };
    const found = await findClips(post.photoSearches, post.headline, { ...options, count: want, frames: clipFrames });
    // The person the story is about comes first; stock photos only fill what is missing.
    if (post.people.length) {
      const photos = await findPhotos(post.photoSearches, post.headline, { ...options, people: post.people, count: found.length ? 1 : want });
      const [face] = photos;
      if (face?.person) found.unshift(...photos); else if (!found.length) found.push(...photos);
      found.splice(want);
    }
    if (!found.length) found.push(...await findPhotos(post.photoSearches, post.headline, { ...options, count: want }));
    if (!found.length) continue;
    const text = spokenText(post.summary, roundup ? 42 : 75);
    const wav = `${out}/s${scenes.length}.wav`;
    const speech = say(text, wav);
    // Keep the promise on the first screen: stop before the Reel passes a minute.
    if (scenes.length >= 3 && scenes.reduce((t, x) => t + x.seconds, 7) + speech > 58) break;
    const media = [];
    for (const [i, m] of found.entries()) { used.add(m.page); media.push({ img: await load(m, `${out}/s${scenes.length}${i}.mp4`), credit: m.credit, page: m.page }); }
    scenes.push({
      kind: 'story', wav, speech, lead: 0.35, seconds: speech + 0.75, media, post,
      headline: post.headline, label: story.abroad ? 'World' : TOPIC_LABELS[story.topic] ?? 'United States', source: story.lead.outlet, url: story.lead.url, title: story.lead.title, topic: story.topic, text, chunks: captionChunks(text),
    });
    note(`Story ${scenes.length}: ${post.headline} | ${text}`);
  }
  if (!scenes.length) throw new Error('No story with pictures for a Reel right now.');
  if (roundup && scenes.length < 3) {
    roundup = false;
    scenes.splice(1).forEach((s) => s.media.forEach((m) => m.img.close?.()));
  }

  const date = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: page.timezone });
  const extra = (kind, text) => { const wav = `${out}/${kind}.wav`; const speech = say(text, wav); return { kind, wav, speech, lead: 0.2, seconds: speech + 0.5 }; };
  // A single story starts at once: the first second decides whether people keep watching.
  const all = [
    ...(roundup ? [{ ...extra('open', "Here's your U.S. news in under a minute."), img: scenes[0].media[0].img, date }] : []),
    ...scenes,
    { ...extra('end', 'Follow 50 State Wire for daily U.S. news.') },
  ];
  // Whole frames per scene, so sound and picture cannot drift apart.
  for (const s of all) { s.frames = Math.round(s.seconds * FPS); s.seconds = s.frames / FPS; }

  const args = ['-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(FPS), '-i', 'pipe:0'];
  all.forEach((s) => args.push('-i', s.wav));
  const chains = all.map((s, i) => `[${i + 1}:a]aresample=48000,adelay=${Math.round(s.lead * 1000)}:all=1,apad,atrim=duration=${s.seconds}[a${i}]`);
  args.push('-filter_complex', `${chains.join(';')};${all.map((_, i) => `[a${i}]`).join('')}concat=n=${all.length}:v=0:a=1,loudnorm=I=-15:TP=-1.5[a]`,
    '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '160k', '-movflags', '+faststart', `${out}/tmp.mp4`);
  const ff = spawn('ffmpeg', args, { stdio: ['pipe', 'inherit', 'inherit'] });
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  for (const [n, s] of all.entries()) {
    const before = all[n - 1];
    const context = { brand: page.brand, index: scenes.indexOf(s), count: scenes.length, previous: before?.kind === 'story' && s.kind === 'story' ? before : null };
    for (let f = 0; f < s.frames; f++) {
      const playing = s.media ? s.media[Math.min(s.media.length - 1, Math.floor(f / FPS / (s.seconds / s.media.length)))].img : s.img;
      await playing?.advance?.();
      drawScene(ctx, s, f / FPS, context);
      if (!ff.stdin.write(Buffer.from(canvas.data()))) await once(ff.stdin, 'drain');
    }
  }
  scenes.forEach((s) => s.media.forEach((m) => m.img.close?.()));
  ff.stdin.end();
  const [code] = await once(ff, 'close');
  if (code) throw new Error(`ffmpeg failed (${code})`);
  execFileSync('mv', [`${out}/tmp.mp4`, `${out}/reel.mp4`]);
  const pictures = `Pictures: ${scenes.flatMap((s) => s.media).map((m) => `${m.credit} ${m.page}`).join('; ')}`;
  const made = 'Script written with AI from the reports above. Computer voice.';
  const [one] = scenes;
  const caption = roundup
    ? `US news in under a minute, ${date}.\n\n${scenes.map((s, i) => `${i + 1}. ${s.headline}\n${s.source}: ${s.url}`).join('\n\n')}\n\n${pictures}\n\n${made}\n\n#USNews`
    : `${one.headline}\n\n${one.post.summary}\n\nSource: ${one.source}\n${cleanLink(one.url)}\n\n${pictures}\n\n${made}\n\n${[...new Set([...one.post.hashtags, 'USNews'])].map((t) => `#${t}`).join(' ')}`;
  await writeFile(`${out}/caption.txt`, `${caption}\n`);
  await writeFile(`${out}/stories.json`, JSON.stringify(scenes.map(({ url, title, topic, headline }) => ({ url: cleanLink(url), title, topic, headline }))));
  await writeFile(`${out}/media.json`, JSON.stringify(scenes.flatMap((s) => s.media.map((m) => m.page))));
  await writeFile(`${out}/script.txt`, `${all.map((s) => s.text ?? s.kind).join('\n\n')}\n`);
  note(`Reel: ${(all.reduce((a, s) => a + s.seconds, 0)).toFixed(1)} seconds`);
  await writeFile(`${out}/log.txt`, `${log.join('\n')}\n`);
}

if (process.argv[1]?.endsWith('reel.mjs')) await main();
