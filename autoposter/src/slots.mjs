// Posts and Reels share one line of hourly slots. This decides what comes next and keeps both from using a story twice.
const isRequest = (h) => h.url?.startsWith('request:');
const byTime = (a, b) => Date.parse(a.time) - Date.parse(b.time);

// Every story already used, by either kind, oldest first.
export const usedStories = (posts, reels) => [...posts, ...reels.flatMap((r) => r.stories.map((s) => ({ ...s, time: r.time })))].sort(byTime);

// "4 Reels, then 1 post" is 80% Reels. Scheduled greetings are extras and do not count.
export function reelIsNext(posts, reels, reelsPerPost) {
  const last = [...posts.filter((h) => !isRequest(h)).map((h) => ({ time: h.time, post: true })), ...reels].sort(byTime).slice(-reelsPerPost);
  return last.length < reelsPerPost || last.some((x) => x.post);
}

export const minutesSinceLast = (posts, reels, now = Date.now()) => (now - Math.max(0, ...[...posts.filter((h) => !isRequest(h)), ...reels].map((h) => Date.parse(h.time)))) / 60_000;

// Clips and photos shown lately, so the same pictures do not come back every few hours.
export const usedMedia = (posts, reels, now = Date.now()) => new Set([...posts.map((h) => ({ time: h.time, media: [h.photo] })), ...reels]
  .filter((h) => now - Date.parse(h.time) < 5 * 86_400_000).flatMap((h) => h.media ?? []).filter(Boolean));
