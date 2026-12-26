export type Stroke = {
  points: number[][];
  color: string;
  width: number;
  opacity?: number | undefined;
  smooth?: boolean | undefined;
  fill?: string | undefined;
};

const n = (v: number) => String(Math.round(v * 100) / 100);
const pt = (p: number[]) => `${n(p[0]!)} ${n(p[1]!)}`;

/** 点の列を、すべての点を通る曲線（Catmull-Rom）にする */
function smoothPath(points: number[][]): string {
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const closed = points.length > 3 && first[0] === last[0] && first[1] === last[1];
  const ring = closed ? points.slice(0, -1) : points;
  const at = (i: number) =>
    closed ? ring[(i + ring.length) % ring.length]! : ring[Math.min(Math.max(i, 0), ring.length - 1)]!;

  let d = `M${pt(first)}`;
  const segments = closed ? ring.length : ring.length - 1;
  for (let i = 0; i < segments; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const c1 = [p1[0]! + (p2[0]! - p0[0]!) / 6, p1[1]! + (p2[1]! - p0[1]!) / 6];
    const c2 = [p2[0]! - (p3[0]! - p1[0]!) / 6, p2[1]! - (p3[1]! - p1[1]!) / 6];
    d += `C${pt(c1)} ${pt(c2)} ${pt(p2)}`;
  }
  return closed ? `${d}Z` : d;
}

function strokeToSvg(s: Stroke): string {
  const translucent = s.opacity !== undefined && s.opacity !== 1;
  if (s.points.length === 1) {
    const [x, y] = s.points[0]! as [number, number];
    const alpha = translucent ? ` fill-opacity="${s.opacity}"` : '';
    return s.width > 0 ? `<circle cx="${n(x)}" cy="${n(y)}" r="${n(s.width / 2)}" fill="${s.color}"${alpha}/>` : '';
  }
  const d = s.smooth && s.points.length > 2 ? smoothPath(s.points) : `M${s.points.map(pt).join('L')}`;
  const line =
    s.width > 0
      ? `stroke="${s.color}" stroke-width="${n(s.width)}" stroke-linecap="round" stroke-linejoin="round"`
      : 'stroke="none"';
  // opacity は要素ごとに合成用の画像を作るので遅い。線と塗りの両方があるときだけ使う
  const property = s.width > 0 && s.fill ? 'opacity' : s.fill ? 'fill-opacity' : 'stroke-opacity';
  return `<path d="${d}" fill="${s.fill ?? 'none'}" ${line}${translucent ? ` ${property}="${s.opacity}"` : ''}/>`;
}

/** color と fill は呼び出し前に #RRGGBB であることを確認しておく */
export function strokesToLayer(strokes: Stroke[]): string {
  return `<g>${strokes.map(strokeToSvg).join('')}</g>`;
}
