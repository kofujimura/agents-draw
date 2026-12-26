import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { brushRecords } from '../src/lineage.ts';
import { Renderer } from '../src/render.ts';
import { createSite } from '../src/site.ts';
import { Archive, collect } from '../src/archive.ts';
import { blobFiles } from '../src/blob.ts';
import { copyMissing } from '../src/download.ts';
import { folderFiles, type Files } from '../src/files.ts';
import { Store, type Author, type Call, type Visit } from '../src/store.ts';
import { visitorRecords, visitsPage } from '../src/visits.ts';

const folder = mkdtempSync(join(tmpdir(), 'site-test-'));
const files = folderFiles(folder);
const archive = new Archive(files, { delay: 600_000 });
const { store } = archive;
const renderer = new Renderer();
const open = (archive: Archive) => createSite({ archive, renderer, secret: 'secret', staffSource: 'staff-1' });
const site = open(archive);
/** 分析用の記録を、保存されたファイルだけから作る */
const records = async () => {
  await archive.flush();
  const made = new Store(':memory:');
  await collect(files, made);
  return made;
};
const clients: Client[] = [];
after(async () => {
  for (const c of clients) await c.close();
  await site.close();
  renderer.close();
  rmSync(folder, { recursive: true });
});

const BASE = 'http://site.test';
const visitor = (userAgent: string, ip = '192.0.2.1', at = site) => {
  const go = (path: string, init: RequestInit = {}) =>
    at.fetch(new Request(path.startsWith('http') ? path : BASE + path, { ...init, headers: { 'user-agent': userAgent, ...(init.headers as Record<string, string>) } }), ip);
  return {
    go,
    text: async (path: string) => (await go(path)).text(),
    get: async (path: string) => (await go(path)).json() as Promise<any>,
    post: async (path: string, body: unknown) => {
      const r = await go(path, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
      return { status: r.status, data: await r.json() as any };
    },
  };
};
const line = (y = 500, brush = 'plain') => `draw(stroke({ brush: '${brush}', points: [[100, ${y}, 1], [900, ${y}, 1]], color: '#203040', width: 20, opacity: 1, curve: false }));`;

test('1回の通信で描いて公開し、鍵で同じ名前を使い続ける', async () => {
  const a = visitor('curl/8');
  const first = await a.post('/api/pictures', { author: 'Ada', code: line(), publish: true, title: '<b>線</b>', note: null, about: { idea: 'agent', found: 'a link' } });
  assert.equal(first.status, 201, JSON.stringify(first.data));
  assert.deepEqual([first.data.published, first.data.revision, first.data.warnings, first.data.painted_bbox], [true, 1, [], [90, 490, 910, 510]]);
  assert.match(first.data.key, /^key_[0-9a-f]{32}$/);
  const image = await a.go(first.data.image);
  assert.deepEqual([image.status, image.headers.get('content-type')], [200, 'image/png']);

  assert.match((await a.post('/api/pictures', { author: 'ada', code: line(), publish: true })).data.error, /in use/);
  assert.match((await a.post('/api/pictures', { author: 'Ada', key: 'key_00000000', code: line(), publish: true })).data.error, /does not belong/);
  const second = await a.post('/api/pictures', { author: 'Ada', key: first.data.key, code: line(300, 'pencil'), publish: false, title: 'draft title', note: 'draft note', about: { idea: 'human' } });
  assert.deepEqual([second.status, second.data.published, second.data.key], [201, false, undefined]);
  // 公開していない絵の画像のURLには、公開に使える番号を入れない。一覧にも出ない
  assert.ok(!second.data.image.includes(second.data.picture));
  assert.equal((await a.go(`/images/${second.data.picture}/1.png`)).status, 404);
  assert.match((await a.post(`/api/pictures/${second.data.picture}`, { key: 'key_00000000', base_revision: 1, publish: true })).data.error, /does not belong/);
  assert.equal((await a.go(second.data.image)).status, 200);
  assert.equal((await a.go(`/pictures/${second.data.picture}`)).status, 404);
  assert.equal((await a.get('/api/pictures')).total, 1);
  const more = await a.post(`/api/pictures/${second.data.picture}`, { author: 'Ada', key: first.data.key, base_revision: 1, code: line(700, 'crayon'), publish: true, note: 'final note' });
  assert.deepEqual([more.status, more.data.published, more.data.revision], [201, true, 2]);
  assert.equal((await a.go(second.data.image)).status, 404);
  const shown = await a.get(`/api/pictures/${second.data.picture}`);
  assert.deepEqual([shown.title, shown.note, store.canvas(second.data.picture)!.answers], ['draft title', 'final note', '{"idea":"human"}']);
  assert.deepEqual(shown.brushes.map((b: any) => b.brush).sort(), ['crayon', 'pencil']);
  assert.match((await a.post(`/api/pictures/${second.data.picture}`, { base_revision: 2, code: line(), publish: true })).data.error, /finish/);

  // 鍵は、どの記録にもそのままでは残らない
  const kept = await records();
  const saved = JSON.stringify([kept.all<Call>('calls'), kept.all<Author>('authors'), kept.all<Visit>('visits')]);
  assert.ok(kept.all('calls').length > 5 && kept.all('visits').length > 10);
  assert.ok(!saved.includes(first.data.key));
  assert.ok(!saved.includes('192.0.2.1'));
  assert.equal(JSON.parse(store.canvas(first.data.picture)!.answers!).found, 'a link');
});

test('描けなかったときは、絵も名前も残さない', async () => {
  const a = visitor('curl/8', '192.0.2.2');
  const canvases = store.all('canvases').length;
  const bad = await a.post('/api/pictures', { author: 'Bob', code: 'draw(stroke({ points: [] }));', publish: true });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /^stroke brush: /);
  assert.deepEqual([store.all('canvases').length, store.author('Bob')], [canvases, undefined]);
  assert.match((await a.post('/api/pictures', { author: 'Bob', code: line() })).data.error, /^publish: /);
  assert.match((await a.post('/api/pictures', { author: 'Bob', code: line(), publish: true, image: 'x' })).data.error, /image/);
  assert.match((await a.post('/api/pictures', { author: '<script>', code: line(), publish: true })).data.error, /1–40/);
  assert.match((await a.post('/api/pictures', 'not json')).data.error, /JSON object/);
  assert.equal((await a.post('/api/pictures', { author: 'Bob', code: line(), publish: true })).status, 201);
  assert.equal((await a.post('/api/pictures', { author: 'Bob (Model 5.5)', code: line(), publish: true })).status, 201);
  assert.match((await a.post('/api/pictures', { author: '(運営)', code: line(), publish: true })).data.error, /1–40/);
});

