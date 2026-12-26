/** 公開サイトの記録を、Vercel Blobからこのコンピューターに写し、分析用の canvas.db を作る（研究者用）。Blobの中身は変えない */
import { join } from 'node:path';
import { openRecords } from './archive.ts';
import { blobFiles, blobReady } from './blob.ts';
import { folderFiles, pooled, type Files } from './files.ts';

/** まだ手元にないファイルだけを写す。写した数を返す */
export async function copyMissing(from: Files, to: Files): Promise<{ copied: number; total: number; bytes: number }> {
  // 投稿は、画像、state の順に書かれる。先に state の一覧を取れば、その画像は必ずある
  const wanted = [];
  for (const prefix of ['state/', 'log/', 'images/']) wanted.push(...(await from.list(prefix)).filter(f => !f.path.startsWith('state/all-')));
  const held = new Map((await to.list('')).map(f => [f.path, f.size]));
  const missing = wanted.filter(f => held.get(f.path) !== f.size);
  const changed = missing.filter(f => held.has(f.path));
  if (changed.length) throw new Error(`手元のファイルと大きさが違います。書き換えずに止めました: ${changed.slice(0, 5).map(f => f.path).join('、')}`);
  await pooled(missing, 10, async f => {
    const bytes = await from.get(f.path);
    if (!bytes || bytes.length !== f.size) throw new Error(`最後まで受け取れませんでした: ${f.path}`);
    await to.put(f.path, bytes);
  });
  return { copied: missing.length, total: wanted.length, bytes: missing.reduce((sum, f) => sum + f.size, 0) };
}

if (import.meta.main) {
  const dir = process.env['DATA_DIR'] ?? 'data/download';
  if (!blobReady()) {
    console.error('Blobへの接続の情報がありません。Vercelのプロジェクトから .env.local に BLOB_READ_WRITE_TOKEN を取り込んでください（README.md）');
    process.exit(1);
  }
  const { copied, total, bytes } = await copyMissing(blobFiles(), folderFiles(join(dir, 'files')));
  const store = await openRecords(dir);
  const count = (table: 'canvases' | 'brushes' | 'visits') => store?.all(table).length ?? 0;
  const held = [...(store?.all<{ id: string }>('canvases') ?? []), ...(store?.all<{ id: string }>('brushes') ?? [])].filter(w => store!.moderation(w.id)?.action === 'hold').length;
  console.log(`${dir}\n  新しく写したファイル ${copied}（全部で ${total}、${(bytes / 1e6).toFixed(1)}MB）\n  キャンバス ${count('canvases')}、筆 ${count('brushes')}、来訪の通信 ${count('visits')}\n  確認待ちの投稿 ${held}（npm run review で確かめられます）`);
  store?.close();
}
