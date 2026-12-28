const PAGE_URL = '__URL__', PAGE_SHA = '__SHA__';
const SAFE = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow', 'x-frame-options': 'DENY' };
const json = (data, status = 200) => Response.json(data, { status, headers: { ...SAFE, 'cache-control': 'no-store' } });
const INBOX = `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>GDR 익명 의견 (운영진용)</title><style>:root{color-scheme:light dark}body{margin:0 auto;max-width:680px;padding:32px 20px;font:17px/1.65 system-ui,sans-serif}h1{font-size:26px;margin:0 0 6px}ul{list-style:none;padding:0;margin:24px 0;border-top:3px solid}li{padding:14px 0;border-bottom:1px solid #8886;white-space:pre-wrap;overflow-wrap:anywhere}time{display:block;font-size:15px;opacity:.7}</style></head><body><h1>익명 의견</h1><p id="n">불러오는 중입니다.</p><ul id="l" hidden></ul><script>
(async()=>{const n=document.getElementById('n'),l=document.getElementById('l');try{const r=await fetch('/api/comments',{headers:{authorization:'Bearer '+location.hash.slice(1)}});if(r.status===401){n.textContent='운영진 링크가 아닙니다. 받은 링크 전체를 그대로 열어 주세요.';return}if(!r.ok)throw 0;const a=await r.json();n.textContent=a.length?'모두 '+a.length+'개입니다. 이 링크는 운영진끼리만 공유해 주세요.':'아직 들어온 의견이 없습니다.';l.hidden=!a.length;for(const c of a){const i=document.createElement('li'),t=document.createElement('time');t.textContent=new Date(c.created).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',month:'long',day:'numeric',hour:'numeric',minute:'2-digit'});i.append(t,c.body);l.append(i)}}catch{n.textContent='불러오지 못했습니다. 새로고침해 주세요.'}})()
</script></body></html>`;
const digest = text => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
async function isStaff(request, env) {
  if (!env.STAFF_KEY) return false;
  const [given, wanted] = await Promise.all([digest(request.headers.get('authorization') || ''), digest('Bearer ' + env.STAFF_KEY)]);
  return crypto.subtle.timingSafeEqual(given, wanted);
}
const CSP = "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const htmlHeaders = { ...SAFE, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': CSP };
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
        if (request.method === 'GET' && !await isStaff(request, env)) return json({ error: 'staff only' }, 401);
        if (request.method === 'GET') return json((await env.DB.prepare('SELECT id, body, created FROM comments ORDER BY id DESC LIMIT 300').all()).results);
        if (request.method === 'POST') return await addComment(request, env, url);
        return json({ error: 'method' }, 405);
      }
      if (url.pathname === '/inbox') return new Response(INBOX, { headers: htmlHeaders });
      if (url.pathname !== '/') return new Response('페이지가 없습니다.', { status: 404, headers: { ...SAFE, 'content-type': 'text/plain; charset=utf-8' } });
      if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'method' }, 405);
      return new Response(await page(env), { headers: htmlHeaders });
    } catch (error) {
      console.error(JSON.stringify({ message: String(error?.message || error) }));
      return new Response('잠시 문제가 생겼습니다. 조금 뒤에 다시 열어 주세요.', { status: 500, headers: { ...SAFE, 'content-type': 'text/plain; charset=utf-8' } });
    }
  },
};
