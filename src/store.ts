import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Decision, Format } from './conditions.ts';
import { DEFAULT_SIZE, type Size } from './limits.ts';
import { decodePng, previewPng } from './png.ts';
import type { UseKind } from './quota.ts';
import type { Version } from './version.ts';

export type Canvas = {
  id: string; condition: string; agent: string; text_version: string; created_at: number; last_at: number;
  finished_at: number | null; decision: Decision | null; revision: number | null;
  title: string | null; note: string | null; request_id: string | null; answers: string | null; answered_at: number | null;
};
export type Revision = {
  canvas_id: string; revision: number; base: number; format: Format; content: string; layer: string;
  ids: string; bytes: number; elements: number; bbox: string | null; ratio: number; warnings: string;
  hash: string; png: Uint8Array; preview: Uint8Array; created_at: number;
  /** 紙の大きさ [横, 縦]（JSON）。既定の大きさなら null */
  size?: string | null;
};
export const sizeOf = (r: Pick<Revision, 'size'> | undefined): Size => (r?.size ? JSON.parse(r.size) as Size : DEFAULT_SIZE);
export type Call = {
  ts: number; duration_ms: number; condition: string; agent: string; method: string; tool: string | null;
  args: string | null; adjusted: string | null; is_error: number; result: string | null; client: string | null;
  protocol: string | null; user_agent: string | null; text_version: string;
};

export type Brush = {
  id: string; condition: string; agent: string; text_version: string; name: string; params: string; note: string | null; code: string;
  /** 申告された元の筆、コードの中で使っている筆（どちらも番号のJSON配列）、呼んだ位置を原点とした範囲 [x0, y0, x1, y1] */
  derived_from: string; uses: string; box: string; elements: number; sample: Uint8Array; hash: string; created_at: number;
  /** 公開サイトで、公開したときに任意の欄に書かれたこと（JSON）。研究者だけが見る */
  about?: string | null;
};
/** 公開サイトの作者。key は最初に名乗ったときに渡し、記録にはハッシュだけを残す。staff は運営側のエージェント */
export type Author = { name: string; folded: string; key_hash: string; staff: number; source: string | null; visitor: string | null; lang: string; door: string; created_at: number };
/** 公開サイトへの1回の通信。visitor は、IPアドレスとプログラム名を元に戻せない形に変えたもの */
export type Visit = {
  ts: number; visitor: string; method: string; path: string; status: number; source: string | null; referrer: string | null;
  user_agent: string | null; accept: string | null; languages: string | null; agent: string | null; staff: number;
  /** 画面や一覧に出した絵と筆の番号（JSON配列） */
  shown: string | null;
  /** 応えたプログラムの版 */
  version?: string | null;
};
/** 公開サイトの絵か筆を、保留した・取り下げた・公開した。いちばん新しいものが今の扱い */
export type Moderation = { target: string; ts: number; action: 'hold' | 'hide' | 'show'; reason: string | null; /** author は、作者が自分の鍵で取り下げた */ by: 'auto' | 'researcher' | 'author' };
/** 公開サイトで保存した回数を数えるための記録。origin は、IPアドレスを元に戻せない形に変えたもの */
export type Usage = { kind: UseKind; target: string; ts: number; origin: string; author: string };
export type BrushUseRow = { canvas_id: string; revision: number; brush_id: string; calls: number };

/** 公開サイトが覚えておく内容。画像は別のファイルに置くので含まない */
export type Rows = {
  canvases: Canvas[]; revisions: Omit<Revision, 'png' | 'preview'>[]; brush_uses: BrushUseRow[]; brushes: Omit<Brush, 'sample'>[]; authors: Author[];
  moderation: Moderation[]; usage: Usage[];
};
export type Logs = { calls: Call[]; visits: Visit[]; versions: Version[] };
/** 変更を受け取る相手。公開サイトでは、変更を1回の通信ごとにまとめてファイルに保存する（archive.ts） */
export interface Journal {
  /** before は変更前の内容。新しい絵なら undefined */
  canvas(id: string, before: Canvas | undefined): void;
  revision(canvasId: string, revision: number, png: Uint8Array): void;
  brush(id: string, sample: Uint8Array): void;
  author(name: string): void;
  moderation(m: Moderation): void;
  usage(u: Usage): void;
  /** 開いただけの絵と、新しい名前を取り消した */
  undo(canvasId: string, author: string | undefined): void;
  call(c: Call): void;
  image(path: string): Promise<Uint8Array>;
}
export const picturePath = (canvasId: string, revision: number) => `images/${canvasId}/${revision}.png`;
export const samplePath = (brushId: string) => `images/${brushId}.png`;
export const previewOf = (png: Uint8Array) => {
  const { rgb, size } = decodePng(png);
  return previewPng(rgb, size);
};
const NO_IMAGE = new Uint8Array();

