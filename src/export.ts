/** 非公開・破棄・未完了も含む全記録を書き出す（研究者用） */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openRecords } from './archive.ts';
import { isMedia } from './conditions.ts';
import { brushReads, brushRecords, similarBrushes } from './lineage.ts';
import { UNFINISHED_AFTER_MS } from './limits.ts';
import { toDocument } from './render.ts';
import type { Author, BrushUseRow, Call, Canvas, Moderation, Revision, Usage, Visit } from './store.ts';
import type { Version } from './version.ts';
import { visitorRecords } from './visits.ts';

const dataDir = process.env['DATA_DIR'] ?? 'data';
const store = await openRecords(dataDir);
if (!store) {
  console.error(`記録がありません: ${dataDir}`);
  process.exit(1);
}
const out = join(dataDir, 'export', new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(join(out, 'images'), { recursive: true });
const jsonl = (name: string, rows: unknown[]) => writeFileSync(join(out, name), rows.map(r => `${JSON.stringify(r)}\n`).join(''));

const canvases = store.all<Canvas>('canvases').map(c => {
  const status = c.decision ?? (Date.now() - c.last_at > UNFINISHED_AFTER_MS ? 'unfinished' : 'in_progress');
  return { ...c, status, answers: c.answers && JSON.parse(c.answers), revisions: store.latest(c.id), ...(store.moderation(c.id) ? { moderation: store.moderation(c.id)!.action } : {}) };
});
const brushes = store.brushes();
const reads = brushReads(store);
const brushUses = store.all<BrushUseRow>('brush_uses');
const revisions = store.all<Revision>('revisions').map(({ png, preview: _, layer, ids: __, ...r }) => {
  const name = `${r.canvas_id}_${String(r.revision).padStart(3, '0')}`;
  writeFileSync(join(out, 'images', `${name}.png`), png);
  // 画材の線はSVGにできない。線の記録は revisions.jsonl の content にある
  if (!isMedia(r.format)) writeFileSync(join(out, 'images', `${name}.svg`), toDocument(store.lineage(r.canvas_id, r.revision).map(l => l.layer)));
  // script と code の版には、コードから作られた線も付ける
  return { ...r, bbox: r.bbox && JSON.parse(r.bbox), warnings: JSON.parse(r.warnings), ...((r.format === 'script' || r.format === 'code') && layer ? { strokes: JSON.parse(layer) } : {}),
    ...(brushes.length ? {
      brushes: brushUses.filter(u => u.canvas_id === r.canvas_id && u.revision === r.revision).map(u => ({ brush: u.brush_id, calls: u.calls })),
      similar_brushes: similarBrushes(r, store.canvas(r.canvas_id)!, brushes, reads),
    } : {}) };
});
const calls = store.all<Call>('calls');
const published = brushRecords(store).map(({ sample, ...b }) => {
  writeFileSync(join(out, 'images', `${b.id}.png`), sample);
  return b;
});
jsonl('canvases.jsonl', canvases);
jsonl('revisions.jsonl', revisions);
jsonl('calls.jsonl', calls);
if (published.length) jsonl('brushes.jsonl', published);
const visits = store.all<Visit>('visits');
if (visits.length) {
  jsonl('visits.jsonl', visits);
  jsonl('visitors.jsonl', visitorRecords(store));
  jsonl('moderation.jsonl', store.all<Moderation>('moderation'));
  jsonl('usage.jsonl', store.all<Usage>('usage'));
  // プログラムの版ごとに、全文を元のファイルの形で書き出す
  jsonl('versions.jsonl', store.all<Version>('versions').map(({ files, ...v }) => {
    for (const [path, text] of Object.entries(JSON.parse(files) as Record<string, string>)) {
      const target = join(out, 'versions', v.version, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
    return v;
  }));
  jsonl('authors.jsonl', store.all<Author>('authors').map(({ key_hash: _, folded: __, ...a }) => a));
}
store.close();
console.log(`${out}\n  キャンバス ${canvases.length}、版 ${revisions.length}、筆 ${published.length}、呼び出し ${calls.length}${visits.length ? `、来訪の通信 ${visits.length}` : ''}`);
