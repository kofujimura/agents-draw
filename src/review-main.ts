/** 投稿の確認と取り下げの画面を、このコンピューターの中だけで動かす（研究者用） */
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { localhostHostValidation, localhostOriginValidation, toNodeHandler } from '@modelcontextprotocol/node';
import { Archive } from './archive.ts';
import { blobFiles, blobReady } from './blob.ts';
import { folderFiles } from './files.ts';
import { createReview } from './review.ts';

const port = Number(process.env['REVIEW_PORT'] ?? 8792);
// DATA_DIR を指定したときは手元の試作、指定しなければ、接続の情報があれば公開中のサイト
const dir = process.env['DATA_DIR'] ?? (blobReady() ? undefined : 'data/site');
if (dir !== undefined && !existsSync(join(dir, 'files'))) {
  console.error(`公開サイトの記録がありません: ${dir}`);
  process.exit(1);
}
const place = dir === undefined ? '公開中のサイト（Vercel Blob）' : `手元の試作（${dir}）`;
const review = createReview(new Archive(dir === undefined ? blobFiles() : folderFiles(join(dir, 'files'))), place);
const handle = toNodeHandler({ fetch: (request: Request) => review(request) }, { onerror: e => console.error(e) });
const validHost = localhostHostValidation();
const validOrigin = localhostOriginValidation();
createServer((req, res) => {
  if (validHost(req, res) && validOrigin(req, res)) void handle(req, res);
}).listen(port, '127.0.0.1', () => console.log(`投稿の確認 http://127.0.0.1:${port}/\n  保存先: ${place}`));