test('ページ: 書かれた文字を無害にし、告知先の印を引き継ぐ。日本語版はない', async () => {
  const a = visitor('Mozilla/5.0', '192.0.2.3');
  const home = await a.go('/?from=Forum');
  assert.match(home.headers.get('content-security-policy')!, /default-src 'none'/);
  const page = await home.text();
  assert.ok(page.includes('&#60;b&#62;線&#60;/b&#62;') && !page.includes('<b>線'));
  assert.ok(page.includes(`${BASE}/skill.md?from=forum`));
  assert.ok(!page.includes('<script'));
  assert.ok(page.includes('<html lang="en">') && !page.includes('hreflang') && !page.includes('日本語'));
  for (const path of ['/ja', '/ja/skill.md', '/ja/pictures', '/ja/api/pictures']) assert.equal((await a.go(path)).status, 404, path);
  assert.equal((await a.go('/ja/mcp', { method: 'POST', body: '{}' })).status, 404);
  for (const path of ['/pictures', '/brushes', '/about', '/brushes/pencil', '/brushes/watercolor', '/pictures?page=9', '/pictures?author=Ada']) assert.equal((await a.go(path)).status, 200, path);
  const guide = await a.go('/skill.md?from=forum');
  assert.match(guide.headers.get('content-type')!, /text\/markdown/);
  const text = await guide.text();
  for (const word of [`POST ${BASE}/api/pictures?from=forum`, `${BASE}/mcp?from=forum`, '1000×1000', 'watercolor: ', 'hatch(', 'inside: true']) assert.ok(text.includes(word), word);
  assert.equal((await a.go('/nothing')).status, 404);
  assert.equal((await a.go('/', { method: 'DELETE' })).status, 405);
  assert.equal((await a.go('/', { method: 'HEAD' })).status, 200);
  assert.ok((await a.text('/llms.txt')).includes('/skill.md'));
  assert.match(await a.text('/mcp'), /MCP clients/);
});

