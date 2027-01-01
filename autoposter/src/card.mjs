// Draws the 1080x1350 post image: a locator map of the country in the story plus the headline.
// When a free-licensed photo is available it fills the top, with the map as a small inset.
import { createRequire } from 'node:module';
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';
import { geoArea, geoCentroid, geoDistance, geoGraticule10, geoOrthographic, geoPath } from 'd3-geo';
import { countries, findCountry, findState, states } from './places.mjs';
import { TOPIC_LABELS } from './topics.mjs';

const require = createRequire(import.meta.url);
const font = (pkg, file, family) => {
  if (!GlobalFonts.registerFromPath(require.resolve(`@fontsource/${pkg}/files/${file}.woff2`), family)) throw new Error(`Font missing: ${file}`);
};
font('barlow-condensed', 'barlow-condensed-latin-700-normal', 'Head');
font('barlow-condensed', 'barlow-condensed-latin-ext-700-normal', 'HeadExt');
font('barlow', 'barlow-latin-600-normal', 'Body');
font('barlow', 'barlow-latin-ext-600-normal', 'BodyExt');
font('noto-sans-sinhala', 'noto-sans-sinhala-sinhala-700-normal', 'Sinhala');
export const HEAD = 'Head, HeadExt, Sinhala';
export const BODY = 'Body, BodyExt, Sinhala';

// Shown when no country is found. Regional feeds also carry world stories, so they stay "World".
const LABELS = { finance: 'Business', tech: 'Technology', energy: 'Energy' };
const W = 1080;
const H = 1350;
const M = 72;
export const INK = '#0c0d10';
export const HOT = '#ffd21f';
const SEA = '#16181d';
const LAND = '#2b2f37';
const LINE = '#4a505b';

export function wrap(ctx, text, width) {
  const lines = [''];
  for (const word of text.split(/\s+/)) {
    const next = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if (lines.at(-1) && ctx.measureText(next).width > width) lines.push(word); else lines[lines.length - 1] = next;
  }
  return lines;
}

function fit(ctx, text, width, maxLines, largest = 112) {
  for (let size = largest; size >= 56; size -= 4) {
    ctx.font = `${size}px ${HEAD}`;
    const lines = wrap(ctx, text, width);
    if (lines.length <= maxLines && lines.every((l) => ctx.measureText(l).width <= width)) return { size, lines };
  }
  const lines = wrap(ctx, text, width).slice(0, maxLines);
  while (ctx.measureText(`${lines.at(-1)}…`).width > width) lines[maxLines - 1] = lines.at(-1).slice(0, -1).trimEnd();
  lines[maxLines - 1] += '…';
  return { size: 56, lines };
}

// Largest polygon only, so France is not centred between Paris and French Guiana.
function mainland(country) {
  if (country.geometry.type !== 'MultiPolygon') return country;
  const polys = country.geometry.coordinates.map((coordinates) => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates } }));
  return polys.reduce((a, b) => (geoArea(b) > geoArea(a) ? b : a));
}

function drawMap(w, h, cy, { country, state, usa }) {
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = SEA;
  ctx.fillRect(0, 0, w, h);
  const projection = geoOrthographic().clipAngle(90).precision(0.3);
  if (country) {
    const main = mainland(country);
    const c = geoCentroid(main);
    let reach = 0;
    const rings = main.geometry.type === 'Polygon' ? main.geometry.coordinates : main.geometry.coordinates.flat();
    for (const p of rings[0]) reach = Math.max(reach, geoDistance(c, p));
    const scale = Math.min(3400, Math.max(w * 0.44, (cy * 0.62) / Math.sin(Math.min(reach, 1.3))));
    projection.rotate([-c[0], -c[1]]).scale(scale).translate([w / 2, cy]);
  } else {
    projection.rotate([-60, -18]).scale(w * 0.48).translate([w / 2, cy + w / 12]);
  }
  const path = geoPath(projection, ctx);
  const draw = (obj, fill, stroke, width) => {
    ctx.beginPath();
    path(obj);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke(); }
  };
  draw(geoGraticule10(), null, '#21242b', 1.5);
  for (const c of countries) if (c !== country) draw(c, LAND, LINE, 1.5);
  if (usa) for (const s of states) draw(s, state ? LAND : HOT, state ? LINE : '#b8930a', 1.5);
  if (country) {
    if (state || !usa) draw(country, HOT, HOT, 3);
    if (geoArea(country) < 0.0004) {
      const [x, y] = projection(geoCentroid(country));
      ctx.beginPath();
      ctx.arc(x, y, w > 400 ? 70 : 34, 0, Math.PI * 2);
      ctx.strokeStyle = HOT;
      ctx.lineWidth = 8;
      ctx.stroke();
    }
  }
  return canvas;
}

// Darkens the lower part of a photo just enough for white text, and leaves the rest of the picture alone.
export function fade(ctx, w, top, bottom) {
  const g = ctx.createLinearGradient(0, top, 0, bottom);
  [[0, 0], [0.35, 0.38], [0.65, 0.72], [1, 0.88]].forEach(([at, a]) => g.addColorStop(at, `rgba(8,9,12,${a})`));
  ctx.fillStyle = g;
  ctx.fillRect(0, top, w, bottom - top);
}

export function chip(ctx, text, x, y, size) {
  ctx.font = `${size}px ${HEAD}`;
  const w = ctx.measureText(text).width + size;
  ctx.fillStyle = HOT;
  ctx.fillRect(x, y, w, size * 1.5);
  ctx.fillStyle = INK;
  ctx.fillText(text, x + size / 2, y + size * 1.1);
}

