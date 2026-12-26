// Loads World Monitor's own feed catalogue and headline classifier straight from source.
// They are read as text, not imported by path, so a problem in the main app's package.json
// or build cannot stop the Facebook posts.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const load = (file) => {
  const code = stripTypeScriptTypes(readFileSync(new URL(`../../server/worldmonitor/news/v1/${file}`, import.meta.url), 'utf8'));
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
};

export const { VARIANT_FEEDS } = await load('_feeds.ts');
export const { classifyByKeyword } = await load('_classifier.ts');
