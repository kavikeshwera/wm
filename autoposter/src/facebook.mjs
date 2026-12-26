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

export async function publishPhoto(version, { id, token }, { caption, image }) {
  const form = new FormData();
  form.set('message', caption);
  form.set('published', 'true');
  form.set('source', new Blob([image], { type: 'image/jpeg' }), 'news.jpg');
  // Never retried automatically: a timeout may still have published the post.
  const body = await call(version, `${id}/photos`, { method: 'POST', headers: auth(token), body: form });
  return body.post_id ?? body.id;
}
