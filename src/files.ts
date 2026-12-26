/** ファイルの置き場。手元ではフォルダ、公開サイトではVercel Blobを使う。どちらでも、一度書いたファイルは書き換えない */
import { randomUUID } from 'node:crypto';
import { link, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';

export type Entry = { path: string; size: number };
export interface Files {
  /** 新しいファイルを書く。同じ名前のファイルがすでにあり、中身が違えば、書かずに false を返す */
  put(path: string, body: string | Uint8Array): Promise<boolean>;
  get(path: string): Promise<Uint8Array | undefined>;
  /** prefix で始まるものを、名前の順に返す。prefix はフォルダの名前でなくてもよい */
  list(prefix: string): Promise<Entry[]>;
  remove(paths: string[]): Promise<void>;
}

const missing = (e: unknown) => (e as { code?: string }).code === 'ENOENT';

export function folderFiles(root: string): Files {
  const files: Files = {
    async put(path, body) {
      const target = join(root, path);
      const temporary = join(root, `.${randomUUID()}.tmp`);
      await mkdir(dirname(target), { recursive: true });
      try {
        // 書き終えてから名前を付けるので、途中で止まっても、欠けたファイルは残らない
        await writeFile(temporary, body, { flag: 'wx', mode: 0o600 });
        await link(temporary, target);
        return true;
      } catch (e) {
        if ((e as { code?: string }).code !== 'EEXIST') throw e;
        return (await readFile(target)).equals(Buffer.from(body));
      } finally {
        await rm(temporary, { force: true });
      }
    },
    async get(path) {
      try { return await readFile(join(root, path)); } catch (e) { if (missing(e)) return undefined; throw e; }
    },
    async list(prefix) {
      try {
        const found = await readdir(join(root, prefix.slice(0, prefix.lastIndexOf('/') + 1)), { recursive: true, withFileTypes: true });
        const entries = await Promise.all(found.filter(f => f.isFile()).map(async f => {
          const path = join(f.parentPath, f.name);
          return { path: relative(root, path).split(sep).join('/'), size: (await stat(path)).size };
        }));
        return entries.filter(e => e.path.startsWith(prefix)).sort((a, b) => (a.path < b.path ? -1 : 1));
      } catch (e) { if (missing(e)) return []; throw e; }
    },
    async remove(paths) {
      for (const path of paths) await rm(join(root, path), { force: true });
    },
  };
  return files;
}

/** 同時に行う数を抑えながら、順番どおりの結果を返す */
export async function pooled<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i]!);
    }
  }));
  return results;
}
