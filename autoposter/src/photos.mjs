// Finds a real, free-to-reuse photo for a story. Only public domain, CC0 and CC BY images are accepted,
// Gemini looks at the candidates before one is used, and the credit is always shown.
const UA = 'WorldMonitor-Autoposter/1.0 (https://github.com/kavikeshwera/wm)';
const get = async (url) => {
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
};
const plain = (html) => String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();

// ShareAlike, NonCommercial and NoDerivatives do not fit a cropped image on a Page that may earn money.
export const licenceOk = (name) => /^(cc0\b.*|public domain|pdm?( .*)?|cc by \d\.\d( [a-z-]+)?)$/i.test(name.trim());

async function commons(query) {
  const url = new URL('https://commons.wikimedia.org/w/api.php');
  url.search = new URLSearchParams({
    action: 'query', format: 'json', generator: 'search', gsrnamespace: '6', gsrlimit: '20', gsrsearch: `${query} filetype:bitmap`,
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

async function openverse(query) {
  const url = new URL('https://api.openverse.org/v1/images/');
  url.search = new URLSearchParams({ q: query, license: 'cc0,pdm,by', category: 'photograph', page_size: '15', mature: 'false' });
  const body = await (await get(url)).json();
  return (body.results ?? []).map((r) => ({
    image: r.url, small: r.thumbnail, page: r.foreign_landing_url, width: r.width, height: r.height, jpeg: true, title: r.title ?? '',
    licence: r.license === 'by' ? `CC BY ${r.license_version}` : r.license === 'cc0' ? 'CC0' : 'Public domain',
    author: plain(r.creator), restricted: false, year: null, via: r.source === 'flickr' ? 'Flickr' : 'Openverse',
  }));
}

export function usable(p, used) {
  if (!p.image || !p.jpeg || p.restricted || used.has(p.page) || !licenceOk(p.licence)) return false;
  if (p.width < 1000 || p.height < 650 || p.width / p.height < 0.7 || p.width / p.height > 2.4) return false;
  if (/^cc by/i.test(p.licence) && !p.author) return false; // CC BY needs a name to credit.
  return !p.year || p.year >= 2008;
}

const PICK = { type: 'OBJECT', properties: { pick: { type: 'INTEGER' }, reason: { type: 'STRING' } }, required: ['pick', 'reason'] };

async function choose(candidates, headline, { key, models }) {
  const parts = [{ text: `Choose a file photo for this news headline: ${JSON.stringify(headline)}
Reply with the number of the best photo, or 0 if none is good. Good means: clearly about the subject, sharp, modern, attractive on a phone.
Reject any photo that has a recognizable person as its subject, shows injury, death or a weapon pointed at people, has a watermark or large text,
is a map, chart, logo or scan, shows the wrong country, or could make readers believe something false about the story.` }];
  candidates.forEach((c, i) => parts.push({ text: `Photo ${i + 1}: ${c.title}` }, { inlineData: { mimeType: c.type, data: c.bytes.toString('base64') } }));
  for (const model of models) {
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
  return { pick: 0, reason: 'Gemini could not look at the photos' };
}

export const creditOf = (p) => {
  const name = p.author.length > 60 ? `${p.author.slice(0, 57)}…` : p.author;
  return [name, /^cc by/i.test(p.licence) ? p.licence : p.licence.replace(/^pdm?.*/i, 'Public domain'), p.via].filter(Boolean).join(' / ');
};

// Returns { bytes, credit, page } or null. A photo is a bonus: any failure means the map image is used instead.
export async function findPhoto(queries, headline, { key, models, used = new Set(), log = console.log }) {
  if (!key || !queries?.length) return null;
  try {
    const pool = new Map();
    for (const q of queries.slice(0, 3)) {
      const results = await Promise.allSettled([commons(q), openverse(q)]);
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
    if (!shortlist.length) { log(`No free photo found for: ${queries.join(' | ')}`); return null; }
    const { pick, reason } = await choose(shortlist, headline, { key, models });
    const chosen = shortlist[pick - 1];
    log(`Photo: ${chosen ? `${chosen.title} (${chosen.licence})` : 'none'} of ${shortlist.length}. ${reason}`);
    if (!chosen) return null;
    return { bytes: Buffer.from(await (await get(chosen.image)).arrayBuffer()), credit: creditOf(chosen), page: chosen.page };
  } catch (err) {
    log(`Photo skipped: ${err.message}`);
    return null;
  }
}
