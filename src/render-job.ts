/** 描画の中身。別プロセス（render-child.ts）からも、同じプロセスからも使う */
import { fileURLToPath } from 'node:url';
import type { ResvgRenderOptions } from '@resvg/resvg-js';
import { DEFAULT_SIZE, type Size } from './limits.ts';
import { paintMedia, type MediaStroke } from './media.ts';
import { decodePng, encodePng, previewPng, previewSize } from './png.ts';
import type { Job, PaintBase } from './render.ts';

/** 文字の描画に使うフォント。SVGの文字があるときだけ読む */
const font = (): NonNullable<ResvgRenderOptions['font']> => {
  const fontRoot = new URL('../node_modules/@expo-google-fonts/noto-sans-jp/', import.meta.url);
  return {
    loadSystemFonts: false,
    fontFiles: ['400Regular/NotoSansJP_400Regular.ttf', '700Bold/NotoSansJP_700Bold.ttf'].map(f => fileURLToPath(new URL(f, fontRoot))),
    defaultFontFamily: 'Noto Sans JP',
  };
};

/** painted(p) が真になる画素の範囲と割合 */
function measure([width, height]: Size, painted: (p: number) => boolean) {
  let [minX, minY, maxX, maxY, count] = [width, height, -1, -1, 0];
  for (let p = 0; p < width * height; p++) {
    if (!painted(p)) continue;
    const x = p % width;
    const y = (p - x) / width;
    count++;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return {
    bbox: count ? [minX, minY, maxX + 1, maxY + 1] : null,
    ratio: Math.round((count / (width * height)) * 1000) / 1000,
  };
}

function renderMedia(strokes: MediaStroke[], base?: PaintBase, size: Size = DEFAULT_SIZE) {
  const rgb = paintMedia(strokes, base && { rgb: decodePng(base.png).rgb, count: base.count }, size);
  return {
    png: encodePng(rgb, size),
    preview: previewPng(rgb, size),
    ...measure(size, p => rgb[p * 3]! < 255 || rgb[p * 3 + 1]! < 255 || rgb[p * 3 + 2]! < 255),
  };
}

// SVGを描く部品は、使うときに初めて読み込む（公開サイトでは canvas_view の方眼だけで使う）
async function rasterize(svg: string, [width, height]: Size, background?: string) {
  const { Resvg } = await import('@resvg/resvg-js');
  // フォントの読み込みは遅いので、文字があるときだけ行う
  const base: ResvgRenderOptions = svg.includes('<text') ? { font: font() } : { font: { loadSystemFonts: false } };
  return new Resvg(svg, { ...base, fitTo: width < height ? { mode: 'height', value: height } : { mode: 'width', value: width }, ...(background ? { background } : {}) }).render();
}

async function renderSvg(svg: string, size: Size = DEFAULT_SIZE) {
  const { pixels } = await rasterize(svg, size);
  return {
    png: (await rasterize(svg, size, '#ffffff')).asPng(),
    preview: (await rasterize(svg, previewSize(size), '#ffffff')).asPng(),
    ...measure(size, p => pixels[p * 4 + 3] !== 0),
  };
}

/** 1つの依頼を描く */
export async function runJob(job: Job) {
  return 'svg' in job ? renderSvg(job.svg, job.size) : renderMedia(job.media, job.base, job.size);
}
