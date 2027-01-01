# News autoposter

Posts US news to a Facebook Page, using the RSS feeds World Monitor already lists.
It runs on GitHub Actions, so no computer or server has to stay on.

GitHub starts it twice an hour. When 110 minutes have passed since the last post, and it is between 6 AM and 11 PM US Eastern time (16:30 to 09:30 in Sri Lanka in winter), it:

1. Reads the feeds and groups reports of the same event.
2. Picks the biggest US story the Page has not posted. It favors money, weather, recalls, health and technology, which can run on one major outlet. Other stories need 2 publishers, and at most 2 a day may be politics, crime or conflict.
3. Writes a headline and short summary with Gemini, and rejects drafts with invented numbers or copied sentences.
4. Draws an image with a map of the state in the story. It adds a real file photo when a free one fits (public domain, CC0 or CC BY, credited), and never uses publishers' photos.
5. Posts it with a credit and link to the source.

## Every hour

`News Clock` starts one Reel or post every hour, day and night: 4 Reels, then 1 photo post (`reel.reels_per_post` in `config.json`). It needs a wait timer of 55 minutes on the `news-clock` environment (repository Settings, Environments). The timer sets the pace: 115 means every two hours.

Most Reels tell the 2 or 3 biggest new stories in 40 to 57 seconds with stock clips, captions and a computer voice. Once an evening, US Eastern time, one Reel rounds up the day in under a minute. All carry Facebook's AI label. If no Reel can be made, a photo post takes the slot.

Posts named in `queue` in `config.json` take the next free post slots. Each one is a file in `requests/`.

## Good to know

Without the `FB_PAGES` secret it only saves previews. Without `GEMINI_API_KEY` it posts the source's headline and link, with no summary.

See the newest post, preview and run log on the `autoposter-state` branch.

## Setup

See [SETUP.md](SETUP.md).

## Control it

| To do this | Do this |
|---|---|
| Stop posting | Add the repository variable `AUTOPOSTER_PAUSED` with the value `true` |
| Post now | Actions, News Autoposter, Run workflow, mode `live` |
| Change topics, daily limit or language | Edit `config.json` |
| Change times | Edit `post_hours` and `min_minutes_between_posts` in `config.json` |

## Add another Page

Copy the block inside `pages` in `config.json`, give it a new `id` such as `tech`, and choose its `feed_groups` and `lead_sources`.
The names come from the `full` section of `server/worldmonitor/news/v1/_feeds.ts`.
Then add the Page to the `FB_PAGES` secret under the same id:

```json
{"news":{"id":"PAGE_ID","token":"PAGE_TOKEN"},"tech":{"id":"PAGE_ID","token":"PAGE_TOKEN"}}
```

GitHub never shows a saved secret again, so paste the whole value, old Pages included.

## Test locally

```bash
cd autoposter
npm ci
npm test
npm run preview
```
