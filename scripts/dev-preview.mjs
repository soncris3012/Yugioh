import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import cardArtHandler from '../api/card-art.js';
import pvpHandler from '../api/pvp.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml'
};

/** Load gitignored .env.local cleanly when testing /api/pvp locally. */
export function loadLocalEnvFile(envPath = path.resolve('.env.local')) {
  try {
    const envRaw = fs.readFileSync(envPath, 'utf8');
    for (const line of envRaw.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) {
        process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      }
    }
  } catch {}
}

/** Build an HTTP preview server serving static dist/ assets plus /api/pvp and /api/card-art. */
export function createPreviewServer({
  distDir = path.resolve('dist'),
  pvp = pvpHandler,
  cardArt = cardArtHandler
} = {}) {
  const rootDir = path.resolve(distDir);
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/api/card-art') {
      await cardArt(req, res);
      return;
    }
    if (url.pathname === '/api/pvp') {
      await pvp(req, res);
      return;
    }
    let decodedPath;
    try {
      decodedPath = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    } catch {
      res.writeHead(400);
      res.end('Bad request');
      return;
    }
    const relPath = decodedPath.replace(/^\/+/, '');
    const filePath = path.resolve(rootDir, relPath);
    if (!filePath.startsWith(rootDir + path.sep) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  loadLocalEnvFile();
  const port = Number(process.env.PREVIEW_PORT || 4173);
  const server = createPreviewServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`Preview server with /api/card-art & /api/pvp running at http://127.0.0.1:${port}`);
  });
}
