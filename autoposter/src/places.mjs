// Finds the country, or US state, a headline is about.
import { createRequire } from 'node:module';
import { feature } from 'topojson-client';

const require = createRequire(import.meta.url);
const atlas = require('world-atlas/countries-50m.json');
export const countries = feature(atlas, atlas.objects.countries).features;

// Names and demonyms headlines use, mapped to the atlas name. Order does not matter; earliest mention wins.
const ALIASES = {
  'United States of America': 'United States|U\\.S\\.|US|USA|America|American|Americans|Washington|White House|Pentagon|Trump|Texas|California|Florida|New York',
  'United Kingdom': 'United Kingdom|UK|U\\.K\\.|Britain|British|London|England|English|Scotland|Scottish|Wales|King Charles',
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
  'New Zealand': 'New Zealand|Auckland', France: 'France|French|Paris|Macron', Germany: 'Germany|German|Germans|Berlin', Vatican: 'Vatican|Pope', Italy: 'Italy|Italian|Rome',
  Spain: 'Spain|Spanish|Madrid|Barcelona', Poland: 'Poland|Polish|Warsaw', Greece: 'Greece|Greek|Athens', Switzerland: 'Switzerland|Swiss|Geneva',
  Netherlands: 'Netherlands|Dutch|Amsterdam', Sweden: 'Sweden|Swedish|Stockholm', Denmark: 'Denmark|Danish|Copenhagen', Greenland: 'Greenland',
  Norway: 'Norway|Norwegian|Oslo', Hungary: 'Hungary|Hungarian|Budapest', Romania: 'Romania|Romanian', Serbia: 'Serbia|Serbian|Belgrade',
  Canada: 'Canada|Canadian|Canadians|Ottawa|Toronto', Mexico: 'Mexico|Mexican', Cuba: 'Cuba|Cuban|Havana', Haiti: 'Haiti|Haitian',
  Venezuela: 'Venezuela|Venezuelan|Caracas|Maduro', Colombia: 'Colombia|Colombian|Bogota', Brazil: 'Brazil|Brazilian|Lula', Argentina: 'Argentina|Argentine|Milei',
  Chile: 'Chile|Chilean', Peru: 'Peru|Peruvian', Nigeria: 'Boko Haram|Nigeria|Nigerian|Abuja|Lagos', Kenya: 'Kenya|Kenyan|Nairobi', Ethiopia: 'Ethiopia|Ethiopian',
  Somalia: 'Somalia|Somali|Mogadishu', Sudan: 'Sudan|Sudanese|Khartoum|Darfur', 'S. Sudan': 'South Sudan|South Sudanese', 'South Africa': 'South Africa|South African',
  'Dem. Rep. Congo': 'DR Congo|DRC|Congo|Congolese|Kinshasa', Uganda: 'Uganda|Ugandan', Libya: 'Libya|Libyan',
  // Georgia and Jordan are also a US state and a common surname, so only unambiguous words count.
  Georgia: 'Georgian|Tbilisi', Jordan: 'Jordanian|Amman',
  Mali: 'Mali|Malian', Chad: 'Chad|Chadian|Chadians', Cameroon: 'Cameroon|Cameroonian', Ghana: 'Ghana|Ghanaian', Morocco: 'Morocco|Moroccan', Algeria: 'Algeria|Algerian', Tunisia: 'Tunisia|Tunisian',
  Ecuador: 'Ecuador|Ecuadorian', Finland: 'Finland|Finnish', Ireland: 'Ireland|Irish', Belgium: 'Belgium|Belgian', Austria: 'Austria|Austrian', Portugal: 'Portugal|Portuguese', Niger: 'Niger',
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

const us = require('us-atlas/states-10m.json');
export const states = feature(us, us.objects.states).features;
// "Washington" alone usually means the federal government, and city names below are unambiguous ones.
const STATE_ALIASES = {
  Washington: 'Washington state|Seattle', 'District of Columbia': 'Washington,? D\\.?C\\.?', California: 'California|Los Angeles|San Francisco|San Diego|Sacramento',
  Texas: 'Texas|Houston|Dallas|Austin|San Antonio', 'New York': 'New York|NYC|Manhattan|Brooklyn', Florida: 'Florida|Miami|Orlando|Tampa',
  Illinois: 'Illinois|Chicago', Pennsylvania: 'Pennsylvania|Philadelphia|Pittsburgh', Massachusetts: 'Massachusetts|Boston', Georgia: 'Georgia|Atlanta',
  Michigan: 'Michigan|Detroit', Colorado: 'Colorado|Denver', Louisiana: 'Louisiana|New Orleans', Nevada: 'Nevada|Las Vegas', Arizona: 'Arizona|Phoenix',
  Minnesota: 'Minnesota|Minneapolis', Tennessee: 'Tennessee|Nashville|Memphis', Ohio: 'Ohio|Cleveland|Cincinnati', Virginia: '(?<!West )Virginia',
};
const statePatterns = states.map((s) => [s, new RegExp(`(?<![\\p{L}\\p{N}])(?:${STATE_ALIASES[s.properties.name] ?? s.properties.name})(?![\\p{L}\\p{N}])`, 'u')]);
export function findState(text) {
  let best = null;
  for (const [state, re] of statePatterns) {
    const m = re.exec(text);
    if (m && (!best || m.index < best.index)) best = { state, index: m.index };
  }
  return best?.state ?? null;
}
