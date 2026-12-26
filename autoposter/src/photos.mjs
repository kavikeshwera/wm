// Finds a real, free-to-reuse photo for a story. Only public domain, CC0 and CC BY images are accepted,
// Gemini looks at the candidates before one is used, and the credit is always shown.
const UA = 'WorldMonitor-Autoposter/1.0 (https://github.com/kavikeshwera/wm)';
const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });
const get = async (url, retry = true) => {
  const load = () => fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20_000) });
  let res = await load();
  if (retry && res.status === 429) { await pause(8000); res = await load(); }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
};
const plain = (html) => String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();

// ShareAlike, NonCommercial and NoDerivatives do not fit a cropped image on a Page that may earn money.
export const licenceOk = (name) => /^(cc0\b.*|public domain|pdm?( .*)?|cc by \d\.\d( [a-z-]+)?|pixabay licence)$/i.test(name.trim());

// `licence` is a Commons search filter: "unrestricted" is public domain and CC0, "attribution" is CC BY.
async function commons(query, licence) {
  const url = new URL('https://commons.wikimedia.org/w/api.php');
  url.search = new URLSearchParams({
    action: 'query', format: 'json', generator: 'search', gsrnamespace: '6', gsrlimit: '20', gsrsearch: `${query} filetype:bitmap fileres:>1000 haslicense:${licence}`,
    prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '1600',
  });
  const body = await (await get(url)).json();
  return Object.values(body.query?.pages ?? {}).sort((a, b) => a.index - b.index).map((p) => {
    const i = p.imageinfo?.[0];
    const m = i?.extmetadata ?? {};
    return {
      image: i?.thumburl, small: i?.thumburl?.replace(/\/\d+px-/, '/640px-'), page: i?.descriptionurl, width: i?.width, height: i?.height,
      jpeg: i?.mime === 'image/jpeg', licence: plain(m.LicenseShortName?.value), author: plain(m.Artist?.value), title: p.title,
      restricted: Boolean(plain(m.Restrictions?.value)), year: Number(/\b(19|20)\d\d\b/.exec(plain(m.DateTimeOriginal?.value))?.[0]) || null,
      via: 'Wikimedia Commons',
    };
  });
}

// Openverse limits visitors by address and GitHub's servers share theirs, so it is a bonus source: one refusal ends it for the run.
let openverseOff = false;
async function openverse(query) {
  if (openverseOff) return [];
  const url = new URL('https://api.openverse.org/v1/images/');
  url.search = new URLSearchParams({ q: query, license: 'cc0,pdm,by', category: 'photograph', page_size: '15', mature: 'false' });
  let body;
  try { body = await (await get(url, false)).json(); } catch { openverseOff = true; return []; }
  return (body.results ?? []).map((r) => ({
    image: r.url, small: r.thumbnail, page: r.foreign_landing_url, width: r.width, height: r.height, jpeg: true, title: r.title ?? '',
    licence: r.license === 'by' ? `CC BY ${r.license_version}` : r.license === 'cc0' ? 'CC0' : 'Public domain',
    author: plain(r.creator), restricted: false, year: null, via: r.source === 'flickr' ? 'Flickr' : 'Openverse',
  }));
}

// Needs a free key. Pixabay also hosts AI pictures, which are left out.
async function pixabay(query, key) {
  if (!key) return [];
  const url = new URL('https://pixabay.com/api/');
  url.search = new URLSearchParams({ key, q: query.slice(0, 100), image_type: 'photo', safesearch: 'true', min_width: '1000', per_page: '15' });
  let body;
  // The key is part of the address, so errors must never repeat it.
  try { body = await (await get(url)).json(); } catch { throw new Error('Pixabay did not answer'); }
  return (body.hits ?? []).filter((h) => !h.isAiGenerated && !/\bai[- ]generated\b/i.test(h.tags ?? '')).map((h) => ({
    image: h.largeImageURL, small: h.webformatURL, page: h.pageURL, width: h.imageWidth, height: h.imageHeight, jpeg: true, title: h.tags ?? '',
    licence: 'Pixabay licence', author: plain(h.user), restricted: false, year: null, via: 'Pixabay',
  }));
}

export function usable(p, used) {
  if (!p.image || !p.jpeg || p.restricted || used.has(p.page) || !licenceOk(p.licence)) return false;
  if (p.width < 1000 || p.height < 650 || p.width / p.height < 0.7 || p.width / p.height > 2.4) return false;
  if (/^cc by/i.test(p.licence) && !p.author) return false; // CC BY needs a name to credit.
  return !p.year || p.year >= 2008;
}

const PICK = { type: 'OBJECT', properties: { picks: { type: 'ARRAY', items: { type: 'INTEGER' } }, reason: { type: 'STRING' } }, required: ['picks', 'reason'] };

async function choose(candidates, headline, { key, models, country, kind = 'photo' }) {
  const parts = [{ text: `${kind === 'video' ? 'These are still frames of stock video clips. ' : ''}Choose file ${kind}s for this news headline: ${JSON.stringify(headline)}
Reply with the numbers of up to 3 good photos in picks, best first, or an empty list if none is good. Good means: clearly about the subject, sharp, modern, attractive on a phone.
Reject any photo that has a recognizable person as its subject, shows injury, death or a weapon pointed at people, has a watermark or large text,
is a map, chart, logo, scan, screenshot, illustration or computer-generated picture, shows a different kind of ship, aircraft, vehicle or building than the one in the story, or could make readers believe something false about the story.${country ? `
The story is about ${country}. Read every sign, board, flag, plate and photo title: reject any photo that shows or names a place, airline route or language from another country. Also reject signs whose wording or design is not used there (for example "Arrivals hall" or "Baggage hall" in an American airport). If unsure, reject it.` : ''}` }];
  candidates.forEach((c, i) => parts.push({ text: `Photo ${i + 1}: ${c.title}` }, { inlineData: { mimeType: c.type, data: c.bytes.toString('base64') } }));
  for (const [n, model] of [...models, ...models].entries()) {
    if (n === models.length) await pause(20_000);
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key, 'User-Agent': UA },
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { responseMimeType: 'application/json', responseSchema: PICK } }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const text = body.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? '').join('');
      return JSON.parse(text);
    } catch { /* try the next model */ }
  }
  return { picks: [], reason: 'Gemini could not look at the photos' };
}