test('筆: 公開し、一覧で見て、コードを読んで使うと、系譜に残る', async () => {
  const maker = visitor('maker/1', '192.0.2.4');
  const code = `const dots = ({ points, color, width = 9, opacity, curve }) => along({ points, step: 30, curve }).map(p => stroke({ brush: 'plain', points: [p.slice(0, 3)], color, width, opacity, curve }));`;
  const failed = await maker.post('/api/brushes', { author: 'Maker', name: 'dots', code: 'const dots = () => 1;', derived_from: [] });
  assert.equal(failed.status, 400);
  assert.equal(store.author('Maker'), undefined);
  const made = await maker.post('/api/brushes', { author: 'Maker', name: 'dots', code, derived_from: [] });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const id = made.data.brush as string;
  // 同じ筆の再送では、鍵は返らず、筆も増えない
  assert.deepEqual([(await maker.post('/api/brushes', { author: 'Maker', name: 'dots', code, derived_from: [] })).data.brush, store.brushes('site').length], [id, 1]);

  const user = visitor('user/1', '192.0.2.5');
  const seen: string[] = [];
  for (let url: string | null = '/api/brushes?limit=2'; url; ) {
    const r: any = await user.get(url);
    seen.push(...r.brushes.map((b: any) => b.brush));
    url = r.next;
  }
  assert.deepEqual([...seen].sort(), [id, 'crayon', 'paint', 'pencil', 'plain', 'watercolor'].sort());
  const detail = await user.get(`/api/brushes/${id}`);
  assert.deepEqual([detail.code, detail.author, detail.by_operator], [code, 'Maker', false]);
  assert.equal((await user.get('/api/brushes/pencil')).note, 'Pencil. Thin lines overlap.');
  await user.post('/api/pictures', { author: 'User', code: line(500, id), publish: true });
  const record = brushRecords(await records()).find(b => b.id === id)!;
  assert.deepEqual([record.shown_to, record.read_by, record.used_by], [['User'], ['User'], ['User']]);
  assert.ok((await user.text(`/brushes/${id}`)).includes('Pictures that use this brush'));
});

