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
const INK = '#0b2545';
const SEA = '#dbe7ee';
const LAND = '#ffffff';
const LINE = '#9fb6c4';
const HOT = '#e4572e';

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
  draw(geoGraticule10(), null, '#c4d6e0', 1.5);
  for (const c of countries) if (c !== country) draw(c, LAND, LINE, 1.5);
  if (usa) for (const s of states) draw(s, state ? LAND : HOT, state ? LINE : '#f0a184', 1.5);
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

export async function renderCard({ headline, story, brand, page = {}, photo = null }) {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const text = `${story.lead.title} . ${headline}`;
  const home = page.country ? countries.find((c) => c.properties.name === page.country) : null;
  const usa = page.country === 'United States of America';
  const state = usa ? findState(text) ?? findState(story.lead.description) : null;
  // On a single-country page the map shows the state in the story, or the whole country.
  const country = state ?? home ?? findCountry(text) ?? findCountry(story.lead.description);

  const head = fit(ctx, headline, W - M * 2, photo ? 4 : 5, photo ? 92 : 112);
  const lead = Math.round(head.size * 1.0);
  const panelTop = H - (lead * head.lines.length + 268);

  if (photo) {
    const img = await loadImage(photo.bytes);
    const k = Math.max(W / img.width, panelTop / img.height);
    const [w, h] = [img.width * k, img.height * k];
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, panelTop);
    ctx.clip();
    ctx.drawImage(img, (W - w) / 2, (panelTop - h) * 0.4, w, h);
    ctx.restore();
    if (state) {
      const r = 118;
      const [x, y] = [W - M - r, 56 + r];
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, r - 7, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(drawMap(r * 2, r * 2, r, { country, state, usa }), x - r, y - r);
      ctx.restore();
    }
    ctx.font = `22px ${BODY}`;
    let credit = `File photo: ${photo.credit}`;
    while (ctx.measureText(credit).width > W - 60) credit = `${credit.slice(0, -2).trimEnd()}…`;
    const cw = ctx.measureText(credit).width + 32;
    ctx.fillStyle = 'rgba(11,37,69,0.78)';
    ctx.fillRect(W - cw, panelTop - 42, cw, 42);
    ctx.fillStyle = '#fff';
    ctx.fillText(credit, W - cw + 16, panelTop - 14);
  } else {
    ctx.drawImage(drawMap(W, panelTop, (panelTop + 110) / 2, { country, state, usa }), 0, 0);
  }

  ctx.fillStyle = INK;
  ctx.fillRect(0, panelTop, W, H - panelTop);
  ctx.textBaseline = 'alphabetic';

  // Page name, top left on the map.
  let size = 44;
  do { ctx.font = `${size}px ${HEAD}`; size -= 2; } while (ctx.measureText(brand).width > W - M * 2 - 56 && size > 22);
  ctx.fillStyle = INK;
  ctx.fillRect(0, 56, ctx.measureText(brand).width + M + 32, 76);
  ctx.fillStyle = '#fff';
  ctx.fillText(brand, M, 109);

  const label = TOPIC_LABELS[story.topic] ?? LABELS[story.lead.group] ?? 'World';
  const place = home && !state ? TOPIC_LABELS[story.topic] ?? displayName(home) : country ? displayName(country) : label;
  ctx.font = `34px ${BODY}`;
  ctx.fillStyle = '#ffb199';
  ctx.fillText(place, M, panelTop + 82);

  ctx.font = `${head.size}px ${HEAD}`;
  ctx.fillStyle = '#fff';
  head.lines.forEach((line, i) => ctx.fillText(line, M, panelTop + 112 + lead * (i + 0.82)));

  ctx.font = `30px ${BODY}`;
  ctx.fillStyle = '#b9cad8';
  const date = new Date(story.lead.time).toLocaleDateString(usa ? 'en-US' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: page.timezone ?? 'UTC' });
  ctx.fillText(`Source: ${story.lead.outlet}`, M, H - 62);
  ctx.textAlign = 'right';
  ctx.fillText(date, W - M, H - 62);
  return canvas.encode('jpeg', 90);
}

const displayName = (c) => ({ 'United States of America': 'United States', 'Dem. Rep. Congo': 'DR Congo', 'S. Sudan': 'South Sudan' })[c.properties.name] ?? c.properties.name;
