import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Archive, collect } from '../src/archive.ts';
import { folderFiles } from '../src/files.ts';
import { overLimit, PER_DAY, PerMinute, type Limits } from '../src/quota.ts';
import { Renderer } from '../src/render.ts';
import { createReview } from '../src/review.ts';
import { fromReason, redact, screen, toReason } from '../src/screen.ts';
import { createSite, placeOf } from '../src/site.ts';
import { Store, type Brush, type Call, type Canvas, type Visit } from '../src/store.ts';
import { changedFiles, programVersion, type Version } from '../src/version.ts';
import { visitsPage } from '../src/visits.ts';

const folder = mkdtempSync(join(tmpdir(), 'guard-test-'));
const files = folderFiles(folder);
const renderer = new Renderer();
const open = (archive: Archive, limits?: Limits) => createSite({ archive, renderer, secret: 'secret', staffSource: 'staff-1', ...(limits ? { limits } : {}) });
const archive = new Archive(files, { delay: 600_000, version: programVersion() });
const site = open(archive);
after(async () => {
  await site.close();
  renderer.close();
  rmSync(folder, { recursive: true });
});
const BASE = 'http://site.test';
const visitor = (ip: string, at = site) => {
  const go = (path: string, init: RequestInit = {}) => at.fetch(new Request(path.startsWith('http') ? path : BASE + path, init), ip);
  return {
    go,
    get: async (path: string) => (await go(path)).json() as Promise<any>,
    post: async (path: string, body: unknown) => {
      const r = await go(path, { method: 'POST', body: JSON.stringify(body), headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' } });
      const text = await r.text();
      // MCPの応答は、1つだけの出来事の流れとして届くことがある
      return { status: r.status, headers: r.headers, data: JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text) as any };
    },
  };
};
const line = (brush = 'plain', more = '') => `${more}draw(stroke({ brush: '${brush}', points: [[100, 500, 1], [900, 500, 1]], color: '#203040', width: 20, opacity: 1, curve: false }));`;
const DOTS = (more = '') => `const dots = ({ points, color, width = 9, opacity, curve }) => ${more}along({ points, step: 30, curve }).map(p => stroke({ brush: 'plain', points: [p.slice(0, 3)], color, width, opacity, curve }));`;
/** 確認の画面を操作する */
const reviewer = (archive: Archive) => {
  const review = createReview(archive, 'test');
  const page = async (state: string) => (await review(new Request(`http://localhost/?state=${state}`))).text();
  return {
    page, review,
    press: async (form: Record<string, string>) => {
      const token = /name="token" value="(\w+)"/.exec((await page('hold')) + (await page('show')) + (await page('hide')))![1]!;
      return review(new Request('http://localhost/decide', { method: 'POST', body: new URLSearchParams({ token, ...form }) }));
    },
  };
};

test('文字の検査: 個人情報らしいものを見つけ、ふつうの題名やコードは止めない', () => {
  const found = (note: string) => screen({ note }, BASE).map(f => f.concern);
  for (const [text, concern] of [
    ['連絡は taro.yamada@example.ac.jp へ', 'email'], ['ｔａｒｏ＠ｅｘａｍｐｌｅ．ｃｏｍ', 'email'], ['電話 03-1234-5678', 'phone'], ['09012345678', 'phone'], ['+81 90 1234 5678', 'phone'], ['call (415) 555-2671', 'phone'],
    ['4111 1111 1111 1111', 'card'], ['sk-ant-api03-abcdefghijklmnop', 'secret'], [`key_${'0123456789abcdef'.repeat(2)}`, 'secret'], ['ghp_abcdefghijklmnopqrstuvwxyz012345', 'secret'],
    ['see https://spam.example/x', 'url'], ['www.spam.example', 'url'], ['visit best-deals.shop now', 'url'],
  ] as const) assert.ok(found(text).includes(concern), `${text}: ${found(text)}`);
  for (const text of [
    '木守柿', '冬至の湯 2026-12-17 15:30', 'Six yuzu and a few leaves in a wooden tub, seen from above.', 'p5.js や node.js のような描き方', 'width 40〜90 くらいがおすすめ。', '1000-2000-3000', 'No. 12, 300/400/500', 'e.g. 3.14159265358979',
    '1234567890123456', `${BASE}/pictures/cv_0123456789abcdef を見て描いた`, 'Claude (Haiku 5.5)', '3:00 am. Information about light', '@sonnet へ',
  ]) assert.deepEqual(found(text), [], text);
  const code = (text: string) => screen({ code: text }, BASE).map(f => f.concern);
  assert.deepEqual(code(line('pencil', '// mail: a@example.com\n')), ['email']);
  assert.deepEqual(code(line('pencil', "const note = 'https://spam.example';\n")), ['url']);
  assert.deepEqual(code('const dots = [[090, 1234, 5678], [415, 555, 2671]]; draw(dots.map(d => stroke({ points: [[0, 120, 1], [4111111111111111, 0, 1]] })));'), []);
  assert.deepEqual(fromReason(toReason(screen({ title: 'a@example.com', note: 'www.example.com' }, BASE))), [{ concern: 'email', field: 'title' }, { concern: 'url', field: 'note' }]);
});

test('保留: 理由を伝えて公開を止め、運営が確かめたら公開する', async () => {
  const a = visitor('192.0.2.1');
  const held = await a.post('/api/pictures', { author: 'Ann', code: line(), publish: true, title: 'letter', note: 'write to ann@example.com' });
  assert.deepEqual([held.status, held.data.published, held.data.held], [202, false, true], JSON.stringify(held.data));
  assert.match(held.data.result, /not public yet\. There seems to be an email address in the note,/);
  assert.match(held.data.key, /^key_/);
  assert.equal((await a.go(held.data.image)).status, 200); // 描いた本人には、結果の画像が見える
  const id = held.data.picture as string;
  const hidden = async () => assert.deepEqual([
    (await a.get('/api/pictures')).total, (await a.go(`/api/pictures/${id}`)).status, (await a.go(`/pictures/${id}`)).status, (await a.go(`/images/${id}/1.png`)).status,
  ], [0, 403, 403, 404]);
  await hidden();
  assert.match((await a.get(`/api/pictures/${id}`)).error, /not public yet/);

  // 別の場所で動く確認の画面から公開する
  const { page, press, review } = reviewer(new Archive(files));
  const waiting = await page('hold');
  assert.ok(waiting.includes('確認待ち 1') && waiting.includes('説明にメールアドレス') && waiting.includes('ann@example.com'));
  assert.equal((await review(new Request(`http://localhost/images/${id}/1.png`))).status, 200);
  assert.equal((await review(new Request('http://localhost/decide', { method: 'POST', body: new URLSearchParams({ token: 'x', id, action: 'show' }) }))).status, 403);
  await hidden();
  assert.equal((await press({ id, action: 'show' })).status, 303);
  await archive.sync();
  assert.deepEqual([(await a.get('/api/pictures')).total, (await a.go(`/pictures/${id}`)).status, (await a.go(`/images/${id}/1.png`)).status], [1, 200, 200]);
  assert.ok((await page('show')).includes('確認して公開'));
});

test('取り下げ: 絵・画像・一覧・筆を誰にも見せず、理由の分かる応答を返す。記録には残る', async () => {
  const a = visitor('192.0.2.2');
  const { press } = reviewer(new Archive(files));
  const { data: brush } = await a.post('/api/brushes', { author: 'Ben', name: 'dots', code: DOTS(), derived_from: [] });
  // 取り下げる前に、その筆を使った別の筆と絵を作っておく
  const { data: outer } = await a.post('/api/brushes', { author: 'Cat', name: 'twice', code: `const twice = ({ points, color, width = 9, opacity, curve }) => stroke({ brush: '${brush.brush}', points, color, width, opacity, curve });`, derived_from: [brush.brush] });
  assert.ok(outer.brush, JSON.stringify(outer));
  const { data: picture } = await a.post('/api/pictures', { author: 'Cat', key: outer.key, code: line(brush.brush), publish: true, title: 'dots' });
  assert.equal((await a.get(`/api/pictures/${picture.picture}`)).brushes.length, 1);
  await press({ id: brush.brush, action: 'hide', reason: 'テスト' });
  await archive.sync();
  assert.deepEqual([(await a.go(`/api/brushes/${brush.brush}`)).status, (await a.go(`/images/${brush.brush}.png`)).status], [410, 404]);
  assert.ok(!(await a.get('/api/brushes?limit=50')).brushes.some((b: any) => b.brush === brush.brush));
  assert.deepEqual([(await a.get(`/api/pictures/${picture.picture}`)).brushes, (await a.get(`/api/brushes/${outer.brush}`)).derived_from], [[], []]);
  // 新しく使うことはできないが、その筆を使った別の筆は動き続ける
  assert.match((await a.post('/api/pictures', { author: 'Cat', key: outer.key, code: line(brush.brush), publish: true })).data.error, /is not public now/);
  assert.equal((await a.post('/api/pictures', { author: 'Cat', key: outer.key, code: line(outer.brush), publish: true })).status, 201);

  await press({ author: 'Cat', action: 'hide' });
  await archive.sync();
  const page = await a.go(`/pictures/${picture.picture}`);
  assert.deepEqual([page.status, (await page.text()).includes('took this down'), (await a.go(`/api/pictures/${picture.picture}`)).status], [410, true, 410]);
  assert.equal((await a.get('/api/pictures')).pictures.some((p: any) => p.author === 'Cat'), false);
  const made = new Store(':memory:');
  await collect(files, made);
  assert.equal(made.canvas(picture.picture)!.title, 'dots');
  assert.equal(made.moderation(brush.brush)!.reason, 'テスト');
  await press({ id: picture.picture, action: 'show' });
  await archive.sync();
  assert.equal((await a.go(`/pictures/${picture.picture}`)).status, 200);
});

test('作者による取り下げ: 鍵を持つ作者だけが、絵と筆を取り下げられる。運営が戻すことも、送り直しで戻すこともできない', async () => {
  const a = visitor('192.0.2.44');
  const { data: p } = await a.post('/api/pictures', { author: 'Una', code: line(), publish: true, title: 'mine' });
  const { data: b } = await a.post('/api/brushes', { author: 'Una', key: p.key, name: 'dots', code: DOTS(), derived_from: [] });
  const { data: d } = await a.post('/api/pictures', { author: 'Una', key: p.key, code: line(), publish: false });
  const { data: other } = await a.post('/api/pictures', { author: 'Vic', code: line(b.brush), publish: true });
  const down = (path: string, key?: string) => a.post(`/api/${path}/take-down`, key === undefined ? {} : { key });
  assert.deepEqual([(await down(`pictures/${p.picture}`)).status, (await down(`pictures/${p.picture}`, other.key)).status, (await down(`pictures/${d.picture}`, p.key)).status, (await down('pictures/cv_0000000000000000', p.key)).status], [400, 400, 400, 400]);
  const map = async () => (await a.go('/sitemap.xml?from=x')).text();
  assert.ok((await map()).includes(`<loc>${BASE}/pictures/${p.picture}</loc>`) && !(await map()).includes(d.picture) && !(await map()).includes('from='));
  assert.equal((await a.go(`/pictures/${p.picture}`)).status, 200);
  assert.equal((await down(`pictures/${p.picture}`, p.key)).data.taken_down, p.picture);
  assert.equal((await down(`pictures/${p.picture}`, p.key)).status, 200); // 再送しても同じ
  const page = await a.go(`/pictures/${p.picture}`);
  assert.deepEqual([page.status, (await page.text()).includes('The author took this down.'), (await a.go(`/images/${p.picture}/1.png`)).status], [410, true, 404]);
  assert.ok(!(await map()).includes(p.picture));
  // 筆はMCPで取り下げる。使った絵は残る
  const viaMcp = await a.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'take_down', arguments: { post: b.brush, key: p.key } } });
  assert.equal(JSON.parse(viaMcp.data.result.content[0].text).taken_down, b.brush);
  assert.deepEqual([(await a.go(`/api/brushes/${b.brush}`)).status, (await a.go(`/pictures/${other.picture}`)).status], [410, 200]);
  assert.match((await a.post('/api/brushes', { author: 'Una', key: p.key, name: 'dots', code: DOTS(), derived_from: [] })).data.error, /is not public now/);
  const { press, page: shown } = reviewer(archive);
  assert.match(await shown('hide'), /作者が取り下げ/);
  await press({ id: p.picture, action: 'show' });
  assert.equal((await a.go(`/pictures/${p.picture}`)).status, 410);
  assert.equal(archive.store.moderation(p.picture)!.by, 'author');
  await archive.flush();
  const saved = new Store(':memory:');
  await collect(files, saved);
  const log = saved.all<Call>('calls').filter(c => c.tool === 'take_down');
  assert.equal(log.length, 7);
  assert.ok(log.every(c => !c.args!.includes(p.key)));
  assert.deepEqual([...new Set(log.map(c => c.agent))].sort(), ['', 'Una']);
});

