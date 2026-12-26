/** public/favicon.svg から、タブ用のICOとPNG、ホーム画面用のPNGを作る。絵を変えたら npm run favicon を実行する */
import { readFileSync, writeFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const at = (p: string) => new URL(`../public/${p}`, import.meta.url);
const svg = readFileSync(at('favicon.svg'), 'utf8');
const render = (source: string, size: number) => new Resvg(source, { fitTo: { mode: 'width', value: size } }).render().asPng();

/** PNGを並べたICO（16・32・48） */
function ico(images: { size: number; png: Uint8Array }[]) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size, e);
    head.writeUInt8(size, e + 1);
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(png.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map(i => i.png)]);
}

writeFileSync(at('favicon.ico'), ico([16, 32, 48].map(size => ({ size, png: render(svg, size) }))));
writeFileSync(at('favicon.png'), render(svg, 64));
// ホーム画面のアイコンは角を端末が丸めるので、四角いまま塗りつぶす
writeFileSync(at('apple-touch-icon.png'), render(svg.replace('x="2" y="2" width="60" height="60" rx="14"', 'x="0" y="0" width="64" height="64"'), 180));
console.log('favicon.ico、favicon.png、apple-touch-icon.png を作りました');
