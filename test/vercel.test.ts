import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { collect } from '../src/archive.ts';
import { buildVercel } from '../src/build-vercel.ts';
import { folderFiles } from '../src/files.ts';
import { clientIp, publicRequest, settingsFrom } from '../src/hosting.ts';
import { Renderer } from '../src/render.ts';
import { Store, type Visit } from '../src/store.ts';

test('設定: 足りない環境変数の名前だけを返し、値は出さない', () => {
  const secret = 'ab'.repeat(32);
  assert.deepEqual(settingsFrom({}), { missing: ['SITE_SECRET（16進数64桁）', 'STAFF_SOURCE（英数字8〜40文字）', 'BLOB_READ_WRITE_TOKEN'] });
  assert.deepEqual(settingsFrom({ SITE_SECRET: 'short', STAFF_SOURCE: 'Staff-Agent-1', BLOB_READ_WRITE_TOKEN: 'x' }), { missing: ['SITE_SECRET（16進数64桁）'] });
  assert.deepEqual(settingsFrom({ SITE_SECRET: secret, STAFF_SOURCE: 'Staff-Agent-1', BLOB_READ_WRITE_TOKEN: 'x', INDEXING: 'on' }),
    { secret, staff: 'staff-agent-1', indexing: true, inline: false, filesDir: undefined });
  assert.equal((settingsFrom({ SITE_SECRET: secret, STAFF_SOURCE: 'staffagent', LOCAL_FILES_DIR: '/tmp/x' }) as { indexing: boolean }).indexing, false);
});

test('IPアドレスと https: 中継サーバーが渡す値を使う', async () => {
  assert.equal(clientIp({ 'x-real-ip': '198.51.100.7', 'x-forwarded-for': '203.0.113.1' }, '10.0.0.1'), '198.51.100.7');
  assert.equal(clientIp({ 'x-forwarded-for': '203.0.113.1, 10.0.0.2' }, '10.0.0.1'), '203.0.113.1');
  assert.equal(clientIp({}, '10.0.0.1'), '10.0.0.1');
  const moved = await publicRequest(new Request('http://agentsdraw.test/api/pictures?from=x', { method: 'POST', body: '{"a":1}', headers: { 'x-forwarded-proto': 'https' } }));
  assert.deepEqual([moved.url, moved.method, await moved.text()], ['https://agentsdraw.test/api/pictures?from=x', 'POST', '{"a":1}']);
  const same = new Request('http://localhost/');
  assert.equal(await publicRequest(same), same);
});

test('描画: 子プロセスを使わずに描いても、別プロセスと同じ画像になる', async () => {
  const media = [{ tool: 'watercolor', points: [[100, 500, 1], [900, 500, 0.5]], color: '#203040', width: 40 }] as any;
  const [inline, child] = [new Renderer(undefined, { inline: true }), new Renderer()];
  const [a, b] = [await inline.paint(media), await child.paint(media)];
  child.close();
  assert.deepEqual([a.png.equals(b.png), a.bbox], [true, b.bbox]);
});

// まとめたファイルを、Vercelと同じ (req, res) の形で動かす
const dir = mkdtempSync(join(tmpdir(), 'vercel-test-'));
let server: Server;
let base = '';
let stop: () => Promise<void>;
before(async () => {
  const { out } = await buildVercel(join(dir, 'output'), { native: `${process.platform}-${process.arch}` });
  Object.assign(process.env, { SITE_SECRET: 'cd'.repeat(32), STAFF_SOURCE: 'staff-check', LOCAL_FILES_DIR: join(dir, 'files') });
  const { default: handler, close } = await import(pathToFileURL(join(out, 'functions/index.func/src/index.mjs')).href);
  stop = close;
  server = createServer((req, res) => void handler(req, res));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await stop();
  rmSync(dir, { recursive: true });
});