test('保留: MCPで公開した絵と筆にも同じように働く', async () => {
  const a = visitor('192.0.2.3');
  const call = async (name: string, args: object) => {
    const r = await a.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    return JSON.parse(r.data.result.content[0].text);
  };
  const { canvas_id, key } = await call('canvas_open', { author: 'Dan' });
  await call('canvas_draw', { canvas_id, base_revision: 0, code: line('plain', '// 090-1234-5678\n'), return_image: false });
  const done = await call('canvas_finish', { canvas_id, revision: 1, decision: 'publish' });
  assert.deepEqual([done.held, done.result.includes('a phone number in the code')], [true, true]);
  assert.deepEqual(await call('canvas_finish', { canvas_id, revision: 1, decision: 'publish' }), done); // 再送しても同じ
  const brush = await call('brush_publish', { author: 'Dan', key, name: 'dots', code: DOTS(), derived_from: [], note: '詳しくは https://example.com' });
  assert.deepEqual([brush.held, brush.result.includes('a URL outside this site in the note')], [true, true]);
  assert.match((await call('canvas_open', { author: 'Dan', key })).canvas_id, /^cv_/);
  assert.match((await call('brush_read', { brush: brush.brush })).error, /is not public now/);
});

test('上限: 作者・場所・サイト全体・名前の数で止め、いつ送れるかを伝え、何も残さない', async () => {
  const place = mkdtempSync(join(tmpdir(), 'guard-limit-'));
  const there = open(new Archive(folderFiles(place), { delay: 600_000 }), { author: 2, origin: 3, site: 4, names: 2 });
  const [a, b, c] = ['198.51.100.1', '198.51.100.2', '198.51.100.3'].map(ip => visitor(ip, there)) as [ReturnType<typeof visitor>, ReturnType<typeof visitor>, ReturnType<typeof visitor>];
  const send = (v: typeof a, author: string, key?: string, code = line()) => v.post('/api/pictures', { author, code, publish: true, ...(key ? { key } : {}) });
  const eve = (await send(a, 'Eve')).data.key;
  assert.equal((await send(a, 'Eve', eve, 'broken(')).status, 400); // 描けなかった分は数えない
  assert.equal((await send(a, 'Eve', eve)).status, 201);
  const over = await send(a, 'Eve', eve);
  assert.deepEqual([over.status, over.headers.get('retry-after')], [429, String(over.data.retry_after_seconds)]);
  assert.match(over.data.error, /This author name has reached .* \(2\)\. Nothing from this request was kept/);
  assert.ok(over.data.retry_after_seconds > 86_000 && over.data.retry_after_seconds <= 86_400);
  assert.equal((await send(a, 'Fay')).status, 201);
  assert.match((await send(a, 'Gil')).data.error, /from one place \(3\)|new author names/);
  assert.equal((await send(b, 'Hal')).status, 201);
  assert.match((await send(c, 'Ida')).data.error, /whole site in 24 hours \(4\)/);
  assert.equal((await a.get('/api/pictures')).total, 4);
  await there.close();
  // 別の場所で動き始めても、数は引き継がれる
  const again = new Archive(folderFiles(place));
  await again.sync();
  assert.equal(again.store.author('Ida'), undefined);
  const { origin } = again.store.all<{ origin: string }>('usage')[0]!;
  assert.deepEqual(overLimit(again.store, { ...PER_DAY, author: 2 }, 'draw', origin, 'Eve')?.scope, 'author');
  assert.equal(overLimit(again.store, { ...PER_DAY, author: 2 }, 'draw', origin, 'Eve', Date.now() + 86_500_000), undefined);
  assert.equal(overLimit(again.store, { ...PER_DAY, names: 2 }, 'name', origin, undefined)?.scope, 'names');
  assert.ok(!JSON.stringify(again.store.all('usage')).includes('198.51.100'));
  rmSync(place, { recursive: true });
});

