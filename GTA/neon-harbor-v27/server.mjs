// Tiny static file server. No install needed: just run  node server.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.glb': 'model/gltf-binary',
  '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const file = path.join(root, path.normalize(p));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

const port = Number(process.env.PORT) || 5173;
server.listen(port, '0.0.0.0', () => console.log(`\nNeon Harbor is running.\nOpen this in Chrome or Edge:  http://localhost:${port}\n(Keep this window open. Press Ctrl+C to stop.)\n`));
server.on('error', (e) => console.log(e.code === 'EADDRINUSE' ? `Port ${port} is busy. Run:  $env:PORT=5180; node server.mjs` : e));
