/** 筆がどう広まったかを、記録から調べる（研究者用） */
import { parse, type AnyNode } from 'acorn';
import { OPERATOR } from './samples.ts';
import { shapeOf } from './script.ts';
import { brushViews } from './visits.ts';
import type { Store, Brush, BrushUseRow, Call, Canvas, Revision } from './store.ts';

/** 比べる部品の大きさの下限（構文木の節の数）。小さな部品は、写していなくても偶然同じになる */
const MIN_NODES = 12;
const MIN_PARTS = 3;

/** コードの部品の形の集まり。変数名・数値・文字列・空白・コメントの違いは無視する */
export function fingerprint(code: string): Set<number> {
  const parts = new Set<number>();
  const count = (v: unknown): number => {
    if (Array.isArray(v)) return v.reduce((sum: number, x) => sum + count(x), 0);
    if (typeof v !== 'object' || v === null || typeof (v as AnyNode).type !== 'string') return 0;
    const n = 1 + Object.entries(v).reduce((sum, [key, x]) => sum + (key === 'loc' ? 0 : count(x)), 0);
    if (n >= MIN_NODES && (v as AnyNode).type !== 'Program') parts.add(shapeOf(v));
    return n;
  };
  try {
    count(parse(code, { ecmaVersion: 2023, sourceType: 'script' }));
  } catch {
    // 構文の誤ったコードは比べない
  }
  return parts;
}

/** part の部品のうち、whole にもある割合。小さすぎて比べられなければ null */
export function contained(part: Set<number>, whole: Set<number>): number | null {
  if (part.size < MIN_PARTS) return null;
  let same = 0;
  for (const p of part) if (whole.has(p)) same++;
  return Math.round((same / part.size) * 100) / 100;
}

const unique = (a: string[]) => [...new Set(a)];

type Read = { agent: string; id: string; ts: number };
/** だれが、いつ、どの筆のコードを読んだか */
export function brushReads(store: Store): Read[] {
  const pages = brushViews(store).filter(v => v.kind === 'read').map(({ agent, id, ts }) => ({ agent, id, ts }));
  return store
    .all<Call>('calls')
    .filter(c => !c.is_error && c.tool === 'brush_read')
    .map(c => ({ agent: c.agent, id: (JSON.parse(c.args ?? '{}') as { brush?: string }).brush ?? '', ts: c.ts }))
    .concat(pages);
}

/** 筆ごとに、見た・読んだ・使った・元にしたエージェントと、似た筆をまとめる。agent は作者自身も含む */
export function brushRecords(store: Store) {
  const brushes = store.brushes();
  const canvases = new Map(store.all<Canvas>('canvases').map(c => [c.id, c]));
  const uses = store.all<BrushUseRow>('brush_uses');
  const prints = new Map(brushes.map(b => [b.id, fingerprint(b.code)]));
  const shown = (call: Call): string[] => {
    const texts = (JSON.parse(call.result ?? '[]') as { text?: string }[]).map(c => /^<untrusted_brush>(.*)<\/untrusted_brush>$/.exec(c.text ?? '')?.[1]);
    return texts.flatMap(t => (t ? [(JSON.parse(t) as { brush: string }).brush] : []));
  };
  const seen = store.all<Call>('calls').filter(c => !c.is_error && c.tool === 'brush_browse').map(c => ({ agent: c.agent, ids: shown(c) }))
    .concat(brushViews(store).filter(v => v.kind === 'shown').map(v => ({ agent: v.agent, ids: [v.id] })));
  const reads = brushReads(store);

  return brushes.map(b => {
    const used = uses.filter(u => u.brush_id === b.id);
    const older = brushes.filter(o => b.agent !== OPERATOR && (o.condition === b.condition || o.agent === OPERATOR) && o.created_at < b.created_at);
    const similar = older
      .map(o => ({ brush: o.id, share: contained(prints.get(o.id)!, prints.get(b.id)!) ?? 0, read_before: reads.some(r => r.agent === b.agent && r.id === o.id && r.ts <= b.created_at) }))
      .sort((x, y) => y.share - x.share)[0];
    return {
      ...b,
      /** 運営が用意したサンプルか */
      by_operator: b.agent === OPERATOR,
      derived_from: JSON.parse(b.derived_from) as string[],
      uses: JSON.parse(b.uses) as string[],
      box: JSON.parse(b.box) as number[],
      shown_to: unique(seen.filter(s => s.ids.includes(b.id)).map(s => s.agent)),
      read_by: unique(reads.filter(r => r.id === b.id).map(r => r.agent)),
      used_by: unique(used.map(u => canvases.get(u.canvas_id)!.agent)),
      canvases: unique(used.map(u => u.canvas_id)),
      derived_by: brushes.filter(o => (JSON.parse(o.derived_from) as string[]).includes(b.id)).map(o => ({ brush: o.id, agent: o.agent })),
      built_into: brushes.filter(o => (JSON.parse(o.uses) as string[]).includes(b.id)).map(o => ({ brush: o.id, agent: o.agent })),
      /** 先に公開された筆のうち、いちばん多くの部品が重なるもの。互いを見ていない筆も似ることがあるので、先に読んだか（read_before）と合わせて見る */
      most_similar: similar && similar.share > 0 ? similar : null,
    };
  });
}

/** その版のコードと、部品の半分以上が重なる筆。先に読んでいれば（read_before）、useBrush を使わない書き写しの可能性がある */
export function similarBrushes(revision: Pick<Revision, 'content' | 'created_at'>, canvas: Pick<Canvas, 'condition' | 'agent'>, brushes: Brush[], reads: Read[]) {
  const whole = fingerprint(revision.content);
  return brushes
    .filter(b => (b.condition === canvas.condition || b.agent === OPERATOR) && b.created_at < revision.created_at)
    .map(b => ({ brush: b.id, share: contained(fingerprint(b.code), whole) ?? 0, by_self: b.agent === canvas.agent, read_before: reads.some(r => r.agent === canvas.agent && r.id === b.id && r.ts <= revision.created_at) }))
    .filter(b => b.share >= 0.5);
}
