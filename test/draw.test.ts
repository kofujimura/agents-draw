import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Resvg } from '@resvg/resvg-js';
import { Renderer, RenderTimeout, toDocument } from '../src/render.ts';
import { strokesToLayer } from '../src/strokes.ts';
import { sanitizeSvg, SvgError } from '../src/svg.ts';
import { messages } from '../src/texts.ts';

const m = messages('ja');
const renderer = new Renderer();
after(() => renderer.close());

const pixel = (layers: string[], x: number, y: number) => {
  const { pixels, width } = new Resvg(toDocument(layers), { font: { loadSystemFonts: false }, background: '#ffffff' }).render();
  return [...pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)];
};
const clean = (svg: string, inherited = {}) => sanitizeSvg(svg, inherited, m);

test('線・点・塗り・重なり順', () => {
  const layer = strokesToLayer([
    { points: [[100, 100], [300, 100], [300, 300], [100, 300]], color: '#000000', width: 0, fill: '#ff0000' },
    { points: [[200, 200]], color: '#0000ff', width: 40 },
    { points: [[500, 500], [900, 500]], color: '#00ff00', width: 20 },
  ]);
  assert.deepEqual(pixel([layer], 120, 120), [255, 0, 0]);
  assert.deepEqual(pixel([layer], 200, 200), [0, 0, 255]);
  assert.deepEqual(pixel([layer], 700, 500), [0, 255, 0]);
  assert.deepEqual(pixel([layer], 700, 520), [255, 255, 255]);
});

