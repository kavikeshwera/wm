export class FacebookError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

async function call(version, path, init) {
  const res = await fetch(`https://graph.facebook.com/${version}/${path}`, { ...init, signal: AbortSignal.timeout(60_000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    const e = body.error ?? {};
    throw new FacebookError(e.message ?? `HTTP ${res.status}`, e.code ?? res.status);
  }
  return body;
}

const auth = (token) => ({ Authorization: `Bearer ${token}`, 'User-Agent': 'WorldMonitor-Autoposter/1.0' });

export const getPage = (version, { id, token }) => call(version, `${id}?fields=id,name`, { headers: auth(token) });

// The page itself is the final guard against double posting if a previous run died before saving its state.
export async function recentMessages(version, { id, token }) {
  const body = await call(version, `${id}/published_posts?fields=message,created_time&limit=25`, { headers: auth(token) });
  return (body.data ?? []).map((p) => p.message ?? '');
}

export async function publishPhoto(version, { id, token }, { caption, image, publishAt }) {
  const form = new FormData();
  form.set('message', caption);
  form.set('published', String(!publishAt));
  if (publishAt) { // Facebook holds the post and publishes it at that time by itself.
    form.set('scheduled_publish_time', String(Math.floor(Date.parse(publishAt) / 1000)));
    form.set('unpublished_content_type', 'SCHEDULED');
  }
  form.set('source', new Blob([image], { type: 'image/jpeg' }), 'news.jpg');
  // Never retried automatically: a timeout may still have published the post.
  const body = await call(version, `${id}/photos`, { method: 'POST', headers: auth(token), body: form });
  return body.post_id ?? body.id;
}

export async function recentReels(version, { id, token }) {
  const body = await call(version, `${id}/video_reels?fields=description,created_time&limit=10`, { headers: auth(token) });
  return body.data ?? [];
}

const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

// Meta asks for its AI label on realistic synthetic voices, so Reels are always declared.
export async function publishReel(version, { id, token }, { description, video }, log = console.log) {
  const post = (params) => call(version, `${id}/video_reels`, { method: 'POST', headers: auth(token), body: new URLSearchParams(params) });
  const { video_id: videoId } = await post({ upload_phase: 'start' });
  const res = await fetch(`https://rupload.facebook.com/video-upload/${version}/${videoId}`, {
    method: 'POST',
    headers: { Authorization: `OAuth ${token}`, offset: '0', file_size: String(video.length), 'Content-Type': 'application/octet-stream', 'User-Agent': 'WorldMonitor-Autoposter/1.0' },
    body: video,
    signal: AbortSignal.timeout(300_000),
  });
  const upload = await res.json().catch(() => ({}));
  if (!res.ok || !upload.success) throw new FacebookError(`Video upload failed: ${upload.debug_info?.message ?? `HTTP ${res.status}`}`, res.status);
  await post({ upload_phase: 'finish', video_id: videoId, video_state: 'PUBLISHED', description, is_ai_generated: 'true' });
  for (let i = 0; i < 40; i++) {
    await wait(10_000);
    let status;
    try { ({ status } = await call(version, `${videoId}?fields=status`, { headers: auth(token) })); } catch { continue; }
    if (status?.publishing_phase?.publish_status === 'published' || status?.video_status === 'ready') { log('Facebook finished processing the Reel.'); break; }
    if (status?.video_status === 'error' || status?.processing_phase?.status === 'error') throw new FacebookError('Facebook could not process the Reel.', 0);
  }
  return videoId;
}
