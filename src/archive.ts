/**
 * 公開サイトの記録を、書き換えないファイルの集まりとして残す。データベースは使わない。
 *
 *   state/<時刻>-<乱数>.json      1回の投稿で変わった、絵・版・筆・作者
 *   state/all-<時刻>-<乱数>.json  それまでの state をまとめたもの（起動を速くするため）
 *   state/version-<版>.json       動いたプログラムの全文。サイトは読まない
 *   log/<日付>/<時刻>-<乱数>.json 来訪と操作の記録。サイトは読まない
 *   images/…                     絵と、筆の見本
 *   names/<ハッシュ>.json         作者の名前が、別々の場所で同時に使われないようにする印
 *
 * サイトは state を読んでメモリーの中に並べる。state が正しい内容で、メモリーの中はその写しである
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { folderFiles, pooled, type Files } from './files.ts';
import { picturePath, samplePath, Store, type Author, type Brush, type BrushUseRow, type Call, type Canvas, type Journal, type Logs, type Moderation, type Revision, type Rows, type Usage, type Visit } from './store.ts';
import type { Version } from './version.ts';

/** まとめたファイルを作り直す、まだまとめていないファイルの数。起動のたびに読むファイルは、これより少し多いくらいまでになる */
const MERGE_AFTER = 20;
const PARALLEL = 20;
const MAX_IMAGES = 60;
/** 保存先が使えないときに、書けなかった記録を持っておく数 */
const MAX_WAITING = 5000;

const stamp = () => `${String(Date.now()).padStart(13, '0')}-${randomBytes(6).toString('hex')}`;
const namePath = (folded: string) => `names/${createHash('sha256').update(folded).digest('hex').slice(0, 32)}.json`;
export const parse = <T>(bytes: Uint8Array) => JSON.parse(Buffer.from(bytes).toString('utf8')) as T;

/** 1回の通信で変わったもの */
export class Batch {
  canvases = new Map<string, Canvas | undefined>();
  revisions: [string, number][] = [];
  brushes: string[] = [];
  authors: string[] = [];
  moderation: Moderation[] = [];
  usage: Usage[] = [];
  images = new Map<string, Uint8Array>();
  calls: Call[] = [];
  get empty() { return this.moderation.length === 0 && this.canvases.size === 0 && this.brushes.length === 0 && this.authors.length === 0; }
}
/** 保存できなかった。name は、別の場所で先に使われた作者の名前 */
export class NotSaved extends Error {
  name_taken: string | undefined;
  constructor(message: string, nameTaken?: string) {
    super(message);
    this.name_taken = nameTaken;
  }
}

export class Archive implements Journal {
  readonly store: Store;
  #files: Files;
  #batch = new AsyncLocalStorage<Batch>();
  #applied = new Set<string>();
  #synced = 0;
  #syncing: Promise<void> | undefined;
  #images = new Map<string, Uint8Array>();
  #log: Pick<Logs, 'calls' | 'visits'> = { calls: [], visits: [] };
  #version: Omit<Version, 'first_seen'> | undefined;
  #writing: Promise<void> | undefined;
  #delay: number;
  #keepAlive: (work: Promise<void>) => void;

  /** version は、動いているプログラム。delay は、来訪の記録をまとめて書くまで待つ時間。keepAlive は、応答を返した後も書き終わるまで動き続けるために使う */
  constructor(files: Files, { version, delay = 10_000, keepAlive = () => {} }: { version?: Omit<Version, 'first_seen'>; delay?: number; keepAlive?: (work: Promise<void>) => void } = {}) {
    this.#files = files;
    this.#version = version;
    this.#delay = delay;
    this.#keepAlive = keepAlive;
    this.store = new Store(':memory:', false, this);
  }