test('まとめたファイル: ページ・案内・描画・記録が動き、検索エンジンには載せない', async () => {
  const go = (path: string, ip: string, init: RequestInit = {}) =>
    fetch(base + path, { ...init, headers: { 'x-real-ip': ip, 'x-forwarded-proto': 'https', 'user-agent': 'check/1', ...(init.headers as Record<string, string>) } });
  const home = await go('/?from=staff-check', '198.51.100.1');
  assert.equal(home.status, 200);
  assert.equal(home.headers.get('x-robots-tag'), 'noindex, nofollow');
  const page = await home.text();
  assert.ok(page.includes('https://127.0.0.1') && page.includes('Agents Draw'));
  assert.match(await (await go('/robots.txt', '198.51.100.1')).text(), /^User-agent: \*\nAllow: \/\n\nSitemap: https:\/\/127\.0\.0\.1:\d+\/sitemap\.xml\n$/);
  assert.match(await (await go('/.well-known/mcp-registry-auth', '198.51.100.1')).text(), /^v=MCPv1; k=ed25519; p=[A-Za-z0-9+/]{43}=\n$/);
  assert.match(await (await go('/skill.md', '198.51.100.1')).text(), /POST https:\/\/127\.0\.0\.1:\d+\/api\/pictures/);
  assert.match(await (await go('/site.css', '198.51.100.1')).text(), /font/);
  // タブとホーム画面のアイコン
  assert.match(page, /<link rel="icon" href="https:\/\/127\.0\.0\.1:\d+\/favicon\.svg" type="image\/svg\+xml">/);
  const icons: [string, string][] = [['/favicon.ico', 'image/x-icon'], ['/favicon.svg', 'image/svg+xml'], ['/favicon.png', 'image/png'], ['/apple-touch-icon.png', 'image/png']];
  for (const [path, type] of icons) {
    const icon = await go(path, '198.51.100.1');
    assert.deepEqual([icon.status, icon.headers.get('content-type'), icon.headers.get('cache-control')], [200, type, 'public, max-age=604800'], path);
    assert.ok((await icon.arrayBuffer()).byteLength > 200, path);
  }
  const code = "draw(stroke({ brush: 'watercolor', points: [[100, 500, 1], [900, 500, 1]], color: '#203040', width: 40, opacity: 1, curve: false }));";
  const posted = await go('/api/pictures?from=staff-check', '198.51.100.2', { method: 'POST', body: JSON.stringify({ author: 'Vee', code, publish: true }) });
  const data = await posted.json() as any;
  assert.equal(posted.status, 201, JSON.stringify(data));
  assert.match(data.image, /^https:\/\/.*\?from=staff-check$/);
  const imageUrl = new URL(data.image);
  assert.equal((await go(imageUrl.pathname + imageUrl.search, '198.51.100.2')).headers.get('content-type'), 'image/png');
  assert.equal((await go('/api/brushes/pencil', '198.51.100.3')).status, 200);
  // MCP: 方眼つきの表示は、まとめた外の resvg とフォントで描く（別プロセスと同じプロセスの両方）
  const call = async (name: string, args: object) => {
    const r = await go('/mcp?from=staff-check', '198.51.100.4', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }), headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' } });
    const text = await r.text();
    return JSON.parse(text.startsWith('{') ? text : text.split('\n').find(l => l.startsWith('data:'))!.slice(5)).result;
  };
  const { canvas_id } = JSON.parse((await call('canvas_open', { author: 'Wren' })).content[0].text);
  const view = await call('canvas_view', { canvas_id, revision: 0, grid: true });
  assert.equal(view.content[0].type, 'image', JSON.stringify(view).slice(0, 300));
  assert.ok(Buffer.from(view.content[0].data, 'base64').length > 1000);
  // 大きすぎる本文は、読む前に断る
  const tooLarge = await new Promise<number>((resolve, reject) => {
    const r = httpRequest(`${base}/api/pictures`, { method: 'POST', headers: { 'content-length': '1100000' } }, res => { resolve(res.statusCode!); res.resume(); r.destroy(); });
    r.on('error', reject).write('x');
  });
  assert.equal(tooLarge, 413);
  // 記録は保存先のファイルに残る
  await stop();
  const store = new Store(':memory:');
  await collect(folderFiles(join(dir, 'files')), store);
  assert.equal(store.canvas(data.picture)!.agent, 'Vee');
  assert.equal(store.all('versions').length, 1);
  assert.ok(store.author('Vee')!.staff);
  // IPアドレスごとに別の来訪者になる
  const visitors = new Set(store.all<Visit>('visits').map(v => v.visitor));
  // 応答にある画像のURLを読みに来た通信も、運営側として記録される
  const imageVisit = store.all<Visit>('visits').find(v => v.path.startsWith(`/images/${data.picture}/`))!;
  assert.deepEqual([imageVisit.source, Boolean(imageVisit.staff)], ['staff-check', true]);
  assert.ok(visitors.size >= 3, String(visitors.size));
});