const newId = (prefix: string, bytes = 8) => `${prefix}_${randomBytes(bytes).toString('hex')}`;

export class Store {
  #db: DatabaseSync;
  #journal: Journal | undefined;

  /** journal を渡すと、画像をこの中に持たず、変更を journal に伝える */
  constructor(path: string, readOnly = false, journal?: Journal) {
    this.#journal = journal;
    if (readOnly) {
      this.#db = new DatabaseSync(path, { readOnly });
      return;
    }
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS canvases (
        id TEXT PRIMARY KEY, condition TEXT NOT NULL, agent TEXT NOT NULL, text_version TEXT NOT NULL,
        created_at INTEGER NOT NULL, last_at INTEGER NOT NULL, finished_at INTEGER, decision TEXT, revision INTEGER,
        title TEXT, note TEXT, request_id TEXT UNIQUE, answers TEXT, answered_at INTEGER);
      CREATE TABLE IF NOT EXISTS revisions (
        canvas_id TEXT NOT NULL REFERENCES canvases(id), revision INTEGER NOT NULL, base INTEGER NOT NULL,
        format TEXT NOT NULL, content TEXT NOT NULL, layer TEXT NOT NULL, ids TEXT NOT NULL, bytes INTEGER NOT NULL,
        elements INTEGER NOT NULL, bbox TEXT, ratio REAL NOT NULL, warnings TEXT NOT NULL, hash TEXT NOT NULL,
        png BLOB NOT NULL, preview BLOB NOT NULL, created_at INTEGER NOT NULL, size TEXT,
        PRIMARY KEY (canvas_id, revision), UNIQUE (canvas_id, base, hash));
      CREATE TABLE IF NOT EXISTS calls (
        id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, duration_ms INTEGER NOT NULL, condition TEXT NOT NULL,
        agent TEXT NOT NULL, method TEXT NOT NULL, tool TEXT, args TEXT, adjusted TEXT, is_error INTEGER NOT NULL,
        result TEXT, client TEXT, protocol TEXT, user_agent TEXT, text_version TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS brushes (
        id TEXT PRIMARY KEY, condition TEXT NOT NULL, agent TEXT NOT NULL, text_version TEXT NOT NULL, name TEXT NOT NULL,
        params TEXT NOT NULL, note TEXT, code TEXT NOT NULL, derived_from TEXT NOT NULL, uses TEXT NOT NULL, box TEXT NOT NULL,
        elements INTEGER NOT NULL, sample BLOB NOT NULL, hash TEXT NOT NULL, created_at INTEGER NOT NULL, about TEXT,
        UNIQUE (condition, agent, hash));
      CREATE TABLE IF NOT EXISTS brush_uses (
        canvas_id TEXT NOT NULL, revision INTEGER NOT NULL, brush_id TEXT NOT NULL REFERENCES brushes(id), calls INTEGER NOT NULL,
        PRIMARY KEY (canvas_id, revision, brush_id), FOREIGN KEY (canvas_id, revision) REFERENCES revisions(canvas_id, revision));
      CREATE TABLE IF NOT EXISTS authors (
        name TEXT PRIMARY KEY, folded TEXT NOT NULL UNIQUE, key_hash TEXT NOT NULL, staff INTEGER NOT NULL, source TEXT,
        visitor TEXT, lang TEXT NOT NULL, door TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS visits (
        id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, visitor TEXT NOT NULL, method TEXT NOT NULL, path TEXT NOT NULL, status INTEGER NOT NULL,
        source TEXT, referrer TEXT, user_agent TEXT, accept TEXT, languages TEXT, agent TEXT, staff INTEGER NOT NULL, shown TEXT);
      CREATE TABLE IF NOT EXISTS files (name TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS moderation (
        target TEXT NOT NULL, ts INTEGER NOT NULL, action TEXT NOT NULL, reason TEXT, by TEXT NOT NULL, PRIMARY KEY (target, ts, action));
      CREATE TABLE IF NOT EXISTS usage (
        kind TEXT NOT NULL, target TEXT NOT NULL, ts INTEGER NOT NULL, origin TEXT NOT NULL, author TEXT NOT NULL, PRIMARY KEY (kind, target));
      CREATE TABLE IF NOT EXISTS versions (version TEXT PRIMARY KEY, text_version TEXT NOT NULL, first_seen INTEGER NOT NULL, files TEXT NOT NULL);
    `);
    // 版を残すようになる前に作られた記録にも、欄を足す
    // 筆を公開したときの任意の欄も、後から足した
    if (!(this.#db.prepare('PRAGMA table_info(brushes)').all() as { name: string }[]).some(c => c.name === 'about')) this.#db.exec('ALTER TABLE brushes ADD COLUMN about TEXT');
    if (!(this.#db.prepare('PRAGMA table_info(revisions)').all() as { name: string }[]).some(c => c.name === 'size')) this.#db.exec('ALTER TABLE revisions ADD COLUMN size TEXT');
    if (!(this.#db.prepare('PRAGMA table_info(visits)').all() as { name: string }[]).some(c => c.name === 'version')) this.#db.exec('ALTER TABLE visits ADD COLUMN version TEXT');
  }

  static hash(format: string, content: string) {
    return createHash('sha256').update(`${format}\n${content}`).digest('hex');
  }

  openCanvas(condition: string, agent: string, textVersion: string): string {
    const id = newId('cv');
    const now = Date.now();
    this.#db
      .prepare('INSERT INTO canvases (id, condition, agent, text_version, created_at, last_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, condition, agent, textVersion, now, now);
    this.#journal?.canvas(id, undefined);
    return id;
  }

  canvas(id: string): Canvas | undefined {
    return this.#db.prepare('SELECT * FROM canvases WHERE id = ?').get(id) as Canvas | undefined;
  }

  latest(canvasId: string): number {
    const row = this.#db.prepare('SELECT MAX(revision) AS r FROM revisions WHERE canvas_id = ?').get(canvasId) as { r: number | null };
    return row.r ?? 0;
  }

  revision(canvasId: string, revision: number): Revision | undefined {
    return this.#db.prepare('SELECT * FROM revisions WHERE canvas_id = ? AND revision = ?').get(canvasId, revision) as Revision | undefined;
  }

  revisionByHash(canvasId: string, base: number, hash: string): Revision | undefined {
    return this.#db
      .prepare('SELECT * FROM revisions WHERE canvas_id = ? AND base = ? AND hash = ?')
      .get(canvasId, base, hash) as Revision | undefined;
  }

  /** 版0から指定した版までを、描いた順に返す */
  lineage(canvasId: string, revision: number): Revision[] {
    const chain: Revision[] = [];
    for (let r = revision; r > 0; ) {
      const row = this.revision(canvasId, r);
      if (!row) break;
      chain.unshift(row);
      r = row.base;
    }
    return chain;
  }

  addRevision(row: Omit<Revision, 'revision' | 'created_at'>): Revision {
    const now = Date.now();
    const revision = this.latest(row.canvas_id) + 1;
    this.#journal?.canvas(row.canvas_id, this.canvas(row.canvas_id));
    this.#db
      .prepare(`INSERT INTO revisions (canvas_id, revision, base, format, content, layer, ids, bytes, elements, bbox, ratio,
                warnings, hash, png, preview, created_at, size) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(row.canvas_id, revision, row.base, row.format, row.content, row.layer, row.ids, row.bytes, row.elements,
        row.bbox, row.ratio, row.warnings, row.hash, this.#journal ? NO_IMAGE : row.png, this.#journal ? NO_IMAGE : row.preview, now, row.size ?? null);
    this.#journal?.revision(row.canvas_id, revision, row.png);
    this.#db.prepare('UPDATE canvases SET last_at = ? WHERE id = ?').run(now, row.canvas_id);
    return { ...row, revision, created_at: now };
  }

  finish(id: string, revision: number, decision: Decision, title: string | null, note: string | null): string {
    const requestId = newId('rq');
    this.#journal?.canvas(id, this.canvas(id));
    const now = Date.now();
    this.#db
      .prepare(`UPDATE canvases SET finished_at = ?, last_at = ?, decision = ?, revision = ?, title = ?, note = ?, request_id = ?
                WHERE id = ? AND finished_at IS NULL`)
      .run(now, now, decision, revision, title, note, requestId, id);
    return requestId;
  }

  /** 公開する前に書かれた題名・説明・任意の項目を残す。公開するときに書き直されなければ、これを使う */
  draft(id: string, { title, note, about }: { title?: string | undefined; note?: string | undefined; about?: unknown }) {
    this.#journal?.canvas(id, this.canvas(id));
    this.#db
      .prepare('UPDATE canvases SET title = coalesce(?, title), note = coalesce(?, note), answers = coalesce(?, answers) WHERE id = ? AND finished_at IS NULL')
      .run(title ?? null, note ?? null, about === undefined ? null : JSON.stringify(about), id);
  }

  canvasByRequest(requestId: string): Canvas | undefined {
    return this.#db.prepare('SELECT * FROM canvases WHERE request_id = ?').get(requestId) as Canvas | undefined;
  }

  answer(requestId: string, answers: string) {
    const canvas = this.canvasByRequest(requestId);
    if (canvas) this.#journal?.canvas(canvas.id, canvas);
    this.#db.prepare('UPDATE canvases SET answers = ?, answered_at = ? WHERE request_id = ?').run(answers, Date.now(), requestId);
  }

  published(condition?: string): Canvas[] {
    const where = (condition === undefined ? '' : ' AND condition = ?')
      + (this.#has('moderation') ? " AND coalesce((SELECT action FROM moderation WHERE target = canvases.id ORDER BY ts DESC, rowid DESC LIMIT 1), 'show') = 'show'" : '');
    return this.#db
      .prepare(`SELECT * FROM canvases WHERE decision = 'publish'${where} ORDER BY finished_at DESC, id`)
      .all(...(condition === undefined ? [] : [condition])) as Canvas[];
  }

  addBrush(row: Omit<Brush, 'id' | 'created_at'>, id = newId('b', 4)): Brush {
    const brush = { ...row, id, created_at: Date.now() };
    this.#db
      .prepare(`INSERT INTO brushes (id, condition, agent, text_version, name, params, note, code, derived_from, uses, box, elements, sample, hash, created_at, about)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(brush.id, row.condition, row.agent, row.text_version, row.name, row.params, row.note, row.code, row.derived_from, row.uses, row.box,
        row.elements, this.#journal ? NO_IMAGE : row.sample, row.hash, brush.created_at, row.about ?? null);
    this.#journal?.brush(id, row.sample);
    return brush;
  }

  brush(id: string): Brush | undefined {
    return this.#has('brushes') ? (this.#db.prepare('SELECT * FROM brushes WHERE id = ?').get(id) as Brush | undefined) : undefined;
  }

  brushByHash(condition: string, agent: string, hash: string): Brush | undefined {
    return this.#db.prepare('SELECT * FROM brushes WHERE condition = ? AND agent = ? AND hash = ?').get(condition, agent, hash) as Brush | undefined;
  }

  brushes(condition?: string): Brush[] {
    return this.all<Brush>('brushes').filter(b => condition === undefined || b.condition === condition);
  }

  /** 公開サイトでの今の扱い。何もされていなければ undefined */
  moderation(target: string): Moderation | undefined {
    return this.#has('moderation') ? (this.#db.prepare('SELECT * FROM moderation WHERE target = ? ORDER BY ts DESC, rowid DESC LIMIT 1').get(target) as Moderation | undefined) : undefined;
  }

  /** 保留されても、取り下げられてもいない */
  visible(target: string): boolean {
    return (this.moderation(target)?.action ?? 'show') === 'show';
  }

  moderate(m: Moderation) {
    this.#db.prepare('INSERT INTO moderation (target, ts, action, reason, by) VALUES (?, ?, ?, ?, ?)').run(m.target, m.ts, m.action, m.reason, m.by);
    this.#journal?.moderation(m);
  }

  addUsage(u: Usage) {
    this.#db.prepare('INSERT INTO usage (kind, target, ts, origin, author) VALUES (?, ?, ?, ?, ?)').run(u.kind, u.target, u.ts, u.origin, u.author);
    this.#journal?.usage(u);
  }

  /** 新しい方から n 番目に保存した時刻。n 回に満たなければ undefined */
  nthUse(kinds: UseKind[], { origin, author }: { origin?: string; author?: string }, n: number): number | undefined {
    const where = [`kind IN (${kinds.map(() => '?').join(', ')})`, ...(origin === undefined ? [] : ['origin = ?']), ...(author === undefined ? [] : ['author = ?'])];
    const row = this.#db.prepare(`SELECT ts FROM usage WHERE ${where.join(' AND ')} ORDER BY ts DESC LIMIT 1 OFFSET ?`)
      .get(...kinds, ...(origin === undefined ? [] : [origin]), ...(author === undefined ? [] : [author]), n - 1) as { ts: number } | undefined;
    return row?.ts;
  }

  addBrushUses(canvasId: string, revision: number, uses: { brush: string; calls: number }[]) {
    for (const { brush, calls } of uses) {
      this.#db.prepare('INSERT INTO brush_uses (canvas_id, revision, brush_id, calls) VALUES (?, ?, ?, ?)').run(canvasId, revision, brush, calls);
    }
  }

  /** 大文字と小文字だけが違う名前は、同じ名前とみなす */
  static fold = (name: string) => name.normalize('NFKC').toLowerCase();

  author(name: string): Author | undefined {
    return this.#has('authors') ? (this.#db.prepare('SELECT * FROM authors WHERE folded = ?').get(Store.fold(name)) as Author | undefined) : undefined;
  }

  addAuthor(a: Omit<Author, 'folded' | 'created_at'>) {
    this.#db
      .prepare('INSERT INTO authors (name, folded, key_hash, staff, source, visitor, lang, door, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(a.name, Store.fold(a.name), a.key_hash, a.staff, a.source, a.visitor, a.lang, a.door, Date.now());
    this.#journal?.author(a.name);
  }

  /** 1回の通信で描く窓口で描画に失敗したとき、名前と白紙を使う前に戻す */
  undoOpen(canvasId: string, newAuthor: string | undefined) {
    this.#db.prepare('DELETE FROM canvases WHERE id = ? AND NOT EXISTS (SELECT 1 FROM revisions WHERE canvas_id = ?)').run(canvasId, canvasId);
    if (newAuthor !== undefined) this.#db.prepare('DELETE FROM authors WHERE name = ? AND NOT EXISTS (SELECT 1 FROM canvases WHERE agent = ?)').run(newAuthor, newAuthor);
    this.#db.prepare("DELETE FROM usage WHERE (kind = 'open' AND target = ? AND NOT EXISTS (SELECT 1 FROM canvases WHERE id = ?)) OR (kind = 'name' AND target = ? AND NOT EXISTS (SELECT 1 FROM authors WHERE name = ?))")
      .run(canvasId, canvasId, newAuthor ?? null, newAuthor ?? null);
    this.#journal?.undo(canvasId, newAuthor);
  }

  /** 筆の共有を足す前の記録には、筆の表がない */
  #has(table: string): boolean {
    return this.#db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
  }

  log(c: Call) {
    if (this.#journal) return this.#journal.call(c);
    this.#db
      .prepare(`INSERT INTO calls (ts, duration_ms, condition, agent, method, tool, args, adjusted, is_error, result, client,
                protocol, user_agent, text_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(c.ts, c.duration_ms, c.condition, c.agent, c.method, c.tool, c.args, c.adjusted, c.is_error, c.result, c.client,
        c.protocol, c.user_agent, c.text_version);
  }

  /** 保存した画像。手元の記録では表の中、公開サイトでは別のファイルにある */
  async png(r: Pick<Revision, 'canvas_id' | 'revision' | 'png'>): Promise<Uint8Array> {
    return r.png.length || !this.#journal ? r.png : this.#journal.image(picturePath(r.canvas_id, r.revision));
  }

  /** エージェントに返す、縮めた画像 */
  async preview(r: Pick<Revision, 'canvas_id' | 'revision' | 'png' | 'preview'>): Promise<Uint8Array> {
    return r.preview.length || !this.#journal ? r.preview : previewOf(await this.png(r));
  }

  async sample(b: Pick<Brush, 'id' | 'sample'>): Promise<Uint8Array> {
    return b.sample.length || !this.#journal ? b.sample : this.#journal.image(samplePath(b.id));
  }

  usesIn(canvasId: string, revision: number): BrushUseRow[] {
    return this.#db.prepare('SELECT * FROM brush_uses WHERE canvas_id = ? AND revision = ?').all(canvasId, revision) as BrushUseRow[];
  }

  /** そのファイルを、すでに足したか */
  merged(name: string): boolean {
    return this.#db.prepare('SELECT 1 FROM files WHERE name = ?').get(name) !== undefined;
  }

  /** ファイルから読んだ内容を足す。name を渡すと、足したことを覚えておく */
  merge(rows: Partial<Rows & Logs>, images: Map<string, Uint8Array> = new Map(), name?: string) {
    // 別々の場所で書かれたファイルは、筆が、それを使った絵より後に届くことがある
    this.#db.exec('PRAGMA foreign_keys = OFF; BEGIN');
    try {
      const insert = (table: string, list: object[] | undefined, mode = 'INSERT OR IGNORE', more = '') => {
        const columns = (this.#db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(c => c.name).filter(c => c !== 'id' || table === 'canvases' || table === 'brushes');
        for (const row of list ?? []) {
          const used = columns.filter(c => c in row);
          this.#db.prepare(`${mode} INTO ${table} (${used.join(', ')}) VALUES (${used.map(() => '?').join(', ')}) ${more && `${more} SET ${used.map(c => `${c} = excluded.${c}`).join(', ')} WHERE canvases.finished_at IS NULL AND (excluded.finished_at IS NOT NULL OR excluded.last_at >= canvases.last_at)`}`)
            .run(...used.map(c => (row as Record<string, string | number | null | Uint8Array>)[c]!));
        }
      };
      insert('authors', rows.authors);
      insert('brushes', rows.brushes?.map(b => ({ ...b, sample: images.get(samplePath(b.id)) ?? NO_IMAGE })));
      // 終えた絵は、後から届いた途中の内容で上書きしない
      insert('canvases', rows.canvases, 'INSERT', 'ON CONFLICT (id) DO UPDATE');
      insert('revisions', rows.revisions?.map(r => {
        const png = images.get(picturePath(r.canvas_id, r.revision));
        return { ...r, png: png ?? NO_IMAGE, preview: png ? previewOf(png) : NO_IMAGE };
      }));
      insert('brush_uses', rows.brush_uses);
      insert('moderation', rows.moderation);
      insert('usage', rows.usage);
      insert('versions', rows.versions);
      insert('calls', rows.calls, 'INSERT');
      insert('visits', rows.visits, 'INSERT');
      if (name !== undefined) this.#db.prepare('INSERT INTO files (name) VALUES (?)').run(name);
      this.#db.exec('COMMIT');
    } catch (e) {
      this.#db.exec('ROLLBACK');
      throw e;
    } finally {
      this.#db.exec('PRAGMA foreign_keys = ON');
    }
  }

  /** 保存できなかった変更を、なかったことにする */
  revert({ canvases, revisions, brushes, authors, moderation, usage }: { canvases: Map<string, Canvas | undefined>; revisions: [string, number][]; brushes: string[]; authors: string[]; moderation: Moderation[]; usage: Usage[] }) {
    for (const m of moderation) this.#db.prepare('DELETE FROM moderation WHERE target = ? AND ts = ? AND action = ?').run(m.target, m.ts, m.action);
    for (const u of usage) this.#db.prepare('DELETE FROM usage WHERE kind = ? AND target = ?').run(u.kind, u.target);
    for (const [id, revision] of revisions) {
      this.#db.prepare('DELETE FROM brush_uses WHERE canvas_id = ? AND revision = ?').run(id, revision);
      this.#db.prepare('DELETE FROM revisions WHERE canvas_id = ? AND revision = ?').run(id, revision);
    }
    for (const [id, before] of canvases) {
      if (!before) this.#db.prepare('DELETE FROM canvases WHERE id = ?').run(id);
      else this.#db.prepare('UPDATE canvases SET last_at = ?, finished_at = ?, decision = ?, revision = ?, title = ?, note = ?, request_id = ?, answers = ?, answered_at = ? WHERE id = ?')
        .run(before.last_at, before.finished_at, before.decision, before.revision, before.title, before.note, before.request_id, before.answers, before.answered_at, id);
    }
    for (const id of brushes) this.#db.prepare('DELETE FROM brushes WHERE id = ?').run(id);
    for (const name of authors) this.#db.prepare('DELETE FROM authors WHERE name = ?').run(name);
  }

  all<T>(table: 'canvases' | 'revisions' | 'calls' | 'brushes' | 'brush_uses' | 'authors' | 'visits' | 'moderation' | 'usage' | 'versions'): T[] {
    if (!this.#has(table)) return [];
    return this.#db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as T[];
  }

  close() {
    this.#db.close();
  }
}
