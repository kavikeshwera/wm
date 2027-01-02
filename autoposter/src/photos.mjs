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
async function commons(query, licence, titles) {
  const url = new URL('https://commons.wikimedia.org/w/api.php');
  url.search = new URLSearchParams({
    action: 'query', format: 'json',
    ...(titles ? { titles } : { generator: 'search', gsrnamespace: '6', gsrlimit: '20', gsrsearch: `${query} filetype:bitmap fileres:>1000 haslicense:${licence}` }),
    prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '1600',
  });
  const body = await (await get(url)).json();
  return Object.values(body.query?.pages ?? {}).sort((a, b) => a.index - b.index).map((p) => {
    const i = p.imageinfo?.[0];
    const m = i?.extmetadata ?? {};
    return {
      image: i?.thumburl, small: i?.thumburl?.replace(/\/\d+px-/, '/640px-'), page: i?.descriptionurl, width: i?.width, height: i?.height,
      jpeg: i?.mime === 'image/jpeg', licence: plain(m.LicenseShortName?.value), author: plain(m.Artist?.value), title: p.title,
      // "personality" only means a real person is shown, which is fine for news about that public figure.
      restricted: /trademark|insignia|copyright/i.test(plain(m.Restrictions?.value)), person: /personality/i.test(plain(m.Restrictions?.value)), year: Number(/\b(19|20)\d\d\b/.exec(plain(m.DateTimeOriginal?.value))?.[0]) || null,
      via: 'Wikimedia Commons',
    };
  });
}

// The picture at the top of a person's Wikipedia page: surely the right person, and for US officials usually the
// public domain official portrait. Only the file's own licence decides whether it may be used.
async function leadPhoto(name) {
  const url = new URL('https://en.wikipedia.org/w/api.php');
  url.search = new URLSearchParams({ action: 'query', format: 'json', redirects: '1', prop: 'pageimages|pageprops', piprop: 'name', ppprop: 'disambiguation', titles: name });
  const [page] = Object.values((await (await get(url)).json()).query?.pages ?? {});
  if (!page?.pageimage || page.pageprops) return null;
  const [photo] = await commons(null, null, `File:${page.pageimage}`);
  return photo ? { ...photo, title: `Portrait of ${name} from Wikipedia (${photo.title})`, person: true } : null;
}

// Real video from Wikimedia Commons: much of it is public domain footage by NASA, NOAA, the military and other US agencies.
async function commonsVideo(query, licence) {
  const url = new URL('https://commons.wikimedia.org/w/api.php');
  url.search = new URLSearchParams({
    action: 'query', format: 'json', generator: 'search', gsrnamespace: '6', gsrlimit: '12', gsrsearch: `${query} filetype:video haslicense:${licence}`,
    prop: 'videoinfo', viprop: 'url|size|mime|derivatives|extmetadata', viurlwidth: '640',
  });
  const body = await (await get(url)).json();
  return Object.values(body.query?.pages ?? {}).sort((a, b) => a.index - b.index).map((p) => {
    const v = p.videoinfo?.[0];
    const m = v?.extmetadata ?? {};
    const file = (v?.derivatives ?? []).filter((d) => d.src && d.height >= 700 && d.height <= 1100).sort((a, b) => b.height - a.height)[0];
    return {
      url: file?.src, small: v?.thumburl, page: v?.descriptionurl, title: p.title, duration: v?.duration ?? 0, licence: plain(m.LicenseShortName?.value), author: plain(m.Artist?.value),
      year: Number(/\b(19|20)\d\d\b/.exec(plain(m.DateTimeOriginal?.value))?.[0]) || null, via: 'Wikimedia Commons',
    };
  }).filter((c) => c.url && c.small && c.duration >= 4 && c.duration <= 240 && licenceOk(c.licence) && !(/^cc by/i.test(c.licence) && !c.author) && (!c.year || c.year >= 2012));
}

