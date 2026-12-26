/** 公開前の筆を調べ、見本の画像を作る */
import { CANVAS_SIZE, DEFAULT_SIZE } from './limits.ts';
import type { MediaStroke } from './media.ts';
import { encodePng } from './png.ts';
import type { Rendered } from './render.ts';
import { PLAIN, runScript, type BrushSource } from './script.ts';
import type { Messages } from './texts.ts';

type Box = [number, number, number, number];
export type BrushCheck = { params: string; elements: number; uses: string[]; box: Box; sample: Uint8Array };

/** 見本で、筆が占める大きさの範囲。小さすぎる筆は拡大し、大きすぎる筆は縮める */
const FIT = { min: 400, max: 850, zoom: 8 };
let gray: Uint8Array | undefined;

/** 筆の名前を選ぶ書き方（c13）の見本。どの筆にも、同じ形の線と面を描かせる */
const TRIALS = [
  { points: [[140, 300, 0.3], [380, 170, 1], [620, 350, 0.6], [860, 230, 0.1]], color: '#333333', width: 60, opacity: 1, curve: true },
  { points: [[250, 520, 1], [760, 480, 1], [820, 850, 1], [180, 880, 1]], color: '#333333', opacity: 1, curve: false, inside: true },
];
export type BrushLanguage = { plain: boolean; named: boolean };

function roughBox(strokes: MediaStroke[]): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { points, width } of strokes) {
    for (const [x, y] of points) {
      box[0] = Math.min(box[0], x! - width / 2);
      box[1] = Math.min(box[1], y! - width / 2);
      box[2] = Math.max(box[2], x! + width / 2);
      box[3] = Math.max(box[3], y! + width / 2);
    }
  }
  return box;
}

/** 引数をすべて省略して呼んだ結果を、紙の中央に描く。筆の名前を選ぶ書き方では、決まった形の線と面を描く */
export async function checkBrush(
  draft: BrushSource,
  library: (id: string, inBrush: boolean) => BrushSource | undefined,
  paint: (strokes: MediaStroke[], base?: { png: Uint8Array; count: number }) => Promise<Rendered>,
  m: Messages,
  language: BrushLanguage,
): Promise<BrushCheck> {
  const { strokes, uses, params } = runScript('', m, { name: 'code', base: 0, ...language, brushes: library, draft, ...(language.named ? { trials: TRIALS } : {}) });
  const rough = roughBox(strokes);
  const size = Math.max(rough[2] - rough[0], rough[3] - rough[1], 1);
  const scale = language.named ? 1 : size > FIT.max ? FIT.max / size : size < FIT.min ? Math.min(FIT.min / size, FIT.zoom) : 1;
  const [dx, dy] = language.named ? [0, 0] : [CANVAS_SIZE / 2 - ((rough[0] + rough[2]) / 2) * scale, CANVAS_SIZE / 2 - ((rough[1] + rough[3]) / 2) * scale];
  const placed = strokes.map(s => ({ ...s, points: s.points.map(([x, y, p]) => [x! * scale + dx, y! * scale + dy, p!]), width: s.width * scale }));

  let picture = await paint(placed);
  let box = rough;
  if (picture.bbox) {
    const [x0, y0, x1, y1] = picture.bbox as Box;
    box = [(x0 - dx) / scale, (y0 - dy) / scale, (x1 - dx) / scale, (y1 - dy) / scale];
  } else {
    // 白い筆は白い紙では見えないので、灰色の紙に描く
    gray ??= encodePng(new Uint8Array(CANVAS_SIZE * CANVAS_SIZE * 3).fill(150), DEFAULT_SIZE);
    picture = await paint(placed, { png: gray, count: 0 });
  }
  return {
    params: params.length > 300 ? `${params.slice(0, 300)}…` : params,
    elements: strokes.length,
    uses: uses.filter(u => u.by === '' && u.brush !== PLAIN).map(u => u.brush),
    box: box.map(Math.round) as Box,
    sample: picture.preview,
  };
}
