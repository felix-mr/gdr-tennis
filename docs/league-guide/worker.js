const PAGE_URL = '__URL__', PAGE_SHA = '__SHA__';
const SAFE = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow', 'x-frame-options': 'DENY' };
const json = (data, status = 200) => Response.json(data, { status, headers: { ...SAFE, 'cache-control': 'no-store' } });
async function page(env) {
  const saved = await env.DB.prepare('SELECT html FROM pages WHERE sha = ?').bind(PAGE_SHA).first();
  if (saved) return saved.html;
  const source = await fetch(PAGE_URL);
  if (!source.ok) throw new Error('page source ' + source.status);
  const bytes = await source.arrayBuffer();
  const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
  if (sha !== PAGE_SHA) throw new Error('page checksum mismatch');
  const html = new TextDecoder().decode(bytes);
  await env.DB.prepare('INSERT OR IGNORE INTO pages (sha, html) VALUES (?, ?)').bind(sha, html).run();
  return html;
}
async function addComment(request, env, url) {
  if (request.headers.get('origin') !== url.origin) return json({ error: 'origin' }, 403);
  if (!(Number(request.headers.get('content-length')) <= 4096)) return json({ error: 'size' }, 413);
  let input;
  try { input = JSON.parse(await request.text()); } catch { return json({ error: 'json' }, 400); }
  if (input?.website) return json({ ok: true });
  const body = typeof input?.body === 'string' ? input.body.trim() : '';
  if (!body || body.length > 500) return json({ error: 'body' }, 400);
  const now = Date.now();
  // No name or address is stored, so the limit is for the whole page.
  const done = await env.DB.prepare('INSERT INTO comments (body, created) SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM comments WHERE created > ?3) < 20 AND (SELECT COUNT(*) FROM comments) < 1000').bind(body, now, now - 600000).run();
  return done.meta.changes ? json({ ok: true }, 201) : json({ error: 'busy' }, 429);
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/api/comments') {
        if (request.method === 'GET') return json((await env.DB.prepare('SELECT id, body, created FROM comments ORDER BY id DESC LIMIT 300').all()).results);
        if (request.method === 'POST') return await addComment(request, env, url);
        return json({ error: 'method' }, 405);
      }
      if (url.pathname !== '/') return new Response('페이지가 없습니다.', { status: 404, headers: { ...SAFE, 'content-type': 'text/plain; charset=utf-8' } });
      if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'method' }, 405);
      return new Response(await page(env), { headers: { ...SAFE, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" } });
    } catch (error) {
      console.error(JSON.stringify({ message: String(error?.message || error) }));
      return new Response('잠시 문제가 생겼습니다. 조금 뒤에 다시 열어 주세요.', { status: 500, headers: { ...SAFE, 'content-type': 'text/plain; charset=utf-8' } });
    }
  },
};