// Real footage by the US military's public media service (dvidshub.net): public domain. Optional, needs a free DVIDS_API_KEY.
async function dvidsVideo(query, key) {
  const url = new URL('https://api.dvidshub.net/search');
  url.search = new URLSearchParams({ q: query, 'type[]': 'video', max_results: '6', sort: 'date', sortdir: 'desc', api_key: key });
  const { results = [] } = await (await get(url)).json();
  return results.filter((v) => v.hls_url && v.thumbnail && (v.duration ?? 60) >= 4 && Date.now() - Date.parse(v.date_published) < 3 * 365 * 86_400_000).map((v) => ({
    hls: v.hls_url, small: String(v.thumbnail).replace(/\/\d+x\d+_q\d+\.jpg$/, '/1000w_q95.jpg'), fallback: v.thumbnail, page: v.url, title: `File: ${v.title ?? ''}. ${String(v.short_description ?? '').slice(0, 200)}`,
    licence: 'Public domain', author: `${v.branch ?? 'US military'} video`, year: new Date(v.date_published).getFullYear(), via: 'DVIDS',
  }));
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

const NOT_A_PHOTO = /\b(website|web site|screenshot|infographic|poster|logo|seal|figure|fig|chart|diagram|graph|map|leaflet|flyer|brochure|slide|cover|stamp|painting|drawing|cartoon|statue)\b/i;

export function usable(p, used) {
  if (p.via === 'Wikimedia Commons' && NOT_A_PHOTO.test(p.title.replace(/[_-]/g, ' '))) return false;
  if (!p.image || !p.jpeg || p.restricted || used.has(p.page) || !licenceOk(p.licence)) return false;
  if (p.width < 1000 || p.height < 650 || p.width / p.height < 0.7 || p.width / p.height > 2.4) return false;
  if (/^cc by/i.test(p.licence) && !p.author) return false; // CC BY needs a name to credit.
  return !p.year || p.year >= 2008;
}

const yearNow = () => new Date().getFullYear();
// Years written in a text, such as "2022" or "NYE2022", but not parts of longer numbers such as file names.
export const yearsIn = (text) => [...String(text ?? '').matchAll(/(?<!\d)((?:19|20)\d\d)(?!\d)/g)].map((m) => Number(m[1]));
// Only the current year may appear, unless the story itself names another one.
export function wrongYear(text, headline, now = yearNow()) {
  const allowed = new Set([now, ...yearsIn(headline)]);
  return yearsIn(text).some((y) => !allowed.has(y));
}
// Yearly events look alike, so an old photo passes for this year's.
export const isDated = (headline) => yearsIn(headline).length > 0
  || /\b(new year|christmas|thanksgiving|halloween|independence day|fourth of july|4th of july|parade|countdown|super bowl|world series|olympic\w*|election day|inauguration|black friday|anniversary|festival|marathon|awards?|oscars?|grammys?|emmys?)\b/i.test(headline);
// For a yearly event, a photo known to be older, or from an album whose date we cannot see, is out.
export const rightTime = (p, headline) => !wrongYear(p.title, headline)
  && !(p.via && PROMO.test(p.title.replace(/[_-]/g, ' ')))
  && !oldDisaster(p, headline)
  && (!isDated(headline) || (p.year ? p.year >= yearNow() : p.via === 'Pixabay'));

// A neutral news page does not run anybody's promotion.
const PROMO = /\b(is back|maga|campaign (ad|video|rally)|promise[sd]? (made|kept)|make america|rally|trailer|promo|advert\w*|recruit\w*|weekly address|greatest hits)\b/i;

// Archives hold past disasters. In a story about a new one they would pass for it, so they are left out by title.
const DISASTER = /\b(flood\w*|storms?|wildfires?|blaze|fires?(?! (truck|engine|department|station|dept))|crash\w*|explo\w*|blast|riots?|protest\w*|tornado\w*|hurricane\w*|earthquakes?|derail\w*|wreck\w*|damage\w*|aftermath|collaps\w*|landslides?|avalanches?|snowstorm|blizzards?)\b/i;
export const oldDisaster = (p, headline) => p.via !== 'Pixabay' && Boolean(p.via) && DISASTER.test(headline) && DISASTER.test(p.title);

async function askGemini(parts, schema, { key, models }) {
  for (const [n, model] of [...models, ...models].entries()) {
    if (n === models.length) await pause(20_000);
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key, 'User-Agent': UA },
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { responseMimeType: 'application/json', responseSchema: schema } }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const text = body.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? '').join('');
      return JSON.parse(text);
    } catch { /* try the next model */ }
  }
  return null;
}

