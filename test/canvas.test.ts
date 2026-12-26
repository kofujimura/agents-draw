/** 紙の大きさの指定（canvas） */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { decodePng, previewSize } from '../src/png.ts';
import { paintMedia, type MediaStroke } from '../src/media.ts';
import { Renderer, gridLayer, imageLayer, toDocument } from '../src/render.ts';
import { runScript } from '../src/script.ts';
import { Store } from '../src/store.ts';
import { messages } from '../src/texts.ts';
import { openLocalSite } from '../study/local-site.ts';

const dir = mkdtempSync(join(tmpdir(), 'canvas-'));
const site = await openLocalSite(dir);
after(async () => { await site.close(); rmSync(dir, { recursive: true, force: true }); });
const send = async (path: string, body: object) => {
  const r = await fetch(site.origin + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json() as any };
};
const dot = "draw(stroke({ brush: 'plain', points: [[100, 100, 1]], color: '#203040', width: 20, opacity: 1, curve: false }));";
const named = { name: 'code', base: 0, plain: true, named: true, brushes: () => undefined } as const;
const run = (code: string, more = {}) => runScript(code, messages('en'), { ...named, ...more });
const fails = (code: string, wanted: RegExp, more = {}) => assert.throws(() => run(code, more), wanted, code);

test('大きさは省略でき、範囲と面積を調べる', () => {
  assert.equal(run(dot).size, undefined);
  assert.deepEqual(run(`canvas({ width: 800, height: 1250 }); ${dot}`).size, [800, 1250]);
  assert.deepEqual(run(`canvas({ width: 2000, height: 500 }); ${dot}`).size, [2000, 500]);
  for (const size of ['{ width: 99, height: 500 }', '{ width: 500, height: 2001 }', '{ width: 500.5, height: 500 }', "{ width: '500', height: 500 }", '{ width: 500 }', '{ width: NaN, height: 500 }']) fails(`canvas(${size}); ${dot}`, /whole number from 100 to 2000.*received/);
  fails(`canvas({ width: 1001, height: 1000 }); ${dot}`, /at most 1000000.*1001000/);
  fails(`canvas(); ${dot}`, /width, height/);
  fails(`${dot} canvas({ width: 500, height: 500 });`, /once, before draw/);
  fails(`canvas({ width: 500, height: 500 }); canvas({ width: 500, height: 500 }); ${dot}`, /once, before draw/);
  // 描き足すときは、同じ大きさなら書いてもよい
  assert.ok(run(`canvas({ width: 500, height: 400 }); ${dot}`, { base: 1, size: [500, 400] }));
  fails(`canvas({ width: 400, height: 500 }); ${dot}`, /This picture is 500×400/, { base: 1, size: [500, 400] });
  fails(`canvas({ width: 400, height: 500 }); ${dot}`, /This picture is 1000×1000/, { base: 1 });
});

test('自分で canvas という名前を使っているコードは、そのまま動く', () => {
  assert.equal(run(`const canvas = 5; ${dot}`).size, undefined);
  assert.equal(run(`function canvas(o) { return o; } canvas({ width: 1 }); ${dot}`).size, undefined);
});

test('筆の中では大きさを変えられない', () => {
  const code = 'const big = ({ points, color, width = 9, opacity }) => { canvas({ width: 500, height: 500 }); return stroke({ brush: "plain", points, color, width, opacity, curve: false }); }';
  fails(`draw(stroke({ brush: 'b_big', points: [[1, 1, 1]], color: '#000000', width: 5, opacity: 1, curve: false }))`, /not available inside a brush/, { brushes: () => ({ name: 'big', code }) });
});

const mixed: MediaStroke[] = (['pencil', 'crayon', 'paint', 'watercolor', 'plain'] as const).flatMap((tool, i) => [
  { tool, points: [[60, 80 + i * 70, 0.4], [250, 60 + i * 70, 1], [420, 100 + i * 70, 0.7]], color: '#304050', width: 24, seed: 5 + i, opacity: 0.8 },
  { tool, points: [[60 + i * 80, 420, 1], [120 + i * 80, 420, 1], [110 + i * 80, 470, 0.6]], color: '#a04030', width: 0, fill: 30, seed: 50 + i, opacity: 0.8 },
]);
test('紙の大きさを変えても、同じ場所の線と紙の目は同じ画素になる', () => {
  const full = paintMedia(mixed);
  for (const [w, h] of [[500, 500], [800, 1250], [2000, 500], [500, 2000]] as [number, number][]) {
    const other = paintMedia(mixed, undefined, [w, h]);
    assert.equal(other.length, w * h * 3);
    for (let y = 0; y < Math.min(h, 1000); y++) {
      const n = Math.min(w, 1000) * 3;
      assert.ok(Buffer.compare(full.subarray(y * 3000, y * 3000 + n), other.subarray(y * w * 3, y * w * 3 + n)) === 0, `${w}x${h} row ${y}`);
    }
  }
  assert.deepEqual(paintMedia(mixed), full);
});