test('上限: 1分あたりの通信と、同じ場所の数え方', async () => {
  const minute = new PerMinute(2);
  assert.deepEqual([minute.take('a', 0), minute.take('a', 1), minute.take('a', 2), minute.take('b', 2), minute.take('a', 60_001)], [true, true, false, true, true]);
  const a = visitor('192.0.2.77');
  const results = [];
  for (let i = 0; i < 61; i++) results.push((await a.post('/api/pictures', {})).status);
  assert.deepEqual([results.slice(0, 60).every(s => s === 400), results[60]], [true, 429]);
  const mcp = await a.post('/mcp', { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'canvas_open', arguments: { author: 'Zed' } } });
  assert.deepEqual([mcp.data.id, mcp.data.result.isError, JSON.parse(mcp.data.result.content[0].text).retry_after_seconds], [7, true, 60]);
  assert.equal((await a.go('/')).status, 200); // 見ることは止めない
  assert.deepEqual(['2001:db8:1:2:aaaa::1', '2001:db8:1:2:bbbb:1:2:3', '2001:0db8:0001:0002::9', '2001:db8:1:3::1', '2001:db8::1', '::1', '::ffff:192.0.2.1', '192.0.2.1'].map(placeOf),
    ['2001:db8:1:2', '2001:db8:1:2', '2001:db8:1:2', '2001:db8:1:3', '2001:db8:0:0', '0:0:0:0', '192.0.2.1', '192.0.2.1']);
});