test('smooth は指定した点をすべて通る', () => {
  const points = [[100, 800], [300, 200], [500, 800], [700, 200], [900, 800]];
  const layer = strokesToLayer([{ points, color: '#000000', width: 10, smooth: true }]);
  for (const [x, y] of points as [number, number][]) assert.deepEqual(pixel([layer], x, y), [0, 0, 0]);
  const ring = [[500, 200], [800, 500], [500, 800], [200, 500], [500, 200]];
  assert.match(strokesToLayer([{ points: ring, color: '#000000', width: 1, smooth: true }]), /Z"/);
});

test('SVG: 危険な内容を拒否する', () => {
  const rejected = [
    '<image href="https://example.com/a.png"/>',
    '<image href="data:image/png;base64,AAAA"/>',
    '<script>alert(1)</script>',
    '<style>rect{fill:url(https://example.com/a)}</style>',
    '<foreignObject><p>a</p></foreignObject>',
    '<use href="#a"/>',
    '<filter id="f"/>',
    '<rect width="10" height="10" onclick="alert(1)"/>',
    '<rect width="10" height="10" ONLOAD="alert(1)"/>',
    '<linearGradient id="a" href="https://example.com/#g"/>',
    '<linearGradient id="a" xlink:href="#b"/>',
    '<rect width="10" height="10" fill="url(https://example.com/a.svg#g)"/>',
    '<rect width="10" height="10" style="fill:URL( file:///etc/passwd )"/>',
    '<rect width="10" height="10" fill="url(#missing)"/>',
    '<!DOCTYPE svg [<!ENTITY a "aaaa">]><rect width="10" height="10"/>',
    '<text>&a;</text>',
    '<g><svg viewBox="0 0 1 1"><rect width="1" height="1"/></svg></g>',
    '<rect width="10" height="10"',
    '<g></rect>',
    'こんにちは',
    '',
    '<title>a</title>',
    '<svg viewBox="0 0 0 0"><rect width="1" height="1"/></svg>',
  ];
  for (const svg of rejected) assert.throws(() => clean(svg), SvgError, svg);
});

test('SVG: エラーに場所が入る', () => {
  assert.throws(() => clean('<rect width="1" height="1"/>\n<image/>'), /<image> は使えません。（svg の 2行/);
});

test('SVG: 許可した内容はそのまま描ける', () => {
  const layer = clean(`<?xml version="1.0"?><!-- c --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <title>消える</title><defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/><stop offset="1" stop-color="#f00"/></linearGradient></defs>
    <rect class="a" x="0" y="0" width="50" height="50" style="fill: url('#g'); cursor: pointer"/></svg>`);
  assert.equal(layer.elements, 1);
  assert.deepEqual(pixel([layer.svg], 250, 250), [255, 0, 0]);
  assert.deepEqual(pixel([layer.svg], 750, 750), [255, 255, 255]);
  assert.doesNotMatch(layer.svg, /消える|class|cursor/);
  assert.equal(layer.warnings.length, 2);
});

test('SVG: 前の版で定義した id を参照でき、同じ id を定義し直すと新しいほうを使う', () => {
  const gradient = (color: string) => `<linearGradient id="g"><stop offset="0" stop-color="${color}"/></linearGradient>`;
  const first = clean(gradient('#ff0000'));
  const second = clean('<rect width="1000" height="1000" fill="url(#g)"/>', first.ids);
  assert.deepEqual(pixel([first.svg, second.svg], 500, 500), [255, 0, 0]);
  const third = clean(`${gradient('#0000ff')}<rect width="500" height="1000" fill="url(#g)"/>`, first.ids);
  assert.deepEqual(pixel([first.svg, second.svg, third.svg], 100, 500), [0, 0, 255]);
  assert.deepEqual(pixel([first.svg, second.svg, third.svg], 900, 500), [255, 0, 0]);
});

test('SVG: 特殊な id と文字を安全に扱う', () => {
  const layer = clean('<rect id="__proto__" width="1" height="1" fill="a&quot;&lt;b"/><text>&lt;script&gt;</text>');
  assert.match(layer.svg, /id="i[0-9a-f]{10}-0"/);
  assert.doesNotMatch(layer.svg, /<script|a"</);
});

test('描画結果の範囲・面積と画像の大きさ', async () => {
  const r = await renderer.render(toDocument(['<rect x="100" y="200" width="500" height="100"/>']));
  assert.deepEqual(r.bbox, [100, 200, 600, 300]);
  assert.equal(r.ratio, 0.05);
  assert.equal(r.png.readUInt32BE(16), 1000);
  assert.equal(r.preview.readUInt32BE(16), 512);
  assert.equal((await renderer.render(toDocument([]))).bbox, null);
});

test('日本語の文字を描ける', async () => {
  const layer = clean('<text x="100" y="500" font-size="200" font-family="Comic Sans MS">絵A</text>');
  const r = await renderer.render(toDocument([layer.svg]));
  assert.ok(r.bbox && r.bbox[2] - r.bbox[0] > 280, JSON.stringify(r.bbox));
});

test('半透明の線は、交差しても1筆の中では濃くならない', () => {
  const points = [[100, 500], [900, 500], [500, 100], [500, 900]];
  const layer = strokesToLayer([{ points, color: '#000000', width: 60, opacity: 0.5 }]);
  assert.deepEqual(pixel([layer], 500, 500), pixel([layer], 200, 500));
  const filled = strokesToLayer([{ points: [[100, 100], [900, 100], [900, 900]], color: '#ff0000', width: 60, opacity: 0.5, fill: '#ff0000' }]);
  assert.deepEqual(pixel([filled], 880, 500), pixel([filled], 700, 400));
});

test('時間切れになった描画を止め、次の描画は続けられる', async () => {
  const slow = new Renderer(1500);
  await slow.render(toDocument([]));
  const heavy = '<rect width="1000" height="1000" opacity=".5"/>'.repeat(1000);
  await assert.rejects(slow.render(toDocument([heavy])), RenderTimeout);
  assert.ok((await slow.render(toDocument(['<rect width="10" height="10"/>']))).bbox);
  slow.close();
});

test('半透明の大きな線を500本重ねても、制限時間に収まる', async () => {
  const strokes = Array.from({ length: 500 }, (_, i) => ({ points: [[0, i * 2], [1000, 1000 - i * 2]], color: '#336699', width: 300, opacity: 0.1 }));
  assert.ok((await renderer.render(toDocument([strokesToLayer(strokes)]))).bbox);
});
