// Chạy khi không có tệp nào khớp đúng đường dẫn (html_handling "none" trong wrangler.jsonc).
// Làm giống GitHub Pages trước đây: "/" và "/thu-muc/" lấy index.html, "/docs" lấy docs.html,
// không có thì trả 404.html với mã 404. Tệp tĩnh khớp đúng tên thì không đi qua đây.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const candidates = path.endsWith("/") ? [`${path}index.html`] : /\.[a-z0-9]+$/i.test(path) ? [] : [`${path}.html`, `${path}/index.html`];
    for (const candidate of candidates) {
      const response = await env.ASSETS.fetch(new URL(candidate + url.search, url));
      if (response.ok) return response;
    }
    const missing = await env.ASSETS.fetch(new URL("/404.html", url));
    return new Response(missing.body, { status: 404, headers: missing.headers });
  },
};