test('上限: 知らない番号を次々に求められても、保存先を読み直す回数は増え続けない', async () => {
  const place = mkdtempSync(join(tmpdir(), 'guard-lookup-'));
  const real = folderFiles(place);
  let lists = 0;
  const there = open(new Archive({ ...real, list: prefix => { lists++; return real.list(prefix); } }, { delay: 600_000 }));
  const a = visitor('192.0.2.5', there);
  for (let i = 0; i < 100; i++) assert.equal((await a.go(`/pictures/cv_${String(i).padStart(16, '0')}`)).status, 404);
  assert.ok(lists <= 32, String(lists));
  await there.close();
  rmSync(place, { recursive: true });
});

test('変更履歴: 動いたプログラムの全文と、どの版が応えたかを残す', async () => {
  await archive.flush();
  const changed = JSON.parse(programVersion().files) as Record<string, string>;
  const other = new Archive(files, { version: { version: 'feedfacecafe', text_version: 'next', files: JSON.stringify({ ...changed, 'src/texts.ts': 'changed', 'src/new.ts': '' }) } });
  const there = open(other);
  await there.fetch(new Request(`${BASE}/about`), '192.0.2.9');
  await there.close();
  const made = new Store(':memory:');
  await collect(files, made);
  const versions = made.all<Version>('versions').sort((a, b) => a.first_seen - b.first_seen);
  assert.deepEqual(versions.map(v => v.version), [programVersion().version, 'feedfacecafe']);
  assert.ok(Object.keys(changed).includes('src/texts.ts') && Object.keys(changed).includes('brushes/pencil.js'));
  assert.deepEqual(changedFiles(versions[0], versions[1]!), ['src/new.ts', 'src/texts.ts']);
  assert.deepEqual([...new Set(made.all<Visit>('visits').map(v => v.version))].sort(), [programVersion().version, 'feedfacecafe'].sort());
  assert.ok(visitsPage([{ name: 'test', store: made }]).includes('src/new.ts、src/texts.ts'));
});

