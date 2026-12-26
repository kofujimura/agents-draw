/** Can every pixel be given any color? Posts a noise image of 1000x1000 independent colors as dots, through the public interface, and compares. node spontaneity/any-image.ts */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodePng } from '../src/png.ts';
import { openLocalSite } from '../study/local-site.ts';
const N = 1000, PER = 30_000;
// a color for each pixel that has no visible order; whole numbers below 2^53, so both sides compute the same
const color = (i: number) => { const v = (((i * 7919 + 12345) % 1000003) * 104729 + i * 31) % 16777216; return v; };
const want = new Uint8Array(N * N * 3);
for (let i = 0; i < N * N; i++) { const v = color(i); want.set([v >> 16, (v >> 8) & 255, v & 255], i * 3); }
const dir = mkdtempSync(join(tmpdir(), 'any-'));
const site = await openLocalSite(dir);
let a: any, bytes = 0, requests = 0;
for (let from = 0; from < N * N; from += PER) {
  const code = `draw(range(${Math.min(PER, N * N - from)}).map(k=>{const i=k+${from},v=(((i*7919+12345)%1000003)*104729+i*31)%16777216;return stroke({brush:'plain',points:[[i%1000+0.5,Math.floor(i/1000)+0.5,1]],color:'#'+(v+16777216).toString(16).slice(1),width:1,opacity:1,curve:false})}))`;
  bytes += code.length; requests++;
  const r = await fetch(site.origin + '/api/pictures' + (a ? `/${a.picture}` : ''), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ author: 'noise', key: a?.key, base_revision: a ? requests - 1 : undefined, code, publish: false }) });
  const d = await r.json() as any;
  if (!r.ok) throw new Error(JSON.stringify(d));
  a = { ...d, key: d.key ?? a?.key };
}
const got = decodePng(await site.store.png(site.store.revision(a.picture, requests)!)).rgb;
let wrong = 0;
for (let i = 0; i < N * N; i++) if (got[i * 3] !== want[i * 3] || got[i * 3 + 1] !== want[i * 3 + 1] || got[i * 3 + 2] !== want[i * 3 + 2]) wrong++;
const distinct = new Set(Array.from({ length: N * N }, (_, i) => color(i))).size;
const result = { pixels: N * N, distinct, wrong, requests, bytes };
console.log(result);
writeFileSync('data/spontaneity/any-image.json', JSON.stringify(result));
await site.close();
rmSync(dir, { recursive: true, force: true });
