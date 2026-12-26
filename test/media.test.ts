import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Resvg } from '@resvg/resvg-js';
import { MEDIA_TOOLS, paintMedia, type MediaStroke, type MediaTool } from '../src/media.ts';
import { encodePng, shrink } from '../src/png.ts';
import { imageLayer, Renderer, RenderTimeout, toDocument } from '../src/render.ts';

const renderer = new Renderer();
after(() => renderer.close());

const stroke = (tool: MediaTool, points: number[][], extra: Partial<MediaStroke> = {}): MediaStroke => ({ tool, points, color: '#204060', width: 60, ...extra });
/** 範囲内の暗さの平均（0＝白、1＝黒） */
function darkness(rgb: Uint8Array, [x0, y0, x1, y1]: [number, number, number, number]) {
  let sum = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let c = 0; c < 3; c++) sum += 255 - rgb[(y * 1000 + x) * 3 + c]!;
  return sum / ((x1 - x0) * (y1 - y0) * 3 * 255);
}

for (const tool of MEDIA_TOOLS) {
  test(`${tool}: 筆圧が高いほど濃く、太くなる。筆圧0では何も描かない`, () => {
    const [none, light, hard] = [0, 0.3, 1].map(p => paintMedia([stroke(tool, [[100, 500, p], [900, 500, p]])])) as [Uint8Array, Uint8Array, Uint8Array];
    assert.equal(darkness(none, [0, 0, 1000, 1000]), 0);
    assert.ok(darkness(light, [200, 495, 800, 505]) < darkness(hard, [200, 495, 800, 505]));
    assert.ok(darkness(light, [200, 520, 800, 528]) < darkness(hard, [200, 520, 800, 528]));
    assert.equal(darkness(hard, [0, 0, 1000, 450]), 0);
  });

  test(`${tool}: 同じ入力から同じ画像ができ、線の位置は指定どおり`, () => {
    const strokes = [stroke(tool, [[200, 200, 1], [500, 700, 1], [800, 200, 1]], { width: 20 })];
    const image = paintMedia(strokes);
    assert.deepEqual(image, paintMedia(strokes));
    for (const [x, y] of [[200, 200], [500, 700], [800, 200]] as const) assert.ok(darkness(image, [x - 5, y - 5, x + 5, y + 5]) > 0.2, `${x},${y}`);
  });
}

test('同じ点を2回続けると角になり、間隔が不ぞろいな点でも線がはみ出さない', () => {
  const corner = paintMedia([stroke('paint', [[200, 800, 1], [800, 800, 1], [800, 800, 1], [800, 200, 1]], { width: 10 })]);
  assert.equal(darkness(corner, [0, 810, 1000, 1000]), 0);
  assert.equal(darkness(corner, [810, 0, 1000, 1000]), 0);
  const uneven = paintMedia([stroke('paint', [[100, 500, 1], [880, 500, 1], [900, 490, 1], [900, 100, 1]], { width: 10 })]);
  assert.equal(darkness(uneven, [940, 0, 1000, 1000]), 0);
});

test('水彩は下の色が透け、絵の具は下の色を隠す', () => {
  const under = stroke('paint', [[500, 100, 1], [500, 900, 1]], { color: '#000000', width: 100 });
  const over = (tool: MediaTool) => paintMedia([under, stroke(tool, [[100, 500, 1], [900, 500, 1]], { color: '#ffee00', width: 100 })]);
  assert.ok(darkness(over('watercolor'), [480, 480, 520, 520]) > 0.85);
  assert.ok(darkness(over('paint'), [480, 480, 520, 520]) < 0.6);
});

test('描画結果の範囲と大きさ。格子の下に敷いても画素が変わらない', async () => {
  const r = await renderer.paint([stroke('paint', [[200, 300, 1], [600, 300, 1]], { width: 100 })]);
  const [x0, y0, x1, y1] = r.bbox!;
  assert.ok(x0 >= 148 && y0 >= 248 && x1 <= 652 && y1 <= 352, JSON.stringify(r.bbox));
  assert.ok(x1 - x0 > 420 && r.ratio > 0.03 && r.ratio < 0.06);
  assert.deepEqual([r.png.readUInt32BE(16), r.preview.readUInt32BE(16)], [1000, 512]);
  const direct = paintMedia([stroke('paint', [[200, 300, 1], [600, 300, 1]], { width: 100 })]);
  const { pixels } = new Resvg(toDocument([imageLayer(r.png)]), { font: { loadSystemFonts: false } }).render();
  for (let p = 0; p < 1_000_000; p += 7) for (let c = 0; c < 3; c++) if (pixels[p * 4 + c] !== direct[p * 3 + c]) assert.fail(`画素 ${p}`);
  assert.equal((await renderer.paint([stroke('paint', [[-500, -500, 1]])])).bbox, null);
});

test('縮小しても明るさは変わらない', () => {
  assert.deepEqual([...new Set(shrink(new Uint8Array(3_000_000).fill(200), [1000, 1000], [512, 512]))], [200]);
  assert.equal(encodePng(new Uint8Array(12), [2, 2]).readUInt32BE(16), 2);
});

test('重い描画は時間切れで止まり、次の描画は続けられる', async () => {
  const slow = new Renderer(1500);
  await slow.paint([stroke('pencil', [[1, 1, 1]])]);
  const heavy = Array.from({ length: 2000 }, () => stroke('watercolor', [[0, 0, 1], [1000, 1000, 1], [0, 1000, 1]], { width: 300 }));
  await assert.rejects(slow.paint(heavy), RenderTimeout);
  assert.ok((await slow.paint([stroke('pencil', [[500, 500, 1]])])).bbox);
  slow.close();
});