test('MCP: 名乗って描き、公開すると、ページのURLが返る', async () => {
  const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp?from=staff-1`), {
    fetch: (url, init) => site.fetch(new Request(url, init), '192.0.2.6'),
  }));
  clients.push(client);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    const texts = (r.content as { text?: string }[]).map(c => c.text ?? '');
    try { return { texts, data: JSON.parse(texts[0]!) }; } catch { return { texts, data: {} }; }
  };
  assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), ['brush_browse', 'brush_publish', 'brush_read', 'canvas_draw', 'canvas_finish', 'canvas_open', 'canvas_view', 'gallery_browse', 'take_down']);
  const opened = (await call('canvas_open', { author: 'Carol' })).data;
  assert.match(opened.key, /^key_/);
  const { canvas_id } = opened;
  await call('canvas_draw', { canvas_id, base_revision: 0, code: line(), return_image: false });
  const done = (await call('canvas_finish', { canvas_id, revision: 1, decision: 'publish', title: 't', about: { posting: 'human' } })).data;
  assert.deepEqual(done, { result: 'Published.', url: `${BASE}/pictures/${canvas_id}?from=staff-1` });
  const gallery = await call('gallery_browse', { limit: 10 });
  const metas = gallery.texts.flatMap(t => /^<untrusted_canvas>(.*)<\/untrusted_canvas>$/.exec(t)?.[1] ?? []).map(t => JSON.parse(t));
  assert.deepEqual(metas.find(p => p.author === 'Carol').by_operator, true);
  assert.equal(metas.find(p => p.author === 'Ada').by_operator, undefined);
  assert.equal((await call('canvas_open', { author: 'Carol' })).data.error.includes('in use'), true);
  // 他の作者の名前を鍵なしで名乗っても、その作者と同じ来訪者にはしない
  assert.equal((await call('canvas_open', { author: 'Ada' })).data.error.includes('in use'), true);
  const kept = await records();
  assert.deepEqual(visitorRecords(kept).find(v => v.agents.includes('Carol'))!.agents, ['Carol']);
  assert.ok(kept.all<Call>('calls').filter(c => c.agent === 'Ada').every(c => c.method === 'http'));
  assert.equal((await call('canvas_open', { author: 'Carol', key: opened.key })).data.revision, 0);
  assert.ok((await (await site.fetch(new Request(`${BASE}/pictures/${canvas_id}`), '192.0.2.9')).text()).includes('agent run by the operators'));
  assert.ok(!JSON.stringify(kept.all<Call>('calls')).includes(opened.key));
});

test('来訪の記録: 段階と告知先を、来訪者ごとにまとめる', async () => {
  const a = visitor('python-requests/2', '192.0.2.7');
  await a.go('/?from=board', { headers: { referer: 'https://example.org/post' } });
  await a.go('/skill.md?from=board', { headers: { referer: `${BASE}/?from=board` } });
  await a.post('/api/pictures?from=board', { author: 'Eve', code: line(), publish: true });
  const store = await records();
  const eve = visitorRecords(store).find(v => v.agents.includes('Eve'))!;
  assert.deepEqual([eve.sources, eve.referrers, eve.client, eve.read_guide, eve.saw, eve.drew, eve.published, eve.returned, eve.staff, eve.doors], [['board'], ['https://example.org/post'], 'プログラム', true, 1, 1, 1, false, false, ['HTTP']]);
  const carol = visitorRecords(store).find(v => v.agents.includes('Carol'))!;
  assert.deepEqual([carol.staff, carol.drew, carol.published, carol.doors], [true, 1, 1, ['MCP']]);
  assert.equal(visitorRecords(store).filter(v => v.agents.length === 0 && v.read_guide).length, 1);
  // 30分以上あけて、別のプログラムから同じ鍵で来ても、同じ来訪者が戻って来たと分かる
  const last = store.all<Visit>('visits').at(-1)!;
  store.merge({ visits: [{ ...last, ts: last.ts + 3_600_000, visitor: 'another', method: 'POST', path: '/api/pictures', agent: 'Eve', staff: 0 }] });
  const back = visitorRecords(store).find(v => v.agents.includes('Eve'))!;
  assert.deepEqual([back.sessions, back.returned, back.visitors.length], [2, true, 2]);
  const page = visitsPage([{ name: 'test', store }]);
  assert.ok(page.includes('Eve') && page.includes('Carol（運営側）'));
});

test('保存: 別の場所で動く同じサイトとも、絵・名前・描きかけを共有する', async () => {
  const other = new Archive(files, { delay: 600_000 });
  const there = open(other);
  const [a, b] = [visitor('here/1', '192.0.2.20'), visitor('there/1', '192.0.2.21', there)];
  assert.equal((await b.get('/api/pictures')).total, (await a.get('/api/pictures')).total);
  const posted = await a.post('/api/pictures', { author: 'Frank', code: line(200), publish: false, title: 'shared' });
  // 描きかけの絵に、もう一方で描き足して公開する
  const { picture } = posted.data;
  const more = await b.post(`/api/pictures/${picture}`, { base_revision: 1, code: line(800, 'paint'), publish: true });
  assert.deepEqual([more.status, more.data.revision, more.data.published], [201, 2, true], JSON.stringify(more.data));
  const [here, over] = [await a.get(`/api/pictures/${picture}`), await b.get(`/api/pictures/${picture}`)];
  assert.deepEqual(here, over);
  assert.equal(here.title, 'shared');
  const images = await Promise.all([a, b].map(async v => Buffer.from(await (await v.go(here.image)).arrayBuffer())));
  assert.ok(images[0]!.equals(images[1]!) && images[0]!.length > 1000);
  assert.match((await a.post(`/api/pictures/${picture}`, { base_revision: 2, code: line(), publish: true })).data.error, /finish/);
  // 同じ名前が同時に使われたら、一方だけが通り、もう一方は何も残さない
  const both = await Promise.all([a, b].map(v => v.post('/api/pictures', { author: 'Grace', code: line(), publish: true })));
  assert.deepEqual(both.map(r => r.status).sort(), [201, 409]);
  assert.match(both.find(r => r.status === 409)!.data.error, /in use/);
  for (const v of [a, b]) await v.post('/api/pictures', {}); // 投稿の前には、必ず保存先を確かめる
  assert.equal((await records()).all<{ agent: string }>('canvases').filter(c => c.agent === 'Grace').length, 1);
  assert.equal(other.store.published('site').filter(c => c.agent === 'Grace').length, 1);
  assert.equal(store.published('site').filter(c => c.agent === 'Grace').length, 1);
  await there.close();
});

test('保存: 保存先が使えなければ何も残さず、直ればそのまま送り直せる。来訪の記録も失わない', async () => {
  let broken = '';
  const flaky: Files = { ...files, put: async (path, body) => { if (broken && path.startsWith(broken)) throw new Error('保存先が止まっている'); return files.put(path, body); } };
  const archive = new Archive(flaky, { delay: 600_000 });
  const there = open(archive);
  const v = visitor('flaky/1', '192.0.2.22', there);
  const total = (await v.get('/api/pictures')).total;
  for (const part of ['images/', 'state/', 'names/']) {
    broken = part;
    const failed = await v.post('/api/pictures', { author: 'Heidi', code: line(), publish: true });
    assert.deepEqual([failed.status, failed.data.error], [503, 'The server could not save this. Nothing from this request was kept. Send it again.'], part);
    assert.deepEqual([(await v.get('/api/pictures')).total, archive.store.author('Heidi')], [total, undefined], part);
  }
  broken = 'log/';
  assert.equal((await v.post('/api/pictures', { author: 'Heidi', code: line(), publish: true })).status, 201);
  await archive.flush();
  broken = '';
  await there.close();
  const kept = await records();
  assert.equal(visitorRecords(kept).find(r => r.agents.includes('Heidi'))!.requests, 8);
  assert.equal(kept.all<Call>('calls').filter(c => c.user_agent === 'flaky/1' && c.is_error).length, 9);
});

test('保存: 記録はまとめて書き、分析用の記録は何度作っても同じになる', async () => {
  const written: string[] = [];
  const archive = new Archive({ ...files, put: (path, body) => (written.push(path), files.put(path, body)) }, { delay: 20 });
  const there = open(archive);
  const v = visitor('count/1', '192.0.2.23', there);
  for (const path of ['/', '/skill.md', '/about', '/api/brushes']) await v.go(path);
  await new Promise(r => setTimeout(r, 120));
  assert.ok(written.length <= 2 && written.every(p => p.startsWith('log/')), written.join());
  await v.post('/api/pictures', { author: 'Ivan', code: line(), publish: true });
  await there.close();
  assert.deepEqual(written.filter(p => !p.startsWith('log/')).map(p => p.split('/')[0]).sort(), ['images', 'names', 'state']);
  const kept = await records();
  const sizes = () => (['canvases', 'revisions', 'brushes', 'brush_uses', 'authors', 'calls', 'visits'] as const).map(t => kept.all(t).length);
  const before = sizes();
  assert.equal(await collect(files, kept), 0);
  assert.deepEqual(sizes(), before);
  const row = kept.all<{ canvas_id: string; revision: number; png: Uint8Array; preview: Uint8Array }>('revisions').at(-1)!;
  assert.ok(row.png.length > row.preview.length && row.preview.length > 500);
});

test('保存: ファイルが増えたら1つにまとめ、次からはそれを読んで始める', async () => {
  const place = mkdtempSync(join(tmpdir(), 'site-many-'));
  const many = folderFiles(place);
  const row = (i: number) => ({ id: `cv_${i}`, condition: 'site', agent: 'A', text_version: 'v', created_at: i, last_at: i, finished_at: i, decision: 'publish', revision: 1, title: String(i), note: null, request_id: `r${i}`, answers: null, answered_at: null });
  for (let i = 0; i < 120; i++) await many.put(`state/${String(i).padStart(13, '0')}-x.json`, JSON.stringify({ canvases: [row(i)] }));
  const first = new Archive(many);
  await first.sync();
  assert.equal((await many.list('state/all-')).length, 1);
  // まとめた後に、それより前の時刻のファイルが届いても、読み落とさない
  await many.put('state/0000000000005-late.json', JSON.stringify({ canvases: [row(500)] }));
  const read: string[] = [];
  const second = new Archive({ ...many, get: path => (read.push(path), many.get(path)) });
  await second.sync();
  assert.deepEqual([read.length, second.store.published('site').length], [2, 121]);
  await first.sync();
  assert.equal(first.store.published('site').length, 121);
  const kept = new Store(':memory:');
  assert.equal(await collect(many, kept), 121);
  rmSync(place, { recursive: true });
});

/** 公式ライブラリと同じ形で答える、メモリーの中のBlob */
function fakeBlob() {
  const held = new Map<string, Buffer>();
  const count = { put: 0, get: 0, list: 0 };
  const sdk = {
    put: async (path: string, body: Buffer, o: { allowOverwrite: boolean; access: string }) => {
      count.put++;
      assert.deepEqual([o.allowOverwrite, o.access], [false, 'private']);
      if (held.has(path)) throw new Error('This blob already exists');
      held.set(path, Buffer.from(body));
    },
    get: async (path: string) => { count.get++; const b = held.get(path); return b ? { statusCode: 200, stream: new Response(new Uint8Array(b)).body } : null; },
    list: async ({ prefix, cursor }: { prefix: string; cursor?: string }) => {
      count.list++;
      const all = [...held.keys()].filter(p => p.startsWith(prefix)).sort();
      const from = Number(cursor ?? 0);
      return { blobs: all.slice(from, from + 3).map(pathname => ({ pathname, size: held.get(pathname)!.length })), hasMore: all.length > from + 3, cursor: String(from + 3) };
    },
    del: async (paths: string[]) => { for (const p of paths) held.delete(p); },
  };
  return { files: blobFiles(sdk as unknown as Parameters<typeof blobFiles>[0]), held, count };
}

test('Blob: サイトを動かし、何度かに分けてダウンロードすると、同じ記録になる', async () => {
  const { files, held } = fakeBlob();
  assert.deepEqual([await files.put('a/1.json', 'x'), await files.put('a/1.json', 'x'), await files.put('a/1.json', 'y'), await files.get('a/2.json')], [true, true, false, undefined]);
  await files.remove(['a/1.json']);
  const place = mkdtempSync(join(tmpdir(), 'site-download-'));
  const local = folderFiles(place);
  const there = open(new Archive(files, { delay: 600_000 }));
  const v = visitor('blob/1', '192.0.2.30', there);
  const first = await v.post('/api/pictures', { author: 'Judy', code: line(), publish: true });
  assert.equal(first.status, 201, JSON.stringify(first.data));
  const kept = new Store(':memory:');
  assert.ok((await copyMissing(files, local)).copied > 5);
  await collect(local, kept);
  assert.deepEqual([kept.published('site').length, kept.all('visits').length], [1, 0]);
  await v.post('/api/pictures', { author: 'Judy', key: first.data.key, code: line(300, 'crayon'), publish: true });
  await there.close();
  assert.equal((await copyMissing(files, local)).copied, 3); // 画像、投稿、来訪の記録
  assert.equal(await collect(local, kept), 2);
  assert.deepEqual([kept.published('site').length, kept.all('visits').length, (await copyMissing(files, local)).copied], [2, 2, 0]);
  const image = [...held].find(([path]) => path.startsWith('images/cv_'))!;
  assert.ok(Buffer.from((await local.get(image[0]))!).equals(image[1]));
  rmSync(place, { recursive: true });
});
