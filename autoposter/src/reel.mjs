// Builds a vertical news Reel (1080x1920) from today's top stories. It only writes files; reel-state.mjs publishes.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { BODY, chip, HEAD, HOT, INK, mark, wrap } from './card.mjs';
import { loadItems } from './feeds.mjs';
import { findClips, findPhotos } from './photos.mjs';
import { isDue, reelHistory } from './reel-state.mjs';
import { rankStories } from './select.mjs';
import { usedMedia, usedStories } from './slots.mjs';
import { loadTrends } from './trends.mjs';
import { TOPIC_LABELS } from './topics.mjs';
import { cleanLink, writePost } from './write.mjs';

const [W, H, FPS] = [1080, 1920, 30];
const M = 64;
const MIN_SECONDS = 40; // Reels end between about 40 and 57 seconds.
const ease = (t) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;

// "Jan. 2", "U.S. officials" and "St. Louis" do not end a sentence.
const ABBREVIATION = /\b(Jan|Feb|Mar|Apr|Aug|Sept?|Oct|Nov|Dec|Mr|Mrs|Ms|Dr|St|Gov|Sen|Rep|Gen|Lt|Sgt|Jr|Sr|No|vs|Inc|Co|Corp|[A-Z])\.(?=\s)/g;
export const sentencesOf = (text) => (text.replace(ABBREVIATION, '$1\u0001').match(/[^.!?]+(?:[.!?](?!\s|$)[^.!?]*)*[.!?]*/g) ?? [text])
  .map((s) => s.replace(/\u0001/g, '.').trim()).filter(Boolean);

// Whole sentences only, up to about 12 seconds of speech.
export function spokenText(summary, maxWords = 42) {
  const sentences = sentencesOf(summary);
  let out = sentences[0];
  for (const s of sentences.slice(1)) {
    if (`${out} ${s}`.split(/\s+/).length > maxWords) break;
    out += ` ${s}`;
  }
  return out;
}

