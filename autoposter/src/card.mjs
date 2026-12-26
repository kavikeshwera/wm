// Draws the 1080x1350 post image: a locator map of the country in the story plus the headline.
// No publisher photos are used, so there is nothing to license.
import { createRequire } from 'node:module';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { geoArea, geoCentroid, geoDistance, geoGraticule10, geoOrthographic, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';

const require = createRequire(import.meta.url);
const font = (pkg, file, family) => {
  if (!GlobalFonts.registerFromPath(require.resolve(`@fontsource/${pkg}/files/${file}.woff2`), family)) throw new Error(`Font missing: ${file}`);
};
font('barlow-condensed', 'barlow-condensed-latin-700-normal', 'Head');
font('barlow-condensed', 'barlow-condensed-latin-ext-700-normal', 'HeadExt');
font('barlow', 'barlow-latin-600-normal', 'Body');
font('barlow', 'barlow-latin-ext-600-normal', 'BodyExt');
font('noto-sans-sinhala', 'noto-sans-sinhala-sinhala-700-normal', 'Sinhala');
const HEAD = 'Head, HeadExt, Sinhala';
const BODY = 'Body, BodyExt, Sinhala';

const atlas = require('world-atlas/countries-50m.json');
const countries = feature(atlas, atlas.objects.countries).features;

// Names and demonyms headlines use, mapped to the atlas name. Order does not matter; earliest mention wins.
const ALIASES = {
  'United States of America': 'United States|U\\.S\\.|US|USA|America|American|Americans|Washington|White House|Pentagon|Trump|Texas|California|Florida|New York',
  'United Kingdom': 'United Kingdom|UK|U\\.K\\.|Britain|British|London|England|English|Scotland|Scottish|Wales',
  China: 'China|Chinese|Beijing|Shanghai|Hong Kong', Russia: 'Russia|Russian|Russians|Moscow|Kremlin|Putin',
  Ukraine: 'Ukraine|Ukrainian|Ukrainians|Kyiv|Zelensky|Zelenskyy|Kharkiv|Odesa', Israel: 'Israel|Israeli|Israelis|Netanyahu|Tel Aviv',
  Palestine: 'Palestine|Palestinian|Palestinians|Gaza|West Bank|Hamas', Iran: 'Iran|Iranian|Iranians|Tehran',
  Iraq: 'Iraq|Iraqi|Baghdad', Syria: 'Syria|Syrian|Syrians|Damascus', Lebanon: 'Lebanon|Lebanese|Beirut|Hezbollah',
  Yemen: 'Yemen|Yemeni|Houthi|Houthis|Sanaa', 'Saudi Arabia': 'Saudi Arabia|Saudi|Riyadh', 'United Arab Emirates': 'United Arab Emirates|UAE|Emirati|Dubai|Abu Dhabi',
  Turkey: 'Turkey|Türkiye|Turkish|Ankara|Istanbul|Erdogan|Erdoğan', Egypt: 'Egypt|Egyptian|Cairo', India: 'India|Indian|Indians|Delhi|Mumbai|Modi',
  Pakistan: 'Pakistan|Pakistani|Islamabad|Karachi|Lahore', Bangladesh: 'Bangladesh|Bangladeshi|Dhaka', 'Sri Lanka': 'Sri Lanka|Sri Lankan|Colombo',
  Nepal: 'Nepal|Nepali|Kathmandu', Afghanistan: 'Afghanistan|Afghan|Afghans|Kabul|Taliban', Myanmar: 'Myanmar|Burma|Yangon', Thailand: 'Thailand|Thai|Bangkok',
  Vietnam: 'Vietnam|Vietnamese|Hanoi', Philippines: 'Philippines|Philippine|Filipino|Manila', Indonesia: 'Indonesia|Indonesian|Jakarta|Bali',
  Malaysia: 'Malaysia|Malaysian', Singapore: 'Singapore|Singaporean', Japan: 'Japan|Japanese|Tokyo', 'South Korea': 'South Korea|South Korean|Seoul',
  'North Korea': 'North Korea|North Korean|Pyongyang|Kim Jong Un', Taiwan: 'Taiwan|Taiwanese|Taipei', Australia: 'Australia|Australian|Australians|Sydney|Melbourne|Canberra',
  'New Zealand': 'New Zealand|Auckland', France: 'France|French|Paris|Macron', Germany: 'Germany|German|Germans|Berlin', Italy: 'Italy|Italian|Rome',
  Spain: 'Spain|Spanish|Madrid|Barcelona', Poland: 'Poland|Polish|Warsaw', Greece: 'Greece|Greek|Athens', Switzerland: 'Switzerland|Swiss|Geneva',
  Netherlands: 'Netherlands|Dutch|Amsterdam', Sweden: 'Sweden|Swedish|Stockholm', Denmark: 'Denmark|Danish|Copenhagen', Greenland: 'Greenland',
  Norway: 'Norway|Norwegian|Oslo', Hungary: 'Hungary|Hungarian|Budapest', Romania: 'Romania|Romanian', Serbia: 'Serbia|Serbian|Belgrade',
  Canada: 'Canada|Canadian|Canadians|Ottawa|Toronto', Mexico: 'Mexico|Mexican', Cuba: 'Cuba|Cuban|Havana', Haiti: 'Haiti|Haitian',
  Venezuela: 'Venezuela|Venezuelan|Caracas|Maduro', Colombia: 'Colombia|Colombian|Bogota', Brazil: 'Brazil|Brazilian|Lula', Argentina: 'Argentina|Argentine|Milei',
  Chile: 'Chile|Chilean', Peru: 'Peru|Peruvian', Nigeria: 'Nigeria|Nigerian|Abuja|Lagos', Kenya: 'Kenya|Kenyan|Nairobi', Ethiopia: 'Ethiopia|Ethiopian',
  Somalia: 'Somalia|Somali|Mogadishu', Sudan: 'Sudan|Sudanese|Khartoum|Darfur', 'S. Sudan': 'South Sudan|South Sudanese', 'South Africa': 'South Africa|South African',
  'Dem. Rep. Congo': 'DR Congo|DRC|Congo|Congolese|Kinshasa', Uganda: 'Uganda|Ugandan', Libya: 'Libya|Libyan',
  // Georgia and Jordan are also a US state and a common surname, so only unambiguous words count.
  Georgia: 'Georgian|Tbilisi', Jordan: 'Jordanian|Amman',
  Mali: 'Mali|Malian', Niger: 'Niger',
};
const patterns = countries.map((c) => {
  const name = c.properties.name;
  const alt = ALIASES[name] ?? name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return { country: c, re: new RegExp(`(?<![\\p{L}\\p{N}])(?:${alt})(?![\\p{L}\\p{N}])`, 'u') };
});

export function findCountry(text) {
  let best = null;
  for (const { country, re } of patterns) {
    const m = re.exec(text);
    // On a tie the longer match wins, so "South Sudan" beats "Sudan".
    if (m && (!best || m.index < best.index || (m.index === best.index && m[0].length > best.len))) best = { country, index: m.index, len: m[0].length };
  }
  return best?.country ?? null;
}

const LABELS = {
  politics: 'World', europe: 'Europe', middleeast: 'Middle East', asia: 'Asia', africa: 'Africa', latam: 'Latin America',
  finance: 'Business', tech: 'Technology', crisis: 'World', gov: 'World', us: 'United States', energy: 'Energy',
};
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

function fit(ctx, text, width, maxLines) {
  for (let size = 112; size >= 56; size -= 4) {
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

export async function renderCard({ headline, story, brand }) {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const country = findCountry(`${story.lead.title} . ${headline}`) ?? findCountry(story.lead.description);

  const head = fit(ctx, headline, W - M * 2, 5);
  const lead = Math.round(head.size * 1.0);
  const panelTop = H - (lead * head.lines.length + 268);

  ctx.fillStyle = SEA;
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, panelTop);
  ctx.clip();

  const projection = geoOrthographic().clipAngle(90).precision(0.3);
  const cy = (panelTop + 110) / 2;
  if (country) {
    const main = mainland(country);
    const c = geoCentroid(main);
    let reach = 0;
    const rings = main.geometry.type === 'Polygon' ? main.geometry.coordinates : main.geometry.coordinates.flat();
    for (const p of rings[0]) reach = Math.max(reach, geoDistance(c, p));
    const scale = Math.min(3400, Math.max(480, (cy * 0.62) / Math.sin(Math.min(reach, 1.3))));
    projection.rotate([-c[0], -c[1]]).scale(scale).translate([W / 2, cy]);
  } else {
    projection.rotate([-60, -18]).scale(520).translate([W / 2, cy + 90]);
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
  if (country) {
    draw(country, HOT, HOT, 3);
    if (geoArea(country) < 0.0004) {
      const [x, y] = projection(geoCentroid(country));
      ctx.beginPath();
      ctx.arc(x, y, 70, 0, Math.PI * 2);
      ctx.strokeStyle = HOT;
      ctx.lineWidth = 8;
      ctx.stroke();
    }
  }
  ctx.restore();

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

  const label = LABELS[story.lead.group] ?? 'World';
  ctx.font = `34px ${BODY}`;
  ctx.fillStyle = '#ffb199';
  ctx.fillText(country ? displayName(country) : label, M, panelTop + 82);

  ctx.font = `${head.size}px ${HEAD}`;
  ctx.fillStyle = '#fff';
  head.lines.forEach((line, i) => ctx.fillText(line, M, panelTop + 112 + lead * (i + 0.82)));

  ctx.font = `30px ${BODY}`;
  ctx.fillStyle = '#b9cad8';
  const date = new Date(story.lead.time).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  ctx.fillText(`Source: ${story.lead.outlet}`, M, H - 62);
  ctx.textAlign = 'right';
  ctx.fillText(date, W - M, H - 62);
  return canvas.encode('jpeg', 90);
}

const displayName = (c) => ({ 'United States of America': 'United States', 'Dem. Rep. Congo': 'DR Congo', 'S. Sudan': 'South Sudan' })[c.properties.name] ?? c.properties.name;