  // --- Store から変更を受け取る ---
  #now(): Batch {
    const batch = this.#batch.getStore();
    if (!batch) throw new Error('変更は within の中で行う');
    return batch;
  }
  canvas(id: string, before: Canvas | undefined) { const b = this.#now(); if (!b.canvases.has(id)) b.canvases.set(id, before); }
  revision(id: string, revision: number, png: Uint8Array) { const b = this.#now(); b.revisions.push([id, revision]); b.images.set(picturePath(id, revision), png); }
  brush(id: string, sample: Uint8Array) { const b = this.#now(); b.brushes.push(id); b.images.set(samplePath(id), sample); }
  author(name: string) { this.#now().authors.push(name); }
  moderation(m: Moderation) { this.#now().moderation.push(m); }
  usage(u: Usage) { this.#now().usage.push(u); }
  undo(id: string, author: string | undefined) {
    const b = this.#now();
    b.usage = b.usage.filter(u => !(u.kind === 'open' && u.target === id && !this.store.canvas(id)) && !(u.kind === 'name' && u.target === author && !this.store.author(u.target)));
    if (!this.store.canvas(id)) b.canvases.delete(id);
    if (author !== undefined && !this.store.author(author)) b.authors = b.authors.filter(a => a !== author);
  }
  call(c: Call) { this.#now().calls.push(c); }

  async image(path: string): Promise<Uint8Array> {
    const held = this.#batch.getStore()?.images.get(path) ?? this.#images.get(path) ?? await this.#files.get(path);
    if (!held) throw new Error(`画像がありません: ${path}`);
    this.#hold(path, held);
    return held;
  }
  #hold(path: string, image: Uint8Array) {
    this.#images.delete(path);
    this.#images.set(path, image);
    if (this.#images.size > MAX_IMAGES) this.#images.delete(this.#images.keys().next().value!);
  }

  /** work の中での変更を batch に集める。途中で止まったら、なかったことにする */
  within<T>(batch: Batch, work: () => Promise<T>): Promise<T> {
    return this.#batch.run(batch, work).catch(e => {
      this.store.revert(batch);
      throw e;
    });
  }

  // --- 読む ---
  /** 他の場所で書かれた内容を取り込む。前に確かめてから maxAge ミリ秒たっていなければ何もしない */
  async sync(maxAge = 0): Promise<void> {
    if (Date.now() - this.#synced < maxAge) return;
    // 途中まで進んだ確認には、その後に書かれたものが入っていないことがあるので、終わるのを待ってから確かめ直す
    if (this.#syncing) await this.#syncing.catch(() => {});
    await (this.#syncing ??= this.#read().finally(() => { this.#syncing = undefined; }));
  }
  async #read() {
    const started = Date.now();
    const first = this.#synced === 0;
    const found = (await this.#files.list('state/')).map(f => f.path);
    const whole = first ? found.filter(p => p.startsWith('state/all-')).at(-1) : undefined;
    if (whole) {
      const { files, rows } = parse<{ files: string[]; rows: Rows }>(await this.#read1(whole));
      this.store.merge(rows);
      for (const f of files) this.#applied.add(f);
    }
    // プログラムが変わっていたら、全文を残す
    if (first && this.#version) {
      const path = `state/version-${this.#version.version}.json`;
      if (!found.includes(path)) await this.#files.put(path, JSON.stringify({ versions: [{ ...this.#version, first_seen: started }] }));
    }
    const fresh = found.filter(p => !p.startsWith('state/all-') && !p.startsWith('state/version-') && !this.#applied.has(p));
    const contents = await pooled(fresh, PARALLEL, path => this.#read1(path));
    fresh.forEach((path, i) => {
      if (this.#applied.has(path)) return;
      this.store.merge(parse<Partial<Rows>>(contents[i]!));
      this.#applied.add(path);
    });
    // 起動したときは、まだ誰の投稿も受けていないので、メモリーの中は読んだファイルの内容とちょうど同じである
    if (first && fresh.length >= MERGE_AFTER) {
      await this.#files.put(`state/all-${stamp()}.json`, JSON.stringify({ files: [...this.#applied], rows: this.#everything() }));
    }
    this.#synced = started;
  }
  async #read1(path: string) {
    const bytes = await this.#files.get(path);
    if (!bytes) throw new Error(`ファイルがありません: ${path}`);
    return bytes;
  }

  #everything(): Rows {
    return {
      canvases: this.store.all<Canvas>('canvases'), revisions: this.store.all<Revision>('revisions').map(bare),
      brush_uses: this.store.all<BrushUseRow>('brush_uses'), brushes: this.store.all<Brush>('brushes').map(bareBrush), authors: this.store.all<Author>('authors'),
      moderation: this.store.all<Moderation>('moderation'), usage: this.store.all<Usage>('usage'),
    };
  }

  // --- 書く ---
  /** 変わったものを1つのファイルに保存する。保存できなければ、すべてなかったことにして NotSaved を投げる */
  async commit(batch: Batch): Promise<void> {
    if (batch.empty) return;
    const { store } = this;
    const rows: Rows = {
      canvases: [...batch.canvases.keys()].map(id => store.canvas(id)!), revisions: batch.revisions.map(([id, r]) => bare(store.revision(id, r)!)),
      brush_uses: batch.revisions.flatMap(([id, r]) => store.usesIn(id, r)), brushes: batch.brushes.map(id => bareBrush(store.brush(id)!)), authors: batch.authors.map(name => store.author(name)!),
      moderation: batch.moderation, usage: batch.usage,
    };
    const name = `state/${stamp()}.json`;
    const made: string[] = [];
    const put = async (path: string, body: string | Uint8Array, taken?: string) => {
      if (!(await this.#files.put(path, body))) throw new NotSaved(`すでにあります: ${path}`, taken);
      made.push(path);
    };
    try {
      const results = await Promise.allSettled([
        ...rows.authors.map(a => put(namePath(a.folded), JSON.stringify({ name: a.name, file: name }), a.name)),
        ...[...batch.images].map(([path, png]) => put(path, png)),
      ]);
      const failed = results.filter(r => r.status === 'rejected').map(r => r.reason as unknown);
      if (failed.length) throw failed.find(e => e instanceof NotSaved && e.name_taken) ?? failed[0];
      await put(name, JSON.stringify(rows));
    } catch (e) {
      store.revert(batch);
      await this.#files.remove(made).catch(() => {});
      if (e instanceof NotSaved) throw e;
      throw new NotSaved(e instanceof Error ? e.message : String(e));
    }
    this.#applied.add(name);
    for (const [path, png] of batch.images) this.#hold(path, png);
  }

  /** 来訪と操作の記録を残す。書き込みの回数を減らすため、少し待って、まとめて1つのファイルに書く */
  record(visit: Visit, calls: Call[]) {
    this.#log.visits.push({ ...visit, version: this.#version?.version ?? null });
    this.#log.calls.push(...calls);
    this.#writing ??= this.#later();
    this.#keepAlive(this.#writing);
  }
  async #later() {
    await new Promise<void>(resolve => void setTimeout(resolve, this.#delay).unref());
    this.#writing = undefined;
    await this.flush();
  }
  /** 待っている記録を、すぐに書く */
  async flush(): Promise<void> {
    const log = this.#log;
    if (log.visits.length === 0 && log.calls.length === 0) return;
    this.#log = { calls: [], visits: [] };
    const now = stamp();
    try {
      await this.#files.put(`log/${new Date(Number(now.slice(0, 13))).toISOString().slice(0, 10)}/${now}.json`, JSON.stringify(log));
    } catch (e) {
      console.error('来訪の記録を書けませんでした。次の記録と一緒に書き直します', e);
      this.#log = { calls: [...log.calls, ...this.#log.calls].slice(-MAX_WAITING), visits: [...log.visits, ...this.#log.visits].slice(-MAX_WAITING) };
    }
  }

  async close() {
    await this.flush();
    this.store.close();
  }
}
const bare = ({ png: _, preview: __, ...r }: Revision) => r;
const bareBrush = ({ sample: _, ...b }: Brush) => b;

/** ファイルの集まりから、分析用の記録（canvas.db）を作る。前に足したファイルは飛ばす。足したファイルの数を返す */
export async function collect(files: Files, store: Store): Promise<number> {
  let added = 0;
  const found = [...(await files.list('state/')).filter(f => !f.path.startsWith('state/all-')), ...(await files.list('log/'))];
  for (const { path } of found) {
    if (store.merged(path)) continue;
    const rows = parse<Partial<Rows & Logs>>((await files.get(path))!);
    const images = new Map<string, Uint8Array>();
    const wanted = [...(rows.revisions ?? []).map(r => picturePath(r.canvas_id, r.revision)), ...(rows.brushes ?? []).map(b => samplePath(b.id))];
    for (const image of wanted) {
      const bytes = await files.get(image);
      if (!bytes) throw new Error(`画像がありません: ${image}`);
      images.set(image, bytes);
    }
    store.merge(rows, images, path);
    added++;
  }
  return added;
}

/** 記録のあるフォルダを開く。公開サイトの記録（files/）があれば、先に canvas.db へ足す */
export async function openRecords(dir: string, readOnly = false): Promise<Store | undefined> {
  const database = join(dir, 'canvas.db');
  if (existsSync(join(dir, 'files'))) {
    const store = new Store(database);
    try { await collect(folderFiles(join(dir, 'files')), store); } finally { store.close(); }
  }
  return existsSync(database) ? new Store(database, readOnly) : undefined;
}