test('細長い紙でも、紙いっぱいと紙の外の線や面を端まで描く', () => {
  for (const [w, h] of [[2000, 500], [500, 2000], [100, 2000], [2000, 100], [100, 100]] as [number, number][]) {
    for (const fill of [undefined, 0]) for (const tool of ['plain', 'watercolor'] as const) {
      const points = fill === undefined ? [[-50, h / 2, 1], [w + 50, h / 2, 1]] : [[-50, -50, 1], [w + 50, -50, 1], [w + 50, h + 50, 1], [-50, h + 50, 1]];
      const rgb = paintMedia([{ tool, points, color: '#000000', width: fill === undefined ? 2000 : 0, ...(fill === undefined ? {} : { fill }), curve: false, opacity: 1 }], undefined, [w, h]);
      const middle = Math.floor(h / 2) * w;
      // 太い線の縁は紙の端に重なるので、線は左右の端の中ほどで、面は四隅で調べる
      for (const p of fill === undefined ? [middle, middle + w - 1] : [0, w - 1, w * (h - 1), w * h - 1]) assert.ok(rgb[p * 3]! < 200, `${w}x${h} ${tool} ${fill} ${p}`);
    }
  }
  assert.throws(() => paintMedia([], undefined, [1001, 1000]), /too large/);
});

test('サイトに投稿した絵の画像・JSON・ページが、指定した大きさになる', async () => {
  const first = await send('/api/pictures', { author: 'Tall', code: `canvas({ width: 800, height: 1250 }); ${dot.replace('[[100, 100, 1]]', '[[790, 1240, 1]]')}`, publish: false });
  assert.equal(first.status, 201, JSON.stringify(first.data));
  assert.deepEqual([first.data.size, first.data.painted_bbox], [[800, 1250], [780, 1230, 800, 1250]]);
  const wrong = await send(`/api/pictures/${first.data.picture}`, { base_revision: 1, code: `canvas({ width: 500, height: 500 }); ${dot}`, publish: true });
  assert.deepEqual([wrong.status, /800×1250/.test(wrong.data.error)], [400, true]);
  const second = await send(`/api/pictures/${first.data.picture}`, { base_revision: 1, code: dot, publish: true });
  assert.deepEqual([second.status, second.data.size, second.data.painted_bbox], [201, [800, 1250], [90, 90, 800, 1250]], JSON.stringify(second.data));
  const image = decodePng(new Uint8Array(await (await fetch(second.data.image)).arrayBuffer()));
  assert.deepEqual(image.size, [800, 1250]);
  assert.deepEqual((await (await fetch(`${site.origin}/api/pictures/${first.data.picture}`)).json() as any).size, [800, 1250]);
  for (const path of ['/', `/pictures/${first.data.picture}`]) assert.match(await (await fetch(site.origin + path)).text(), /width="800" height="1250"/);

  // 最初の版から描き直すときは、別の大きさにできる
  const again = await send('/api/pictures', { author: 'Again', code: dot, publish: false });
  assert.deepEqual(again.data.size, [1000, 1000]);
  const wide = await send(`/api/pictures/${again.data.picture}`, { base_revision: 0, code: `canvas({ width: 2000, height: 500 }); ${dot}`, publish: true });
  assert.deepEqual([wide.status, wide.data.size], [201, [2000, 500]], JSON.stringify(wide.data));
  assert.match(await (await fetch(`${site.origin}/skill.md`)).text(), /canvas\(\{ width, height \}\)/);
});

test('縮めた画像と方眼も、縦横の比を保つ', async () => {
  assert.deepEqual([previewSize([1000, 1000]), previewSize([800, 1250]), previewSize([2000, 100]), previewSize([200, 100])], [[512, 512], [328, 512], [512, 26], [200, 100]]);
  const renderer = new Renderer();
  after(() => renderer.close());
  const r = await renderer.paint(mixed, undefined, [800, 1250]);
  assert.deepEqual([decodePng(r.png).size, decodePng(r.preview).size], [[800, 1250], [328, 512]]);
  const grid = await renderer.render(toDocument([imageLayer(r.png, [800, 1250]), gridLayer([800, 1250])], [800, 1250]), [800, 1250]);
  assert.deepEqual([grid.preview.readUInt32BE(16), grid.preview.readUInt32BE(20), grid.bbox], [328, 512, [0, 0, 800, 1250]]);
});

test('大きさの欄がない古い記録も、既定の大きさとして開ける', () => {
  const path = join(dir, 'old.sqlite');
  const made = new Store(path);
  const id = made.openCanvas('site', 'Old', 'v');
  made.close();
  const db = new DatabaseSync(path);
  db.exec('ALTER TABLE revisions DROP COLUMN size');
  db.close();
  const store = new Store(path);
  const row = { canvas_id: id, base: 0, format: 'code' as const, content: 'a', layer: '', ids: '{}', bytes: 1, elements: 1, bbox: null, ratio: 0, warnings: '[]', hash: 'h', png: new Uint8Array(1), preview: new Uint8Array(1) };
  assert.equal(store.revision(id, store.addRevision(row).revision)!.size, null);
  store.close();
});

test('opacity と curve は省略でき、1 と false になる', () => {
  const short = "{ brush: 'pencil', points: [[100, 100, 1], [300, 500, 1], [500, 200, 1]], color: '#333333', width: 5";
  const brushes = () => ({ name: 'pencil', code: 'const pencil = ({ points, color, width, opacity, curve }) => stroke({ brush: "plain", points, color, width: opacity === 1 && curve === false ? width : 99 })' });
  assert.deepEqual(run(`draw(stroke(${short} }))`, { brushes }).strokes, run(`draw(stroke(${short}, opacity: 1, curve: false }))`, { brushes }).strokes);
  assert.equal(run(`draw(stroke(${short} }))`, { brushes }).strokes[0]!.width, 5);
  fails(`draw(stroke(${short}, opacity: null }))`, /opacity/, { brushes });
  fails(`draw(stroke(${short}, curve: 1 }))`, /curve/, { brushes });
});
