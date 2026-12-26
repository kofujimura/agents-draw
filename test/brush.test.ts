import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contained, fingerprint } from '../src/lineage.ts';
import { runScript, ScriptError, type BrushSource } from '../src/script.ts';
import { messages } from '../src/texts.ts';

const DOT = `return stroke({ tool: 'paint', points: [[0, 0, 1], [size, 0, 1]], color, width: 10, curve: false });`;
const shelf: Record<string, BrushSource> = {
  b_dot: { name: 'dot', code: `// 点\nconst base = '#112233';\nfunction dot(size = 20, color = base) { ${DOT} }` },
  b_row: { name: 'row', code: `const row = (n = 3) => range(n).map(i => at({ x: i * 30 }, useBrush('b_dot')()));` },
  b_rnd: { name: 'rnd', code: `const rnd = () => at({ x: Math.random() * 100 }, useBrush('b_dot')());` },
  b_bad: { name: 'bad', code: `const bad = () => {\n  return foo;\n};` },
  b_loop: { name: 'loop', code: `const loop = () => useBrush('b_loop')();` },
};
const library = (id: string) => (Object.hasOwn(shelf, id) ? shelf[id] : undefined);
const run = (code: string) => runScript(code, messages('ja'), { name: 'code', base: 0, brushes: library });
const draft = (name: string, code: string) => runScript('', messages('ja'), { name: 'code', base: 0, brushes: library, draft: { name, code } });
const error = (f: () => unknown) => {
  try { f(); } catch (e) { assert.ok(e instanceof ScriptError, String(e)); return e.message; }
  return '';
};

test('筆: 関数として使え、使った回数が残る', () => {
  const { strokes, uses } = run(`const dot = useBrush('b_dot'); draw([dot(), at({ x: 100, y: 50 }, dot(40, '#ff0000'))]); draw(useBrush('b_row')(2));`);
  assert.deepEqual(strokes.map(s => [s.points.at(-1)![0], s.color]), [[20, '#112233'], [140, '#ff0000'], [20, '#112233'], [50, '#112233']]);
  assert.deepEqual(uses, [{ by: 'code', brush: 'b_dot', calls: 2 }, { by: 'code', brush: 'b_row', calls: 1 }, { by: 'b_row', brush: 'b_dot', calls: 2 }]);
});

test('筆: 使う側の変数や乱数に左右されない', () => {
  const x = (code: string) => run(code).strokes.at(-1)!.points[0]![0];
  const alone = x(`draw(useBrush('b_rnd')());`);
  assert.equal(x(`const base = 5, dot = 3; range(9).map(() => Math.random()); for (let i = 0; i < 4; i++) Math.random(); draw(useBrush('b_rnd')());`), alone);
  assert.notEqual(x(`const r = useBrush('b_rnd'); draw([r(), r()]);`), alone);
});

test('筆: 誤りの場所に、筆の番号が入る', () => {
  assert.match(error(() => run(`\n\ndraw(useBrush('b_bad')());`)), /foo は定義されていません。（b_bad の 2行/);
  assert.match(error(() => run(`draw(useBrush('b_none')());`)), /筆 "b_none" はありません.*code の 1行/);
  for (const id of ["''", '5', 'undefined', "'constructor'"]) assert.match(error(() => run(`useBrush(${id})`)), /はありません/);
  assert.match(error(() => run(`draw(useBrush('b_loop')());`)), /深すぎます/);
  assert.match(error(() => runScript(`useBrush('b_dot')`, messages('ja'), { name: 'code', base: 0 })), /useBrush は定義されていません/);
});

test('筆: 公開前に、引数なしで呼んで調べる', () => {
  const { strokes, params, uses } = draft('twig', `function helper() { return useBrush('b_dot')(); }\nfunction twig(length = 80, { lean = 0 } = {}) { return [helper(), at({ y: lean + length }, helper())]; }`);
  assert.deepEqual([strokes.length, params], [2, 'length = 80, { lean = 0 } = {}']);
  assert.deepEqual(uses, [{ by: '', brush: 'b_dot', calls: 2 }]);
  assert.match(error(() => draft('a', 'function b() {}')), /a という名前の関数がありません/);
  assert.match(error(() => draft('a', 'function a() { range(3); }')), /a\(\) が、線も面も返しませんでした/);
  assert.match(error(() => draft('a', 'const a = () => [];')), /線も面も返しませんでした/);
  assert.match(error(() => draft('a', `const a = () => { draw(useBrush('b_dot')()); };`)), /筆の中では draw は使えません.*code の 1行/);
  assert.match(error(() => draft('a', 'const a = x => x.length;')), /値がないか/);
  assert.match(error(() => draft('a', 'const a = () => ;')), /構文エラー.*code の 1行/);
  assert.match(error(() => draft('a', 'const a = () => a();')), /深すぎます/);
  assert.match(error(() => draft('a', 'while (true) {} function a() {}')), /処理が長すぎる/);
  assert.match(error(() => draft('a', `const a = () => useBrush('')();`)), /はありません/);
});

test('筆: 書き写しを、名前や数値を変えても見つける', () => {
  const original = `const leaf = (size = 30) => range(5).map(i => at({ rotate: i * 72 }, fill({ tool: 'paint', points: [[0, 0, 1], [size, 5, 0.5], [size * 2, 0, 0.2]], color: '#336633', curve: true })));`;
  const copy = `// 自分の絵\nconst k = 3; const petal = (w = 99) => range(8).map(n => at({ rotate: n * 45 }, fill({ tool: 'crayon', points: [[1, 2, 0.4], [w, 9, 0.1], [w * 3, 4, 0.9]], color: '#ff00ff', curve: false }))); draw(petal());`;
  const other = `for (let y = 0; y < 900; y += 40) draw(stroke({ tool: 'watercolor', points: [[0, y, 0.5], [1000, y + Math.random() * 20, 0.5]], color: '#88aacc', width: 60, curve: true }));`;
  assert.equal(contained(fingerprint(original), fingerprint(copy)), 1);
  assert.ok(contained(fingerprint(original), fingerprint(other))! < 0.2);
  assert.equal(contained(fingerprint('const a = 1;'), fingerprint(copy)), null);
});
