import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreviewServer } from './scripts/dev-preview.mjs';

test('Preview HTTP server serves static files, blocks traversal, and routes /api/pvp & /api/card-art', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ygo-preview-'));
  await fs.writeFile(path.join(tmpDir, 'index.html'), '<!doctype html><h1>Duel</h1>');
  await fs.writeFile(path.join(tmpDir, 'runtime-config.json'), '{"pvpServerUrl":""}');

  const server = createPreviewServer({ distDir: tmpDir });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const homeRes = await fetch(`${baseUrl}/`);
    assert.equal(homeRes.status, 200);
    assert.match(homeRes.headers.get('content-type') || '', /text\/html/);
    assert.match(await homeRes.text(), /Duel/);

    const travRes = await fetch(`${baseUrl}/..%2Fpackage.json`);
    assert.equal(travRes.status, 404);

    const badUriRes = await fetch(`${baseUrl}/%E0%A4%A`);
    assert.equal(badUriRes.status, 400);

    const pvpHealth = await fetch(`${baseUrl}/api/pvp`);
    assert.equal(pvpHealth.status, 200);
    const pvpHealthJson = await pvpHealth.json();
    assert.equal(pvpHealthJson.mode, 'vercel-supabase-pvp');

    const pvpUnauth = await fetch(`${baseUrl}/api/pvp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'create_room' })
    });
    assert.equal(pvpUnauth.status, 401);

    const badArt = await fetch(`${baseUrl}/api/card-art?id=bad`);
    assert.equal(badArt.status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
