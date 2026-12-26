/** Vercel Blob（Private）を、ファイルの置き場として使う */
import * as vercel from '@vercel/blob';
import type { Entry, Files } from './files.ts';

type Sdk = Pick<typeof vercel, 'put' | 'get' | 'list' | 'del'>;
const type = (path: string) => (path.endsWith('.png') ? 'image/png' : 'application/json');

/** 接続の情報が環境変数にあるか。値そのものは、どこにも表示しない */
export const blobReady = (env = process.env) => Boolean(env['BLOB_READ_WRITE_TOKEN'] || (env['BLOB_STORE_ID'] && env['VERCEL_OIDC_TOKEN']));

export function blobFiles(sdk: Sdk = vercel): Files {
  const read = async (path: string, more = {}) => {
    const found = await sdk.get(path, { access: 'private', ...more });
    if (!found) return undefined;
    if (found.statusCode !== 200) throw new Error(`Blobを読めませんでした: ${path}（${found.statusCode}）`);
    return new Uint8Array(await new Response(found.stream).arrayBuffer());
  };
  return {
    async put(path, body) {
      const bytes = Buffer.from(body as Uint8Array);
      try {
        await sdk.put(path, bytes, { access: 'private', addRandomSuffix: false, allowOverwrite: false, contentType: type(path) });
        return true;
      } catch (e) {
        // 書けていたのに応答だけが届かなかった場合もあるので、今ある中身と比べる
        const held = await read(path, { useCache: false }).catch(() => undefined);
        if (!held) throw e;
        return bytes.equals(held);
      }
    },
    get: path => read(path),
    async list(prefix) {
      const entries: Entry[] = [];
      let cursor: string | undefined;
      do {
        const page = await sdk.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
        entries.push(...page.blobs.map(b => ({ path: b.pathname, size: b.size })));
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return entries.sort((a, b) => (a.path < b.path ? -1 : 1));
    },
    async remove(paths) {
      if (paths.length) await sdk.del(paths);
    },
  };
}