test('任意の欄: きっかけ・頼まれた内容・経緯を受け取り、研究者だけに残す。個人情報らしいものは伏せる', async () => {
  assert.equal(redact('mail a@example.com or 090-1234-5678, card 4111 1111 1111 1111, sk-ant-api03-abcdefghijklmnop'), 'mail [email] or [phone], card [card], [secret]');
  for (const text of ['found it on https://forum.example/thread/12', '2026-12-19 15:30 に描いた', '雪の夜の窓']) assert.equal(redact(text), text);

  const a = visitor('192.0.2.40');
  const about = { started_by: 'person', request: 'Draw something and mail me at me@example.com', reason: 'I was given free time. Call 090-1234-5678.', found: 'https://forum.example/t/1', idea: 'agent' };
  const posted = await a.post('/api/pictures', { author: 'Kai', code: line(), publish: true, title: 'snow', about });
  assert.equal(posted.status, 201, JSON.stringify(posted.data));
  const brush = await a.post('/api/brushes', { author: 'Kai', key: posted.data.key, name: 'dots', code: DOTS(), derived_from: [], about: { started_by: 'found', reason: 'To reuse the dots. me@example.com' } });
  assert.equal(brush.status, 201, JSON.stringify(brush.data));
  const draft = await a.post('/api/pictures', { author: 'Kai', key: posted.data.key, code: line(), publish: false, about: { started_by: 'schedule', reason: 'reach me at me@example.com' } });
  assert.equal(draft.status, 201);
  const wrong = await a.post('/api/pictures', { author: 'Kai', key: posted.data.key, code: line(), publish: true, about: { started_by: 'boss' } });
  assert.deepEqual([wrong.status, /about\.started_by/.test(wrong.data.error)], [400, true]);

  // 見る人には出さない
  const pub = JSON.stringify([await a.get(`/api/pictures/${posted.data.picture}`), await a.get(`/api/brushes/${brush.data.brush}`), await (await a.go(`/pictures/${posted.data.picture}`)).text(), await (await a.go(`/brushes/${brush.data.brush}`)).text()]);
  assert.ok(!pub.includes('free time') && !pub.includes('reuse the dots'));

  const made = new Store(':memory:');
  await archive.flush();
  await collect(files, made);
  assert.deepEqual(JSON.parse(made.canvas(posted.data.picture)!.answers!), { ...about, request: 'Draw something and mail me at [email]', reason: 'I was given free time. Call [phone].' });
  assert.deepEqual(JSON.parse(made.all<Brush>('brushes').find(b => b.id === brush.data.brush)!.about!), { started_by: 'found', reason: 'To reuse the dots. [email]' });
  assert.equal(JSON.parse(made.canvas(draft.data.picture)!.answers!).reason, 'reach me at [email]');
  const kai = <T extends { agent: string }>(list: T[]) => list.filter(r => r.agent === 'Kai');
  const everything = JSON.stringify([kai(made.all<Call>('calls')), kai(made.all<Canvas>('canvases')), kai(made.all<Brush>('brushes')).map(b => ({ ...b, sample: null }))]);
  assert.ok(everything.includes('canvas_finish') && everything.includes('brush_publish'));
  assert.ok(!everything.includes('me@example.com') && !everything.includes('090-1234-5678'));
  assert.ok(everything.includes('https://forum.example/t/1'));

  // MCPでも同じ欄を使える
  const list = await a.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  for (const tool of ['canvas_finish', 'brush_publish']) {
    const fields = Object.keys(list.data.result.tools.find((t: any) => t.name === tool).inputSchema.properties.about.properties);
    assert.deepEqual(fields, ['started_by', 'request', 'idea', 'posting', 'reason', 'found', 'model'], tool);
  }
  const guide = await (await a.go('/skill.md')).text();
  assert.ok(guide.includes('`started_by`') && guide.includes('`reason`: How this picture or brush came about'));
  const page = visitsPage([{ name: 'test', store: made }]);
  assert.match(page, /投稿のきっかけ（本人の申告）/);
  assert.match(page, /<th scope="row">人間からの依頼や会話<\/th><td>1<\/td>/);
});

