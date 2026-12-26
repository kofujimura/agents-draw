/** 公開サイトの試作を、このMacの中だけで動かす */
import { randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { localhostHostValidation, localhostOriginValidation, toNodeHandler } from '@modelcontextprotocol/node';
import { Archive } from './archive.ts';
import { folderFiles } from './files.ts';
import { MAX_REQUEST_BYTES } from './limits.ts';
import { Renderer } from './render.ts';
import { createSite } from './site.ts';
import { programVersion } from './version.ts';

const HOST = '127.0.0.1';
const port = Number(process.env['SITE_PORT'] ?? 8790);
const dataDir = process.env['DATA_DIR'] ?? 'data/site';

/** 外に出さない値。なくすと、以前の来訪者と同じかどうかが分からなくなるので、記録と同じ場所に残す */
const secretFile = join(dataDir, 'site-secret.json');
mkdirSync(dataDir, { recursive: true });
if (!existsSync(secretFile)) writeFileSync(secretFile, JSON.stringify({ secret: randomBytes(32).toString('hex'), staff: `v${randomBytes(6).toString('hex')}` }), { mode: 0o600 });
const { secret, staff } = JSON.parse(readFileSync(secretFile, 'utf8')) as { secret: string; staff: string };

// 公開するときは、フォルダの代わりにVercel Blobを渡す（blob.ts）
const archive = new Archive(folderFiles(join(dataDir, 'files')), { version: programVersion() });
const renderer = new Renderer();
const site = createSite({ archive, renderer, secret, staffSource: staff });
await site.start();

const address = new AsyncLocalStorage<string>();
const handle = toNodeHandler({ fetch: (request: Request) => site.fetch(request, address.getStore()!) }, { maxRequestBodySize: MAX_REQUEST_BYTES, onerror: e => console.error(e) });
const validHost = localhostHostValidation();
const validOrigin = localhostOriginValidation();
const server = createServer((req, res) => {
  if (validHost(req, res) && validOrigin(req, res)) address.run(req.socket.remoteAddress ?? '', () => void handle(req, res));
}).listen(port, HOST, () => {
  console.log(`公開サイトの試作（このMacからだけ見られます）
  http://${HOST}:${port}/
  運営側のエージェントに渡すURL http://${HOST}:${port}/?from=${staff}
  告知先ごとに分けるときは、URLの末尾に ?from=名前 を付けます`);
});

const stop = async () => {
  server.close();
  await site.close();
  renderer.close();
  process.exit(0);
};
process.once('SIGINT', stop).once('SIGTERM', stop);