// The Page's name as a small mark: the number in a yellow box, the rest in white beside it.
export function mark(ctx, brand, x, y, size) {
  const [first, ...rest] = brand.split(' ');
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `${size}px ${HEAD}`;
  const box = ctx.measureText(first).width + size * 0.5;
  ctx.fillStyle = HOT;
  ctx.fillRect(x, y, box, size * 1.3);
  ctx.fillStyle = INK;
  ctx.fillText(first, x + size * 0.25, y + size);
  ctx.fillStyle = '#fff';
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = size * 0.35;
  ctx.fillText(rest.join(' '), x + box + size * 0.28, y + size);
  ctx.restore();
}

// The layout big news Pages use: one photo edge to edge, a dark fade, and the headline on top of it.
async function photoCard(canvas, ctx, { headline, story, brand, page, photo, country, state, home, usa }) {
  const img = await loadImage(photo.bytes);
  const k = Math.max(W / img.width, H / img.height) * (photo.zoom ?? 1);
  ctx.drawImage(img, (W - img.width * k) / 2, (H - img.height * k) / 2, img.width * k, img.height * k);
  const head = fit(ctx, headline, W - M * 2 - 34, 4, 92);
  const top = H - 112 - head.size * 1.04 * head.lines.length;
  fade(ctx, W, top - 260, H);
  ctx.textBaseline = 'alphabetic';
  mark(ctx, brand, M, 60, 46);

  const label = story.label ? story.label : home && !state ? TOPIC_LABELS[story.topic] ?? displayName(home) : country ? displayName(country) : LABELS[story.lead.group] ?? 'World';
  chip(ctx, label, M, top - 74, 34);
  ctx.fillStyle = HOT;
  ctx.fillRect(M, top + 6, 10, head.size * 1.04 * head.lines.length - 6);
  ctx.font = `${head.size}px ${HEAD}`;
  ctx.fillStyle = '#fff';
  head.lines.forEach((line, i) => ctx.fillText(line, M + 34, top + head.size * 1.04 * (i + 0.86)));

  ctx.font = `28px ${BODY}`;
  const date = new Date(story.lead.time).toLocaleDateString(usa ? 'en-US' : 'en-GB', { month: 'short', day: 'numeric', timeZone: page.timezone ?? 'UTC' });
  const source = story.lead.group === 'request' ? `Source: ${story.lead.outlet}` : `${story.lead.outlet}, ${date}`;
  ctx.fillText(source, M, H - 48);
  const left = M + ctx.measureText(source).width + 40;
  ctx.font = `20px ${BODY}`;
  ctx.fillStyle = '#c9ccd2';
  let credit = `${photo.label ?? 'File photo'}: ${photo.credit}`;
  while (ctx.measureText(credit).width > W - 40 - left) credit = `${credit.slice(0, -2).trimEnd()}…`;
  ctx.textAlign = 'right';
  ctx.fillText(credit, W - 40, H - 48);
  return canvas.encode('jpeg', 90);
}

export async function renderCard({ headline, story, brand, page = {}, photo = null }) {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const text = `${story.lead.title} . ${headline}`;
  const home = page.country ? countries.find((c) => c.properties.name === page.country) : null;
  const usa = page.country === 'United States of America';
  const state = usa ? findState(text) ?? findState(story.lead.description) : null;
  // On a single-country page the map shows the state in the story, or the whole country.
  const country = state ?? home ?? findCountry(text) ?? findCountry(story.lead.description);

  if (photo) return photoCard(canvas, ctx, { headline, story, brand, page, photo, country, state, home, usa });

  const head = fit(ctx, headline, W - M * 2, 5);
  const lead = Math.round(head.size * 1.0);
  const panelTop = H - (lead * head.lines.length + 268);

  ctx.drawImage(drawMap(W, panelTop, (panelTop + 110) / 2, { country, state, usa }), 0, 0);

  ctx.fillStyle = INK;
  ctx.fillRect(0, panelTop, W, H - panelTop);
  ctx.textBaseline = 'alphabetic';

  const g = ctx.createLinearGradient(0, 0, 0, 260);
  g.addColorStop(0, 'rgba(12,13,16,0.95)');
  g.addColorStop(0.5, 'rgba(12,13,16,0.85)');
  g.addColorStop(1, 'rgba(12,13,16,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, 260);
  mark(ctx, brand, M, 60, 46);

  const label = TOPIC_LABELS[story.topic] ?? LABELS[story.lead.group] ?? 'World';
  const place = home && !state ? TOPIC_LABELS[story.topic] ?? displayName(home) : country ? displayName(country) : label;
  ctx.font = `34px ${BODY}`;
  ctx.fillStyle = HOT;
  ctx.fillText(place, M, panelTop + 82);

  ctx.font = `${head.size}px ${HEAD}`;
  ctx.fillStyle = '#fff';
  head.lines.forEach((line, i) => ctx.fillText(line, M, panelTop + 112 + lead * (i + 0.82)));

  ctx.font = `30px ${BODY}`;
  ctx.fillStyle = '#c9ccd2';
  const date = new Date(story.lead.time).toLocaleDateString(usa ? 'en-US' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: page.timezone ?? 'UTC' });
  ctx.fillText(`Source: ${story.lead.outlet}`, M, H - 62);
  ctx.textAlign = 'right';
  ctx.fillText(date, W - M, H - 62);
  return canvas.encode('jpeg', 90);
}

const displayName = (c) => ({ 'United States of America': 'United States', 'Dem. Rep. Congo': 'DR Congo', 'S. Sudan': 'South Sudan' })[c.properties.name] ?? c.properties.name;
