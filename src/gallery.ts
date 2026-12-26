/** 操作テストも含む全記録の絵を、1つの画面に一覧する（研究者用）。記録は読むだけで書き換えない。公開サイトの記録は、先に canvas.db へまとめる */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { openRecords } from './archive.ts';
import type { Store } from './store.ts';
import { createViewer, serveViewer } from './viewer.ts';

const root = process.env['DATA_DIR'] ?? 'data';
const port = Number(process.env['GALLERY_PORT'] ?? 8789);
const folders = existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => join(root, e.name)) : [];
const sources: { name: string; store: Store }[] = [];
for (const dir of [root, ...folders]) {
  const store = await openRecords(dir, true);
  if (store) sources.push({ name: dir, store });
}
if (sources.length === 0) {
  console.error(`記録がありません: ${root}`);
  process.exit(1);
}
serveViewer(createViewer(sources, true), port, () => {
  console.log(`研究者用の一覧 http://127.0.0.1:${port}/\n  記録: ${sources.map(s => s.name).join('、')}`);
});