const SEEN = { type: 'OBJECT', properties: { text: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['text'] };

// Second look at the full-size picture: every readable word is listed and the code, not the model, judges the years.
export async function showsWrongYear(images, headline, gemini) {
  const parts = [{ text: 'List every piece of text and every number that can be read in these pictures: signs, screens, banners, glasses, balloons, lights, clothes, plates, watermarks. Look closely for years such as 2022, also when shaped from lights, fireworks or balloons, or partly hidden. Copy them exactly. Empty list if there is none.' }];
  images.forEach((b) => parts.push({ inlineData: { mimeType: 'image/jpeg', data: b.toString('base64') } }));
  const seen = await askGemini(parts, SEEN, gemini);
  if (!seen) return 'the year check did not answer'; // Not checked means not used.
  const text = seen.text.join(' | ');
  // "20 22" and "2 0 2 2" are years on separate signs or balloons.
  return wrongYear(text, headline) || wrongYear(text.replace(/(?<=\b\d{1,2})[\s|]+(?=\d{1,2}\b)/g, ''), headline) ? `it shows "${text.slice(0, 120)}"` : null;
}

const PICK = { type: 'OBJECT', properties: { picks: { type: 'ARRAY', items: { type: 'INTEGER' } }, exact: { type: 'ARRAY', items: { type: 'INTEGER' } }, reason: { type: 'STRING' } }, required: ['picks', 'exact', 'reason'] };

async function choose(candidates, headline, { key, models, country, kind = 'photo', person }) {
  const parts = [{ text: `${kind === 'video' ? 'These are still frames of video clips. ' : ''}Choose file ${kind}s for this news headline: ${JSON.stringify(headline)}
Reply with the numbers of up to 3 good photos in picks, best first, or an empty list if none is good. In exact, list those of your picks that show the very place, team, agency, company, product or event named in the headline, not just something of its kind. Good means: clearly about the subject, sharp, modern, attractive on a phone.
${person ? `The photo must be a clear, respectful picture of ${person}, and the title given with it must say so. Reject group photos where it is unclear who is who, old or unflattering pictures, and photos with other people in focus. Reject any photo that` : 'Reject any photo that has a recognizable person as its subject,'} shows injury, death or a weapon pointed at people, has a watermark or large text, is a screenshot, infographic, document or logo, is a campaign, party or government promotion video or ad, is black and white,
is a map, chart, logo, scan, screenshot, illustration or computer-generated picture, shows a different kind of ship, aircraft, vehicle or building than the one in the story, or could make readers believe something false about the story.
Every picture is labelled as a file photo, so a real picture of the same place, stadium, building, agency, company or product is good even when it does not show the event itself or its weather. Prefer such real, specific pictures (titles starting with File:) over generic stock.
Never let a similar event or place stand in for the real one: for a flood, fire, crash, storm, explosion, protest or game, reject pictures of any other flood, fire, crash, storm, explosion, protest or game, wherever it was. Show the actual place, team, agency or company instead. In military stories, troops and equipment must belong to a country the story is about.
Today is ${new Date().toISOString().slice(0, 10)}. Reject any photo that shows a year other than ${yearNow()}, or that is clearly from an earlier edition of a yearly event.${country ? `
The story is about ${country}. Read every sign, board, flag, plate and photo title: reject any photo that shows or names a place, airline route or language from another country. Also reject signs whose wording or design is not used there (for example "Arrivals hall" or "Baggage hall" in an American airport). If unsure, reject it.` : ''}` }];
  candidates.forEach((c, i) => parts.push({ text: `Photo ${i + 1}: ${c.title}` }, { inlineData: { mimeType: c.type, data: c.bytes.toString('base64') } }));
  return await askGemini(parts, PICK, { key, models }) ?? { picks: [], reason: 'Gemini could not look at the photos' };
}

export const creditOf = (p) => {
  if (p.via === 'Pixabay') return `${p.author} / Pixabay`;
  const name = p.author.length > 60 ? `${p.author.slice(0, 57)}…` : p.author;
  return [name, /^cc by/i.test(p.licence) ? p.licence : p.licence.replace(/^pdm?.*/i, 'Public domain'), p.via].filter(Boolean).join(' / ');
};

// A real photo of the public figure in the story, such as an official portrait. The file name must carry the full name.
async function findPerson(name, headline, { key, models, used, log }) {
  const words = name.toLowerCase().normalize('NFKD').replace(/[^a-z\s-]/g, '').split(/\s+/).filter((w) => w.length > 1);
  if (words.length < 2) return null;
  const pool = [];
  const none = new Set(); // A portrait may come back: the same person is often in the news for days.
  let seen = 0;
  try {
    const lead = await leadPhoto(name);
    if (lead) seen++;
    if (lead && usable(lead, none)) pool.push(lead);
    else if (lead) log(`Wikipedia photo of ${name} not usable: ${lead.licence}, ${lead.width}x${lead.height}`);
  } catch (err) { log(`Wikipedia did not answer: ${err.message}`); }
  for (const licence of ['unrestricted', 'attribution']) {
    try {
      const found = await commons(`intitle:"${name}"`, licence);
      seen += found.length;
      pool.push(...found.filter((p) => {
        const title = p.title.toLowerCase().normalize('NFKD');
        return title.includes(words[0]) && title.includes(words.at(-1)) && usable(p, none) && (!p.year || p.year >= yearNow() - 8);
      }).sort((a, b) => Number(used.has(a.page)) - Number(used.has(b.page)) || (b.year ?? 0) - (a.year ?? 0)).slice(0, 4));
    } catch (err) { log(`Commons did not answer: ${err.message}`); }
  }
  const shortlist = [];
  for (const p of pool) {
    try { shortlist.push({ ...p, type: 'image/jpeg', bytes: Buffer.from(await (await get(p.small ?? p.image)).arrayBuffer()) }); } catch { /* skip */ }
  }
  if (!shortlist.length) { log(`No free photo of ${name} (${seen} seen)`); return null; }
  const { picks, reason } = await choose(shortlist, headline, { key, models, person: name });
  for (const c of picks.map((n) => shortlist[n - 1]).filter(Boolean)) {
    const bytes = Buffer.from(await (await get(c.image)).arrayBuffer());
    const problem = await showsWrongYear([bytes], headline, { key, models });
    if (problem) { log(`Photo rejected, ${problem}: ${c.page}`); continue; }
    log(`Photo of ${name}: ${c.title} (${c.licence}) of ${shortlist.length}`);
    return { bytes, credit: creditOf(c), page: c.page, person: true, real: true };
  }
  log(`No fitting photo of ${name}: ${reason}`);
  return null;
}

// Returns up to `count` of { bytes, credit, page }. A photo is a bonus: any failure means the map image is used instead.
export async function findPhotos(queries, headline, { key, models, country, people = [], real = [], pixabay: pixabayKey, count = 1, used = new Set(), log = console.log }) {
  if (!key || !queries?.length) return [];
  const photos = [];
  for (const name of people.slice(0, 2)) {
    if (photos.length >= count) break;
    try { const p = await findPerson(name, headline, { key, models, used, log }); if (p) photos.push(p); } catch (err) { log(`Photo of ${name} skipped: ${err.message}`); }
  }
  if (photos.length >= count) return photos;
  try {
    const pool = new Map();
    if (real.length) log(`Archive searches: ${real.join(' | ')}`);
    for (const q of real.slice(0, 3)) {
      try { (await pixabay(q, pixabayKey)).filter((p) => usable(p, used) && rightTime(p, headline)).slice(0, 3).forEach((p) => pool.set(p.page, p)); } catch (err) { log(`Photo search problem: ${err.message}`); }
      for (const licence of ['unrestricted', 'attribution']) {
        try { (await commons(q, licence)).filter((p) => !p.person && usable(p, used) && rightTime(p, headline)).slice(0, 2).forEach((p) => pool.set(p.page, p)); } catch (err) { log(`Photo search problem: ${err.message}`); }
      }
    }
    for (const [n, q] of queries.slice(0, 3).entries()) {
      if (n) await pause(1500);
      const results = await Promise.allSettled([pixabay(q, pixabayKey), commons(q, 'unrestricted'), commons(q, 'attribution'), openverse(q)]);
      results.forEach((r) => { if (r.status === 'rejected') log(`Photo search problem: ${r.reason.message}`); });
      // A few from each source and search, so one bad query cannot fill the shortlist.
      for (const r of results) if (r.status === 'fulfilled') r.value.filter((p) => !p.person && usable(p, used) && rightTime(p, headline)).slice(0, 3).forEach((p) => pool.set(p.page, p));
    }
    const shortlist = [];
    for (const p of [...pool.values()].slice(0, 16)) {
      try {
        const res = await get(p.small ?? p.image);
        shortlist.push({ ...p, type: res.headers.get('content-type')?.split(';')[0] ?? 'image/jpeg', bytes: Buffer.from(await res.arrayBuffer()) });
      } catch { /* skip photos that do not load */ }
    }
    if (!shortlist.length) { log(`No free photo found for: ${queries.join(' | ')}`); return photos; }
    const { picks, exact = [], reason } = await choose(shortlist, headline, { key, models, country });
    exact.forEach((n) => { if (shortlist[n - 1]) shortlist[n - 1].exact = true; });
    const chosen = [...new Set(picks)].map((n) => shortlist[n - 1]).filter(Boolean);
    log(`Photo: ${chosen.map((c) => `${c.title} (${c.licence})`).join(' + ') || 'none'} of ${shortlist.length}. ${reason}`);
    for (const c of chosen) {
      if (photos.length >= count) break;
      try {
        const bytes = Buffer.from(await (await get(c.image)).arrayBuffer());
        const problem = await showsWrongYear([bytes], headline, { key, models });
        if (problem) { log(`Photo rejected, ${problem}: ${c.page}`); continue; }
        photos.push({ bytes, credit: creditOf(c), page: c.page, real: Boolean(c.exact) });
      } catch (err) { log(`Photo did not load: ${err.message}`); }
    }
    return photos;
  } catch (err) {
    log(`Photo skipped: ${err.message}`);
    return photos;
  }
}

// Moving pictures for Reels: real footage from Wikimedia Commons first, then Pixabay. Returns { bytes, credit, page } like findPhotos.
export async function findClips(queries, headline, { key, models, country, real: named = [], pixabay: pixabayKey, count = 2, used = new Set(), frames, dvids, record, log = console.log }) {
  if (!key || !pixabayKey || !queries?.length) return [];
  try {
    const pool = new Map();
    for (const q of [...named.slice(0, 2), ...queries.slice(0, 2)]) {
      const url = new URL('https://pixabay.com/api/videos/');
      url.search = new URLSearchParams({ key: pixabayKey, q: q.slice(0, 100), video_type: 'film', safesearch: 'true', per_page: '12' });
      let hits = [];
      try { hits = (await (await get(url)).json()).hits ?? []; } catch { log('Pixabay videos did not answer'); }
      hits.filter((h) => !h.isAiGenerated && !/\bai[- ]generated\b/i.test(h.tags ?? '') && !used.has(h.pageURL) && !wrongYear(h.tags, headline)).slice(0, 4).forEach((h) => {
        // The largest file up to 1440 lines: enough for a tall crop without a huge download.
        const file = Object.values(h.videos ?? {}).filter((v) => v.url && Math.min(v.width, v.height) >= 700 && Math.min(v.width, v.height) <= 1440)
          .sort((a, b) => b.height - a.height)[0];
        if (file?.thumbnail) pool.set(h.pageURL, { page: h.pageURL, title: h.tags ?? '', author: plain(h.user), url: file.url, small: file.thumbnail });
      });
    }
    const real = new Map();
    for (const q of [...named.slice(0, 3), ...queries.slice(0, 2)]) {
      for (const licence of ['unrestricted', 'attribution']) {
        try {
          (await commonsVideo(q, licence)).filter((c) => !used.has(c.page) && rightTime(c, headline)).slice(0, 2).forEach((c) => real.set(c.page, c));
        } catch (err) { log(`Commons video search problem: ${err.message}`); }
      }
    }
    if (dvids && record) {
      for (const q of named.slice(0, 3)) {
        try { (await dvidsVideo(q, dvids)).filter((c) => !used.has(c.page) && rightTime(c, headline)).slice(0, 2).forEach((c) => real.set(c.page, c)); } catch (err) { log(`DVIDS search problem: ${err.message.split(dvids).join('***')}`); }
      }
    }
    const shortlist = [];
    for (const c of [...[...real.values()].slice(0, 7), ...[...pool.values()].slice(0, 9)]) {
      try {
        const still = await get(c.small).catch((err) => { if (c.fallback) return get(c.fallback); throw err; });
        shortlist.push({ ...c, type: 'image/jpeg', bytes: Buffer.from(await still.arrayBuffer()) });
      } catch { /* skip */ }
    }
    if (!shortlist.length) { log(`No video clip found for: ${queries.join(' | ')}`); return []; }
    const { picks, exact = [], reason } = await choose(shortlist, headline, { key, models, country, kind: 'video' });
    exact.forEach((n) => { if (shortlist[n - 1]) shortlist[n - 1].exact = true; });
    const chosen = [...new Set(picks)].map((n) => shortlist[n - 1]).filter(Boolean);
    log(`Clips: ${chosen.map((c) => c.title).join(' + ') || 'none'} of ${shortlist.length}. ${reason}`);
    const clips = [];
    for (const c of chosen) {
      if (clips.length >= count) break;
      try {
        const bytes = c.hls ? await record(c.hls) : Buffer.from(await (await get(c.url)).arrayBuffer());
        const problem = await showsWrongYear(frames ? await frames(bytes) : [c.bytes], headline, { key, models });
        if (problem) { log(`Clip rejected, ${problem}: ${c.page}`); continue; }
        clips.push({ video: true, bytes, credit: c.via ? creditOf(c) : `${c.author} / Pixabay`, page: c.page, real: Boolean(c.exact) });
      } catch (err) { log(`Clip did not load: ${err.message}`); }
    }
    return clips;
  } catch (err) {
    log(`Clips skipped: ${err.message}`);
    return [];
  }
}
