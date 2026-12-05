// Pages Function: /api → الوركر، وأي حاجة تانية → الأصول.
// QA 5 ديسمبر: الأصول المفقودة كانت بترجع index.html بـ200 وcontent-type: text/html
// وcache سنة، فالتاب القديم يطلب شنكة قديمة ياخد HTML بدل JS ويقع في بانر «فيه نسخة جديدة».
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/api' || path.startsWith('/api/')) return env.API.fetch(request);
    const res = await env.ASSETS.fetch(request);
    const type = (res.headers.get('content-type') || '').toLowerCase();
    const isHtml = type.includes('text/html');
    if (path.startsWith('/assets/') && isHtml) {
      return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    }
    if (isHtml) {
      // صفحة الـSPA (index أو fallback): ما تتخزّنش عشان النشر الجديد يبان فورًا.
      const out = new Response(res.body, res);
      out.headers.set('cache-control', 'no-store');
      return out;
    }
    return res;
  },
};
