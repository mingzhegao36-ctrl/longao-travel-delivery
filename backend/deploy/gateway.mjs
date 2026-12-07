import { createServer, request } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';

export function createGateway({ root, longaoPort }) {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp',
    '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
  const send = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  return createServer(async (req, res) => {
    let path;
    try { path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
    catch { return send(res, 400, { message: 'Invalid URL' }); }
    const swift = path === '/swift-api' || path.startsWith('/swift-api/');
    const alias = path === '/longao-api' || path.startsWith('/longao-api/');
    const api = path === '/api' || path.startsWith('/api/');
    if (swift) return send(res, 404, { message: 'This API is no longer served' });
    if (alias || api) {
      const headers = { ...req.headers };
      for (const key of Object.keys(headers)) {
        if (key.startsWith('x-wx-') || key.startsWith('x-forwarded-')) delete headers[key];
      }
      // Only the unmodified mini-program API receives cloud platform identity headers.
      if (api) {
        for (const [key, value] of Object.entries(req.headers)) {
          if (key.startsWith('x-wx-')) headers[key] = value;
        }
      }
      const upstream = request({
        hostname: '127.0.0.1', port: longaoPort, method: req.method,
        path: alias ? req.url.replace(/^\/longao-api/, '/api') : req.url,
        headers,
      }, incoming => {
        res.writeHead(incoming.statusCode, incoming.headers);
        incoming.pipe(res);
      });
      upstream.setTimeout(30000, () => upstream.destroy(new Error('timeout')));
      upstream.on('error', () => {
        if (!res.headersSent) send(res, 502, { message: '服务暂时不可用' });
        else res.destroy();
      });
      req.on('aborted', () => upstream.destroy());
      req.pipe(upstream);
      return;
    }
    if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405, { message: 'Method not allowed' });
    if (path.split('/').some(part => part.startsWith('.') || part.includes('\\'))) {
      return send(res, 404, { message: 'Not found' });
    }
    let file = resolve(root, '.' + path);
    if (!file.startsWith(resolve(root) + sep)) file = resolve(root, 'index.html');
    try {
      let body;
      try { body = await readFile(file); }
      catch {
        if (extname(path)) return send(res, 404, { message: 'Not found' });
        file = resolve(root, 'index.html');
        body = await readFile(file);
      }
      res.writeHead(200, {
        'Content-Type': types[extname(file)] || 'application/octet-stream',
        'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch { send(res, 503, { message: 'Web unavailable' }); }
  });
}

