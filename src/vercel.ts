/**
 * Vercelで動かすときの入口。npm run build:vercel で1つのファイルにまとめ、.vercel/output に置いてから載せる。
 * 設定は環境変数で渡す（hosting.ts の settingsFrom）。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { waitUntil } from '@vercel/functions';
import { Archive } from './archive.ts';
import { blobFiles } from './blob.ts';
import { folderFiles } from './files.ts';
import { clientIp, publicRequest, settingsFrom } from './hosting.ts';
import { MAX_REQUEST_BYTES } from './limits.ts';
import { Renderer } from './render.ts';
import { createSite } from './site.ts';
import type { Version } from './version.ts';

/** まとめるときに、動くプログラムの版と全文を埋め込む（build-vercel.ts） */
declare const PROGRAM_VERSION: Omit<Version, 'first_seen'>;

const settings = settingsFrom(process.env);
let site: ReturnType<typeof createSite> | undefined;
let renderer: Renderer | undefined;
if ('missing' in settings) console.error(`設定が足りません: ${settings.missing.join('、')}`);
else {
  const archive = new Archive(settings.filesDir ? folderFiles(settings.filesDir) : blobFiles(), {
    version: PROGRAM_VERSION,
    // 来訪の記録を書き終えるまで、応答を返した後も止めない
    keepAlive: work => void waitUntil(work),
  });
  renderer = new Renderer(undefined, settings.inline ? { inline: true } : { script: fileURLToPath(new URL('./render-child.mjs', import.meta.url)) });
  site = createSite({ archive, renderer, secret: settings.secret, staffSource: settings.staff, indexing: settings.indexing });
}

const address = new AsyncLocalStorage<string>();
const handle = toNodeHandler(
  { fetch: async (request: Request) => site!.fetch(await publicRequest(request), address.getStore()!) },
  { maxRequestBodySize: MAX_REQUEST_BYTES, onerror: e => console.error(e) },
);

/** 手元のテストで、記録を書き終えて描画のプロセスを止める。Vercelでは使わない */
export async function close() {
  const [closing, drawing] = [site, renderer];
  [site, renderer] = [undefined, undefined];
  await closing?.close();
  drawing?.close();
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!site) {
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end('This site is not configured yet.\n');
    return;
  }
  await address.run(clientIp(req.headers, req.socket?.remoteAddress ?? ''), () => handle(req, res));
}
