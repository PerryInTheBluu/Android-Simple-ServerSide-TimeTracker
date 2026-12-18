// Minimaler statischer Server für die Test-Suites — ersetzt `vite preview`.
// Grund: node_modules ist per Symlink mit dem Haupt-Repo geteilt, dadurch
// kollidieren parallele Sessions über Vites Command-Lock (.vite/lock) und
// preview-Prozesse sterben unvorhersehbar. Ein nackter http-Server hat weder
// Lock noch Build-Schritt und ist deterministic.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

// Serviert distDir mit SPA-Fallback (unbekannte Pfade -> index.html).
export async function startStaticServer(port, distDir) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/') rel = '/index.html';
      const file = path.join(distDir, rel);
      if (!file.startsWith(distDir)) {
        res.writeHead(403);
        res.end();
        return;
      }
      let data;
      try {
        data = await readFile(file);
      } catch {
        data = await readFile(path.join(distDir, 'index.html'));
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(data);
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
      res.end(data);
    } catch (e) {
      res.writeHead(500);
      res.end(String(e));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
