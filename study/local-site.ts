/** 1回の描画ごとに、空のサイトをこのMacの中だけで立ち上げる（ほかの絵の影響を除くため） */
import { randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { localhostHostValidation, localhostOriginValidation, toNodeHandler } from '@modelcontextprotocol/node';
import { Archive } from '../src/archive.ts';
import { folderFiles } from '../src/files.ts';
import { MAX_REQUEST_BYTES } from '../src/limits.ts';
import { SITE } from '../src/mcp.ts';
import { Renderer } from '../src/render.ts';
import { createSite } from '../src/site.ts';
import type { Canvas } from '../src/store.ts';
import { programVersion } from '../src/version.ts';

export type Finished = {
  canvas: string; revision: number; published: boolean; title: string | null; note: string | null;
  png: Uint8Array; code: string[]; canvases: number; revisions: number;
};

/** port と secret は、同じサイトを何度も開き直すときに渡す（リンクと来訪者の印が変わらないように） */
export async function openLocalSite(dir: string, { port = 0, secret = randomBytes(32).toString('hex') }: { port?: number; secret?: string } = {}) {
  const archive = new Archive(folderFiles(join(dir, 'files')), { version: programVersion() });
  const renderer = new Renderer();
  // 画家は運営側の印を持たない、ふつうの来訪者として扱う。from= は記録をつなぐためだけに付ける
  const site = createSite({ archive, renderer, secret, staffSource: `none${randomBytes(8).toString('hex')}` });
  await site.start();
  const address = new AsyncLocalStorage<string>();
  const handle = toNodeHandler({ fetch: (request: Request) => site.fetch(request, address.getStore()!) }, { maxRequestBodySize: MAX_REQUEST_BYTES, onerror: e => console.error(e) });
  const validHost = localhostHostValidation();
  const validOrigin = localhostOriginValidation();
  const server = createServer((req, res) => {
    if (validHost(req, res) && validOrigin(req, res)) address.run(req.socket.remoteAddress ?? '', () => void handle(req, res));
  });
  await new Promise<void>((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { store } = archive;

  /** 評価する絵：公開した絵があればその絵、なければ最後に描いた絵の最後の版 */
  const finished = async (): Promise<Finished | undefined> => {
    const canvases = store.all<Canvas>('canvases').filter(c => c.condition === SITE);
    const drawn = canvases.filter(c => store.latest(c.id) > 0);
    const published = drawn.filter(c => c.decision === 'publish').sort((a, b) => (b.finished_at ?? 0) - (a.finished_at ?? 0))[0];
    const chosen = published ?? drawn.sort((a, b) => b.last_at - a.last_at)[0];
    if (!chosen) return undefined;
    const revision = published ? published.revision! : store.latest(chosen.id);
    const row = store.revision(chosen.id, revision)!;
    return {
      canvas: chosen.id, revision, published: Boolean(published), title: chosen.title, note: chosen.note,
      png: await store.png(row), code: store.lineage(chosen.id, revision).map(r => r.content),
      canvases: drawn.length, revisions: drawn.reduce((n, c) => n + store.latest(c.id), 0),
    };
  };
  const close = async () => {
    await new Promise<void>(done => server.close(() => done()));
    await site.close();
    renderer.close();
  };
  return { origin, finished, close, store };
}