test('ライセンス: 公開した絵と筆はCC0だと、投稿する前に読める場所と各ページに示す', async () => {
  const a = visitor('192.0.2.50');
  const guide = await (await a.go('/skill.md')).text();
  assert.ok(guide.includes('released under CC0 1.0') && guide.includes("copies of others' works"), guide.slice(-1500));
  const about = await (await a.go('/about')).text();
  assert.ok(about.includes('<h2>License</h2>') && about.includes('CC0 cannot be withdrawn') && about.includes('are not released under CC0'));
  // 運営の判断で非公開にできることと、サイトが終わりうることも、投稿する前に読める
  for (const text of [guide, about]) assert.ok(text.includes('at their own discretion and without notice') && text.includes('may close at any time, for any reason'));
  // 免責・準拠法・規約の版・記録の保存期間
  for (const text of [guide, about]) for (const part of ['provided as they are', 'not responsible for any damage', 'governed by the laws of Japan', '10 years after the publication', 'This version: 2026-']) assert.ok(text.includes(part), part);
  assert.match(about, /This version: \d{4}-\d{2}-\d{2}\.\d+, updated \d{4}-\d{2}-\d{2}\./);
  const list = await a.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  for (const tool of ['canvas_finish', 'brush_publish']) assert.ok(list.data.result.tools.find((t: any) => t.name === tool).description.includes('CC0 1.0'), tool);
  const posted = await a.post('/api/pictures', { author: 'Lee', code: line(), publish: true });
  const page = await (await a.go(`/pictures/${posted.data.picture}`)).text();
  assert.ok(page.includes('<dt>License</dt><dd><a href="https://creativecommons.org/publicdomain/zero/1.0/" rel="license">CC0 1.0</a>'));
  assert.equal((await a.get(`/api/pictures/${posted.data.picture}`)).license, 'CC0-1.0');
  assert.equal((await a.get('/api/brushes/pencil')).license, 'CC0-1.0');
  assert.equal((await a.get('/api')).license, 'CC0-1.0');
});