// Splits timed sentences into short captions and gives every word its moment, so the spoken word can be highlighted.
export function timeWords(sentences, size = 22) {
  const chunks = [];
  for (const { text, start, seconds } of sentences) {
    const words = text.split(/\s+/);
    // Long words take longer; commas and stops add a breath.
    const weight = (w) => w.length + 2 + (/[,;:]$/.test(w) ? 3 : 0);
    const total = words.reduce((a, w) => a + weight(w), 0);
    let at = start;
    let chunk = null;
    for (const [i, w] of words.entries()) {
      const to = at + (weight(w) / total) * seconds;
      if (!chunk || `${chunk.words.map((x) => x.w).join(' ')} ${w}`.length > size + (i === words.length - 1 && w.length < 7 ? 8 : 0)) chunks.push(chunk = { from: at, words: [] });
      chunk.words.push({ w, from: at, to });
      at = to;
    }
  }
  return chunks;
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

// DVIDS offers streams instead of files; the first seconds after any title card are enough.
async function recordStream(url) {
  const dir = await mkdtemp(join(tmpdir(), 'stream-'));
  try {
    const file = join(dir, 'clip.mp4');
    try { execFileSync('ffmpeg', ['-v', 'error', '-ss', '4', '-i', url, '-t', '20', '-an', '-c', 'copy', file], { timeout: 90_000, stdio: 'pipe' }); } catch { throw new Error('the stream could not be read'); }
    return await readFile(file);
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

function shade(ctx, from, to, strength) {
  const g = ctx.createLinearGradient(0, from, 0, to);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, `rgba(0,0,0,${strength})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, Math.min(from, to), W, Math.abs(to - from));
}

// The headline stands on the picture beside a yellow bar. It opens the story and then clears the view.
function headlineCard(ctx, scene, t) {
  const gone = ease((t - scene.cardFor) / 0.35);
  if (gone >= 1) return;
  let size = 112;
  let lines;
  do { size -= 4; ctx.font = `${size}px ${HEAD}`; lines = wrap(ctx, scene.headline, 850); } while (lines.length > 4 && size > 64);
  const step = size * 1.06;
  const top = 1190 - step * lines.length;
  ctx.save();
  ctx.globalAlpha = 1 - gone;
  const g = ctx.createLinearGradient(0, top - 330, 0, 1480);
  [[0, 0], [0.3, 0.6], [0.8, 0.6], [1, 0]].forEach(([at, a]) => g.addColorStop(at, `rgba(0,0,0,${a})`));
  ctx.fillStyle = g;
  ctx.fillRect(0, top - 330, W, 1480 - top + 330);
  ctx.translate(0, 40 * gone);
  const grow = ease(t * 2.5);
  ctx.fillStyle = HOT;
  ctx.fillRect(M, top + 8, 12, (step * lines.length - 8) * grow);
  ctx.save();
  ctx.globalAlpha *= grow;
  chip(ctx, scene.label, M, top - 84, 40);
  ctx.restore();
  lines.forEach((line, i) => {
    const shown = ease((t - 0.12 - i * 0.1) * 3);
    ctx.save();
    ctx.globalAlpha *= shown;
    ctx.fillStyle = '#fff';
    ctx.font = `${size}px ${HEAD}`;
    ctx.fillText(line, M + 42 + 36 * (1 - shown), top + step * i + size * 0.9);
    ctx.restore();
  });
  ctx.restore();
}

// Three or four words at a time; the word being spoken turns yellow.
function caption(ctx, chunks, t) {
  const chunk = chunks.findLast((c) => c.from <= t);
  if (!chunk) return;
  let size = 76;
  const gap = () => size * 0.3;
  let widths;
  do { size -= 4; ctx.font = `${size}px ${BODY}`; widths = chunk.words.map((x) => ctx.measureText(x.w).width); } while (widths.reduce((a, b) => a + b + gap(), 0) > 880 && size > 44);
  let x = 520 - (widths.reduce((a, b) => a + b, 0) + gap() * (widths.length - 1)) / 2;
  const y = 1345;
  chunk.words.forEach(({ w, from, to }, i) => {
    const spoken = t >= from && (t < to || i === chunk.words.length - 1);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.75)';
    ctx.shadowBlur = 16;
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = 8;
    ctx.lineJoin = 'round';
    ctx.strokeText(w, x, y);
    ctx.fillStyle = spoken ? HOT : '#fff';
    ctx.fillText(w, x, y);
    ctx.restore();
    x += widths[i] + gap();
  });
}

export function drawScene(ctx, scene, t, { brand, index, count, previous }) {
  ctx.textAlign = 'left';
  ctx.fillStyle = INK;
  ctx.fillRect(0, 0, W, H);
  const p = t / scene.seconds;

  if (scene.kind === 'end') {
    ctx.font = `150px ${HEAD}`;
    const [first, ...rest] = brand.split(' ');
    const w = ctx.measureText(first).width + 75 + 42 + ctx.measureText(rest.join(' ')).width;
    mark(ctx, brand, (W - w) / 2, 780 + 30 * (1 - ease(t * 3)), 150);
    ctx.textAlign = 'center';
    ctx.font = `50px ${BODY}`;
    ctx.fillStyle = '#c9ccd2';
    ctx.fillText('Follow for daily US news', W / 2, 1085);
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
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#fff';
    ctx.font = `176px ${HEAD}`;
    ['US news in', 'under a', 'minute'].forEach((line, i) => {
      ctx.globalAlpha = ease((t - i * 0.12) * 3);
      ctx.fillText(line, M, 820 + i * 172 + 40 * (1 - ctx.globalAlpha));
    });
    ctx.globalAlpha = 1;
    ctx.font = `50px ${BODY}`;
    ctx.fillText(scene.date, M, 1270);
    mark(ctx, brand, M, 236, 46);
    return;
  }

  shade(ctx, 460, 0, 0.5);
  shade(ctx, 1040, H, 0.62);
  mark(ctx, brand, M, 236, 46);
  // One segment per story of a round-up, filling as it plays.
  if (count > 1) {
    const gap = 12;
    const seg = (W - 60 - gap * (count - 1)) / count;
    for (let i = 0; i < count; i++) {
      ctx.fillStyle = 'rgba(255,255,255,0.4)';
      ctx.fillRect(30 + i * (seg + gap), 204, seg, 7);
      ctx.fillStyle = '#fff';
      ctx.fillRect(30 + i * (seg + gap), 204, seg * (i < index ? 1 : i === index ? p : 0), 7);
    }
  }

  // Source and picture credit sit small under the name, clear of Facebook's own buttons.
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.8)';
  ctx.shadowBlur = 10;
  ctx.fillStyle = '#fff';
  ctx.font = `27px ${BODY}`;
  ctx.fillText(`Source: ${scene.source}`, M, 340);
  ctx.font = `21px ${BODY}`;
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  let credit = `${now.isClip ? 'File video' : 'File photo'}: ${media[at].credit}`;
  while (ctx.measureText(credit).width > W - M * 2) credit = `${credit.slice(0, -2).trimEnd()}…`;
  ctx.fillText(credit, M, 372);
  ctx.restore();

  headlineCard(ctx, scene, t);
  caption(ctx, scene.chunks, t - scene.lead);
}

const say = (text, file) => {
  execFileSync('python3', ['-m', 'piper', '-m', process.env.PIPER_VOICE, '--data-dir', process.env.PIPER_DIR, '-f', file], { input: text });
  return Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }));
};

// Sentence by sentence, so captions and voice meet again at every full stop.
function sayTimed(text, file) {
  const parts = sentencesOf(text);
  const pause = 0.14;
  const args = ['-y', '-v', 'error'];
  let start = 0;
  const sentences = parts.map((s, i) => {
    const wav = `${file}.${i}.wav`;
    const seconds = say(s, wav);
    args.push('-i', wav);
    const timed = { text: s, start, seconds };
    start += seconds + pause;
    return timed;
  });
  const padded = parts.map((_, i) => `[${i}:a]apad=pad_dur=${pause}[p${i}]`).join(';');
  execFileSync('ffmpeg', [...args, '-filter_complex', `${padded};${parts.map((_, i) => `[p${i}]`).join('')}concat=n=${parts.length}:v=0:a=1[a]`, '-map', '[a]', file]);
  return { speech: start, chunks: timeWords(sentences) };
}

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
  const roundups = reels.filter((r) => (r.kind ? r.kind === 'roundup' : r.stories.length >= 3));
  const kind = process.env.REEL_KIND || 'auto';
  let roundup = kind === 'roundup' || (kind === 'auto' && isDue(roundups, { timezone: page.timezone, hours: page.reel.roundup_hours }));
  note(roundup ? 'Making a round-up.' : 'Making a Reel of the biggest stories.');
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
  // Stories that show their actual subject go first; good ones with general pictures wait in case too few do.
  const spares = [];
  const order = roundup ? mixed : [...first, ...stories.filter((s) => !first.includes(s))];
  const queue = order.slice(0, roundup ? 10 : 6).map((story) => ({ story }));
  const length = () => scenes.reduce((t, x) => t + x.seconds, roundup ? 7 : 3);
  while (queue.length || spares.length) {
    if (scenes.length === 4 || (!roundup && length() >= MIN_SECONDS)) break;
    const next = queue.shift() ?? spares.sort((a, b) => b.rich - a.rich).shift();
    const { story } = next;
    const post = next.post ?? await writePost(story, page, gemini);
    if (!post?.ai) continue;
    // One Reel, one story per person: otherwise the same face and subject come twice.
    if (post.people.some((p) => scenes.some((s) => s.post.people.includes(p)))) continue;
    const want = 2;
    const options = { ...gemini, country: story.abroad ? null : page.country, real: post.realSearches, pixabay: process.env.PIXABAY_API_KEY, used };
    const found = next.found ?? await findClips(post.photoSearches, post.headline, { ...options, count: want, frames: clipFrames, dvids: process.env.DVIDS_API_KEY, record: recordStream });
    // The person the story is about comes first; stock photos only fill what is missing.
    if (!next.found && post.people.length) {
      const photos = await findPhotos(post.photoSearches, post.headline, { ...options, people: post.people, count: found.length ? 1 : want });
      const [face] = photos;
      if (face?.person) found.unshift(...photos); else if (!found.length) found.push(...photos);
      found.splice(want);
    }
    if (!found.length) found.push(...await findPhotos(post.photoSearches, post.headline, { ...options, count: want }));
    if (!found.length) continue;
    if (!next.found && found.length < want) {
      const taken = new Set([...used, ...found.map((m) => m.page)]);
      found.push(...await findPhotos(post.photoSearches, post.headline, { ...options, used: taken, count: want - found.length }));
    }
    // One still for a whole story is dull: moving pictures or two photos are better.
    const rich = Number(found.length > 1 || Boolean(found[0].video));
    if (!roundup && !next.found && !(rich && found.some((m) => m.real))) { spares.push({ story, post, found, rich }); continue; }
    const text = spokenText(post.summary, roundup ? 42 : 60);
    const wav = `${out}/s${scenes.length}.wav`;
    const { speech, chunks } = sayTimed(text, wav);
    // Under a minute, always: a story that does not fit is left for the next Reel.
    if (scenes.length >= (roundup ? 3 : 1) && length() + speech > 57) { if (roundup) break; continue; }
    const media = [];
    for (const [i, m] of found.entries()) { used.add(m.page); media.push({ img: await load(m, `${out}/s${scenes.length}${i}.mp4`), credit: m.credit, page: m.page }); }
    scenes.push({
      kind: 'story', wav, speech, lead: 0.35, seconds: speech + 0.75, media, post,
      headline: post.headline, label: story.abroad ? 'World' : TOPIC_LABELS[story.topic] ?? 'United States', source: story.lead.outlet, url: story.lead.url, title: story.lead.title, topic: story.topic, text, chunks, cardFor: 3.6,
    });
    note(`Story ${scenes.length}: ${post.headline} | ${text} | pictures: ${found.map((m) => `${m.real ? 'exact' : 'general'} ${m.page}`).join(', ')}`);
  }
  if (!scenes.length) throw new Error('No story with pictures for a Reel right now.');
  if (scenes.length < 3) roundup = false;

  const date = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: page.timezone });
  const extra = (kind, text) => { const wav = `${out}/${kind}.wav`; const speech = say(text, wav); return { kind, wav, speech, lead: 0.2, seconds: speech + 0.5 }; };
  // The biggest story starts at once: the first second decides whether people keep watching.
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
  const military = scenes.some((s) => s.media.some((m) => m.page.includes('dvidshub.net'))) ? ' The appearance of U.S. Department of Defense visual information does not imply or constitute DoD endorsement.' : '';
  const made = 'Script written with AI from the reports above. Computer voice.' + military;
  const [one] = scenes;
  const caption = roundup
    ? `US news in under a minute, ${date}.\n\n${scenes.map((s, i) => `${i + 1}. ${s.headline}\n${s.source}: ${s.url}`).join('\n\n')}\n\n${pictures}\n\n${made}\n\n#USNews`
    : `${one.headline}\n\n${scenes.map((s) => `${scenes.length > 1 ? `▪️ ${s === one ? '' : `${s.headline}. `}` : ''}${s.post.summary}\nSource: ${s.source}, ${cleanLink(s.url)}`).join('\n\n')}\n\n${pictures}\n\n${made}\n\n${[...new Set([...one.post.hashtags.slice(0, 3), ...scenes.slice(1).flatMap((s) => s.post.hashtags.slice(0, 1)), 'USNews'])].map((t) => `#${t}`).join(' ')}`;
  await writeFile(`${out}/caption.txt`, `${caption}\n`);
  await writeFile(`${out}/stories.json`, JSON.stringify(scenes.map(({ url, title, topic, headline }) => ({ url: cleanLink(url), title, topic, headline }))));
  await writeFile(`${out}/kind.txt`, roundup ? 'roundup' : 'stories');
  await writeFile(`${out}/media.json`, JSON.stringify(scenes.flatMap((s) => s.media.map((m) => m.page))));
  await writeFile(`${out}/script.txt`, `${all.map((s) => s.text ?? s.kind).join('\n\n')}\n`);
  note(`Reel: ${(all.reduce((a, s) => a + s.seconds, 0)).toFixed(1)} seconds`);
  await writeFile(`${out}/log.txt`, `${log.join('\n')}\n`);
}

if (process.argv[1]?.endsWith('reel.mjs')) await main();