export const creditOf = (p) => {
  if (p.via === 'Pixabay') return `${p.author} / Pixabay`;
  const name = p.author.length > 60 ? `${p.author.slice(0, 57)}…` : p.author;
  return [name, /^cc by/i.test(p.licence) ? p.licence : p.licence.replace(/^pdm?.*/i, 'Public domain'), p.via].filter(Boolean).join(' / ');
};

// Returns up to `count` of { bytes, credit, page }. A photo is a bonus: any failure means the map image is used instead.
export async function findPhotos(queries, headline, { key, models, country, pixabay: pixabayKey, count = 1, used = new Set(), log = console.log }) {
  if (!key || !queries?.length) return [];
  try {
    const pool = new Map();
    for (const [n, q] of queries.slice(0, 3).entries()) {
      if (n) await pause(1500);
      const results = await Promise.allSettled([pixabay(q, pixabayKey), commons(q, 'unrestricted'), commons(q, 'attribution'), openverse(q)]);
      results.forEach((r) => { if (r.status === 'rejected') log(`Photo search problem: ${r.reason.message}`); });
      // A few from each source and search, so one bad query cannot fill the shortlist.
      for (const r of results) if (r.status === 'fulfilled') r.value.filter((p) => usable(p, used)).slice(0, 3).forEach((p) => pool.set(p.page, p));
    }
    const shortlist = [];
    for (const p of [...pool.values()].slice(0, 12)) {
      try {
        const res = await get(p.small ?? p.image);
        shortlist.push({ ...p, type: res.headers.get('content-type')?.split(';')[0] ?? 'image/jpeg', bytes: Buffer.from(await res.arrayBuffer()) });
      } catch { /* skip photos that do not load */ }
    }
    if (!shortlist.length) { log(`No free photo found for: ${queries.join(' | ')}`); return []; }
    const { picks, reason } = await choose(shortlist, headline, { key, models, country });
    const chosen = [...new Set(picks)].map((n) => shortlist[n - 1]).filter(Boolean).slice(0, count);
    log(`Photo: ${chosen.map((c) => `${c.title} (${c.licence})`).join(' + ') || 'none'} of ${shortlist.length}. ${reason}`);
    const photos = [];
    for (const c of chosen) {
      try {
        photos.push({ bytes: Buffer.from(await (await get(c.image)).arrayBuffer()), credit: creditOf(c), page: c.page });
      } catch (err) { log(`Photo did not load: ${err.message}`); }
    }
    return photos;
  } catch (err) {
    log(`Photo skipped: ${err.message}`);
    return [];
  }
}

// Moving pictures for Reels, from Pixabay only. Returns { bytes, credit, page } like findPhotos.
export async function findClips(queries, headline, { key, models, country, pixabay: pixabayKey, count = 2, used = new Set(), log = console.log }) {
  if (!key || !pixabayKey || !queries?.length) return [];
  try {
    const pool = new Map();
    for (const q of queries.slice(0, 3)) {
      const url = new URL('https://pixabay.com/api/videos/');
      url.search = new URLSearchParams({ key: pixabayKey, q: q.slice(0, 100), video_type: 'film', safesearch: 'true', per_page: '12' });
      let hits = [];
      try { hits = (await (await get(url)).json()).hits ?? []; } catch { log('Pixabay videos did not answer'); }
      hits.filter((h) => !h.isAiGenerated && !/\bai[- ]generated\b/i.test(h.tags ?? '') && !used.has(h.pageURL)).slice(0, 4).forEach((h) => {
        // The largest file up to 1440 lines: enough for a tall crop without a huge download.
        const file = Object.values(h.videos ?? {}).filter((v) => v.url && Math.min(v.width, v.height) >= 700 && Math.min(v.width, v.height) <= 1440)
          .sort((a, b) => b.height - a.height)[0];
        if (file?.thumbnail) pool.set(h.pageURL, { page: h.pageURL, title: h.tags ?? '', author: plain(h.user), url: file.url, small: file.thumbnail });
      });
    }
    const shortlist = [];
    for (const c of [...pool.values()].slice(0, 10)) {
      try { shortlist.push({ ...c, type: 'image/jpeg', bytes: Buffer.from(await (await get(c.small)).arrayBuffer()) }); } catch { /* skip */ }
    }
    if (!shortlist.length) { log(`No video clip found for: ${queries.join(' | ')}`); return []; }
    const { picks, reason } = await choose(shortlist, headline, { key, models, country, kind: 'video' });
    const chosen = [...new Set(picks)].map((n) => shortlist[n - 1]).filter(Boolean).slice(0, count);
    log(`Clips: ${chosen.map((c) => c.title).join(' + ') || 'none'} of ${shortlist.length}. ${reason}`);
    const clips = [];
    for (const c of chosen) {
      try { clips.push({ video: true, bytes: Buffer.from(await (await get(c.url)).arrayBuffer()), credit: `${c.author} / Pixabay`, page: c.page }); } catch (err) { log(`Clip did not load: ${err.message}`); }
    }
    return clips;
  } catch (err) {
    log(`Clips skipped: ${err.message}`);
    return [];
  }
}
