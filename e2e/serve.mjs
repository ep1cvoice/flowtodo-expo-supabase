// Serves `dist-e2e/` the way Vercel serves production: same headers (the local database needs
// the COOP/COEP ones) and unknown paths fall back to index.html.
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';

const ROOT = 'dist-e2e';
const PORT = 4173;
const TYPES = {
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.wav': 'audio/wav',
};

const headerRules = JSON.parse(readFileSync('vercel.json', 'utf8')).headers;

createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  for (const { source, headers } of headerRules) {
    if (!new RegExp(`^${source}$`).test(path)) continue;
    for (const { key, value } of headers) res.setHeader(key, value);
  }
  let file = join(ROOT, path);
  let body = await readFile(file).catch(() => null);
  if (!body) {
    file = join(ROOT, 'index.html');
    body = await readFile(file);
  }
  res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
  res.end(body);
}).listen(PORT);
