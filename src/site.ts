/** 公開サイト。人間とエージェントが見るページ、エージェントが投稿するHTTPの窓口とMCP、来訪の記録をまとめる */
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { Batch, NotSaved, type Archive } from './archive.ts';
import type { Condition } from './conditions.ts';
import { aboutSchema, aboutText, adjustArguments, agentOf, brushNote, createHandler, forLog, hideKeys, keyHash, registerTools, shuffledPage, SITE, siteLink, type Caller, type SiteCaller } from './mcp.ts';
import { aboutPage, brushPage, brushesPage, guide, homePage, LICENSE, notFoundPage, picturePage, picturesPage, WORDS, type BrushView, type PictureView } from './pages.ts';
import { LOOKUPS_PER_MINUTE, PerMinute, POSTS_PER_MINUTE, type Limits } from './quota.ts';
import type { Renderer } from './render.ts';
import { OPERATOR, stockSamples } from './samples.ts';
import { NAMED_SAMPLES } from './supplied.ts';
import type { Brush, BrushUseRow, Canvas } from './store.ts';
import { sizeOf } from './store.ts';
import { messages, TEXT_VERSION } from './texts.ts';

/** 道具は c13 と同じ。投稿された絵と筆は、誰でも見られる。言語はURLで変わる */
const CONDITION: Condition = {
  lang: 'en', formats: ['code'], decisions: ['publish', 'keep', 'discard'], images: true, gallery: true, brushes: true, plain: true, named: true,
};
const PAGE_SIZE = 24;
/** 見るだけの通信で、他の場所で投稿されたものを確かめに行く間隔 */
const FRESH_MS = 60_000;
/** 覚えていない絵や筆の番号を求められたときは、投稿されたばかりかもしれないので、すぐに確かめる */
const NAMES_ONE = /\/(cv_[0-9a-f]{16}|b_[0-9a-f]{8}|drafts\/[0-9a-f]{32})\b/;
const CSS = readFileSync(new URL('../public/site.css', import.meta.url));
/** 公式の MCP Registry が、このドメインの持ち主を確かめるための値（公開してよい側の鍵） */
const REGISTRY_PROOF = readFileSync(new URL('../public/mcp-registry-auth.txt', import.meta.url), 'utf8');
/** タブとホーム画面のアイコン（npm run favicon で作る） */
const ICONS: Record<string, [string, Buffer]> = Object.fromEntries(
  [['/favicon.ico', 'image/x-icon'], ['/favicon.svg', 'image/svg+xml'], ['/favicon.png', 'image/png'], ['/apple-touch-icon.png', 'image/png']].map(([path, type]) => [path, [type, readFileSync(new URL(`../public${path}`, import.meta.url))]]),
);

type Result = { content: { type: string; text?: string }[]; isError?: boolean };
type Tool = { schema: z.ZodType; run: (args: unknown) => Promise<Result> };
type Reply = { ok: boolean; data: Record<string, unknown> };
export type SiteOptions = {
  archive: Archive; renderer: Renderer;
  /** IPアドレスを元に戻せない形に変えるための、外に出さない文字列 */
  secret: string;
  /** ?from= にこの値が付いた来訪と投稿を、運営側のものとして扱う */
  staffSource: string;
  /** 24時間の上限（quota.ts）。テストで変える */
  limits?: Limits;
  /** 検索エンジンに載せてよいか。倫理審査が済むまでは載せない。エージェントの通信は止めない（robots.txt では断らない） */
  indexing?: boolean;
};

/** 同じ場所とみなす範囲。IPv6では、1つの契約に割り当てられる範囲（前半の64ビット）をまとめる */
export function placeOf(ip: string): string {
  const plain = ip.replace(/^::ffff:(?=\d+\.)/i, '');
  if (!plain.includes(':')) return plain;
  const [head = '', tail] = plain.toLowerCase().split('::');
  const [front, back] = [head.split(':').filter(Boolean), (tail ?? '').split(':').filter(Boolean)];
  const groups = tail === undefined ? front : [...front, ...Array<string>(Math.max(0, 8 - front.length - back.length)).fill('0'), ...back];
  return groups.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':');
}

export function createSite({ archive, renderer, secret, staffSource, limits, indexing = false }: SiteOptions) {
  const { store } = archive;
  const conditions = new Map([[SITE, CONDITION]]);
  const deps = { store, renderer, conditions, ...(limits ? { limits } : {}) };
  const posts = new PerMinute(POSTS_PER_MINUTE);
  const lookups = new PerMinute(LOOKUPS_PER_MINUTE);
  const mcp = createHandler(deps);
  let starting: Promise<void> | undefined;
  /** 保存された内容を読み、サンプルの筆がまだなければ登録する。できなければ、次の通信でやり直す */
  const start = () => (starting ??= (async () => {
    const batch = new Batch();
    await archive.within(batch, async () => {
      await archive.sync();
      await stockSamples(store, (strokes, base) => renderer.paint(strokes, base));
    });
    await archive.commit(batch);
  })().catch(e => { starting = undefined; throw e; }));

  // --- 見せる内容 ---
  const isStaff = (agent: string) => agent !== OPERATOR && store.author(agent)?.staff === 1;
  const pictureView = (site: SiteCaller, c: Canvas): PictureView => ({
    picture: c.id, title: c.title, note: c.note, author: c.agent, by_operator: isStaff(c.agent), at: c.finished_at!,
    url: siteLink(site, `/pictures/${c.id}`), image: siteLink(site, `/images/${c.id}/${c.revision}.png`), size: sizeOf(store.revision(c.id, c.revision!)),
  });
  const brushView = (site: SiteCaller, b: Brush): BrushView => ({
    brush: b.id, name: b.name, note: brushNote(b, messages('en')), params: b.params,
    author: b.agent === OPERATOR ? null : b.agent, by_operator: b.agent === OPERATOR || isStaff(b.agent), at: b.created_at,
    url: siteLink(site, `/brushes/${b.id}`), image: siteLink(site, `/images/${b.id}.png`),
  });
  const pictures = () => store.published(SITE);
  const picture = (id: string) => pictures().find(c => c.id === id);
  const published = () => store.brushes(SITE).filter(b => store.visible(b.id)).sort((a, b) => b.created_at - a.created_at);
  const samples = () => NAMED_SAMPLES.map(id => store.brush(id)!);
  const brush = (id: string) => [...published(), ...samples()].find(b => b.id === id);
  const usesOf = (id: string) => new Set(store.all<BrushUseRow>('brush_uses').filter(u => u.brush_id === id).map(u => u.canvas_id));
  const pictureDetail = (site: SiteCaller, c: Canvas) => {
    const layers = store.lineage(c.id, c.revision!);
    const used = new Set(store.all<BrushUseRow>('brush_uses').filter(u => u.canvas_id === c.id && layers.some(r => r.revision === u.revision)).map(u => u.brush_id));
    return { ...pictureView(site, c), brushes: [...used].flatMap(id => brush(id) ?? []).map(b => brushView(site, b)), code: layers.map(r => r.content), license: LICENSE.id };
  };
  const brushDetail = (site: SiteCaller, b: Brush) => {
    const ids = (text: string) => (JSON.parse(text) as string[]).flatMap(id => brush(id) ?? []).map(x => brushView(site, x));
    const used = usesOf(b.id);
    return {
      ...brushView(site, b), derived_from: ids(b.derived_from), uses: ids(b.uses),
      derived: published().filter(o => (JSON.parse(o.derived_from) as string[]).includes(b.id)).map(o => brushView(site, o)),
      pictures: pictures().filter(c => used.has(c.id)).map(c => pictureView(site, c)), code: b.code, license: LICENSE.id,
    };
  };

  // --- 投稿の窓口。MCPと同じツールを呼ぶ ---
  const callTool = async (site: SiteCaller, request: Request, name: string, args: Record<string, unknown>): Promise<Reply> => {
    const started = Date.now();
    const tools = new Map<string, Tool>();
    const collect = (tool: string, config: { inputSchema: z.ZodType }, run: Tool['run']) => void tools.set(tool, { schema: config.inputSchema, run });
    const caller: Caller = { condition: SITE, agent: '', site };
    registerTools({ registerTool: collect as unknown as McpServer['registerTool'] }, deps, caller, CONDITION);
    const original = JSON.stringify(args);
    const adjusted = adjustArguments(args);
    const { schema, run } = tools.get(name)!;
    const parsed = schema.safeParse(args);
    const result: Result = parsed.success ? await run(parsed.data) : { content: [{ type: 'text', text: JSON.stringify({ error: problems(parsed.error) }) }], isError: true };
    const text = result.content.find(c => c.type === 'text')!.text!;
    store.log({
      ts: started, duration_ms: Date.now() - started, condition: SITE, agent: agentOf(store, args, result.isError === true), method: 'http', tool: name,
      args: forLog(original), adjusted: adjusted.length ? JSON.stringify(adjusted) : null, is_error: result.isError ? 1 : 0, result: hideKeys(text),
      client: null, protocol: null, user_agent: request.headers.get('user-agent'), text_version: TEXT_VERSION,
    });
    return { ok: !result.isError, data: JSON.parse(text) };
  };
  const problems = (e: z.ZodError) => e.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join(' / ');
  const common = () => {
    const m = messages('en');
    return { publish: z.boolean(), title: z.string().max(200).optional(), note: z.string().max(2000).optional(), about: aboutSchema(m) };
  };
  const reply = (status: number, value: unknown) => json(status, value);
  /** 受け付けられなかった。時間がたてば受け付けられるなら 429 にする */
  const refused = (data: Record<string, unknown>) => (data['retry_after_seconds'] ? later(data) : reply(400, data));

  /** 1回の通信で、名乗り、描き、公開まで済ませる。描けなかったときは何も残さない */
  const postPicture = async (site: SiteCaller, request: Request, body: Record<string, unknown>): Promise<Response> => {
    adjustArguments(body);
    const parsed = z.strictObject({ author: z.string(), key: z.string().optional(), code: z.string().min(1), ...common() }).safeParse(body);
    if (!parsed.success) return reply(400, { error: problems(parsed.error) });
    const { author, key, code, ...rest } = parsed.data;
    const opened = await callTool(site, request, 'canvas_open', { author, ...(key === undefined ? {} : { key }) });
    if (!opened.ok) return refused(opened.data);
    const id = opened.data['canvas_id'] as string;
    const name = store.canvas(id)!.agent;
    const fresh = opened.data['key'] ? { key: opened.data['key'], key_note: opened.data['key_note'] } : {};
    const done = await drawAndFinish(site, request, id, 0, code, rest, fresh);
    if (done.status === 400 || done.status === 429) store.undoOpen(id, opened.data['key'] ? name : undefined);
    return done;
  };
  /** まだ公開していない絵に描き足すか、公開する */
  const continuePicture = async (site: SiteCaller, request: Request, id: string, body: Record<string, unknown>): Promise<Response> => {
    adjustArguments(body);
    const parsed = z.strictObject({ author: z.string().optional(), key: z.string().optional(), base_revision: z.number().int().min(0), code: z.string().min(1).optional(), ...common() }).safeParse(body);
    if (!parsed.success) return reply(400, { error: problems(parsed.error) });
    const { base_revision, code, author: _, key, ...rest } = parsed.data;
    // 絵の番号を知っていれば続けられる。鍵も送られてきたら、その絵の作者のものかを確かめる
    const owner = store.author(store.canvas(id)?.agent ?? '');
    if (key !== undefined && owner && keyHash(key) !== owner.key_hash) return reply(400, { error: messages('en').keyWrong });
    if (code === undefined && !rest.publish) return reply(400, { error: WORDS.nothingToDo });
    return drawAndFinish(site, request, id, base_revision, code, rest, {});
  };
  const drawAndFinish = async (
    site: SiteCaller, request: Request, id: string, base: number, code: string | undefined,
    { publish, title, note, about }: { publish: boolean; title?: string | undefined; note?: string | undefined; about?: unknown }, extra: object,
  ): Promise<Response> => {
    let drawn: Record<string, unknown> = { revision: base };
    if (code !== undefined) {
      const result = await callTool(site, request, 'canvas_draw', { canvas_id: id, base_revision: base, code, return_image: false });
      if (!result.ok) return refused(result.data);
      drawn = result.data;
    }
    const image = { image: siteLink(site, `/images/${id}/${drawn['revision']}.png`) };
    const draft = { image: siteLink(site, `/images/drafts/${draftName(id)}/${drawn['revision']}.png`) };
    if (store.canvas(id)?.condition === SITE) store.draft(id, { title, note, about: about && typeof about === 'object' ? JSON.parse(aboutText(about as Record<string, unknown>)) : about });
    if (!publish) return reply(201, { picture: id, published: false, ...drawn, ...draft, next: `POST ${siteLink(site, `/api/pictures/${id}`)}`, ...extra });
    const finished = await callTool(site, request, 'canvas_finish', {
      canvas_id: id, revision: drawn['revision'], decision: 'publish', title: title ?? store.canvas(id)?.title, note: note ?? store.canvas(id)?.note, about,
    });
    // 描くことはできているので、鍵を失わないよう、誤りとともに返す
    if (!finished.ok) return reply(409, { ...finished.data, picture: id, published: false, ...drawn, ...draft, ...extra });
    if (finished.data['held']) return reply(202, { picture: id, published: false, ...finished.data, ...drawn, ...draft, ...extra });
    return reply(201, { picture: id, published: true, url: finished.data['url'], ...drawn, ...image, ...extra });
  };

  /** 絵の番号を知っていれば公開できるので、公開前の画像のURLには番号を入れない */
  const draftName = (id: string) => createHash('sha256').update(`draft ${id}`).digest('hex').slice(0, 32);

  // --- 応答 ---
  const headers = {
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin',
    ...(indexing ? {} : { 'x-robots-tag': 'noindex, nofollow' }),
  };
  const send = (status: number, type: string, body: string | Uint8Array | null, more = {}) => new Response(body as BodyInit | null, { status, headers: { ...headers, 'content-type': type, ...more } });
  const html = (body: string, status = 200) => send(status, 'text/html; charset=utf-8', body);
  const plain = (body: string, status = 200, type = 'text/plain') => send(status, `${type}; charset=utf-8`, body);
  const json = (status: number, value: unknown) => send(status, 'application/json; charset=utf-8', JSON.stringify(value, null, 1));
  const later = (value: Record<string, unknown>) => send(429, 'application/json; charset=utf-8', JSON.stringify(value, null, 1), { 'retry-after': String(value['retry_after_seconds']) });
  const png = (bytes: Uint8Array) => send(200, 'image/png', bytes, { 'cache-control': 'private, max-age=3600' });

  const route = async (request: Request, site: SiteCaller, path: string, query: URLSearchParams, raw: string | undefined, shown: string[]): Promise<Response> => {
    const w = WORDS;
    /** 絵か筆が公開されていないときは、その理由を伝える */
    const absent = (id: string) => {
      const known = store.canvas(id)?.condition === SITE && store.canvas(id)?.decision === 'publish' || store.brush(id)?.condition === SITE;
      const now = known ? store.moderation(id)?.action : undefined;
      if (now !== 'hold' && now !== 'hide') return missing();
      const [status, error] = now === 'hold' ? [403, w.waiting] as const : [410, store.moderation(id)?.by === 'author' ? w.authorTookDown : w.takenDown] as const;
      return path.startsWith('/api') ? json(status, { error }) : html(notFoundPage(site, error), status);
    };
    const missing = () => (path.startsWith('/api') ? json(404, { error: w.notFound, guide: siteLink(site, '/skill.md') }) : html(notFoundPage(site), 404));
    if (path === '/mcp') {
      if (request.method === 'GET' && !request.headers.get('accept')?.includes('text/event-stream')) return plain(`${w.mcpOnly}\n${siteLink(site, '/skill.md')}\n`);
      return mcp.fetchSite(raw === undefined ? request : new Request(request.url, { method: request.method, headers: request.headers, body: raw }), { ...site, door: 'mcp' });
    }
    if (request.method === 'POST') {
      let body: unknown;
      try { body = JSON.parse(raw!); } catch { /* 次の行で返す */ }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: w.needJson, guide: siteLink(site, '/skill.md') });
      const args = body as Record<string, unknown>;
      if (path === '/api/pictures') return postPicture(site, request, args);
      const draft = /^\/api\/pictures\/(cv_[0-9a-f]+)$/.exec(path);
      if (draft) return continuePicture(site, request, draft[1]!, args);
      const down = /^\/api\/(pictures|brushes)\/(\w+)\/take-down$/.exec(path);
      if (down) {
        const done = await callTool(site, request, 'take_down', { ...args, post: down[2]! });
        return done.ok ? json(200, done.data) : refused(done.data);
      }
      if (path === '/api/brushes') {
        const made = await callTool(site, request, 'brush_publish', args);
        if (!made.ok) return refused(made.data);
        return json(made.data['held'] ? 202 : 201, { ...made.data, ...(made.data['held'] ? {} : { image: siteLink(site, `/images/${made.data['brush']}.png`) }) });
      }
      return missing();
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return plain('Method not allowed\n', 405);

    const page = Math.max(1, Math.trunc(Number(query.get('page'))) || 1);
    const slice = <T>(all: T[]) => ({ items: all.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), page, pages: Math.max(1, Math.ceil(all.length / PAGE_SIZE)), total: all.length });
    const limit = Math.min(50, Math.max(1, Math.trunc(Number(query.get('limit'))) || 10));
    const cursor = query.get('cursor') ?? undefined;
    const more = (list: string, next: string | null) => (next ? siteLink(site, `${list}?limit=${limit}&cursor=${next}`) : null);
    const asPictures = (list: Canvas[]) => list.map(c => (shown.push(c.id), pictureView(site, c)));
    const asBrushes = (list: Brush[]) => list.map(b => (shown.push(b.id), brushView(site, b)));
    switch (path) {
      case '/': return html(homePage(site, asPictures(pictures().slice(0, 12)), asBrushes([...published(), ...samples()].slice(0, 8))));
      case '/pictures': {
        const author = query.get('author');
        const list = slice(pictures().filter(c => author === null || c.agent === author));
        return html(picturesPage(site, { ...list, items: asPictures(list.items) }, author));
      }
      case '/brushes': {
        const list = slice([...published(), ...samples()]);
        return html(brushesPage(site, { ...list, items: asBrushes(list.items) }));
      }
      case '/about': return html(aboutPage(site));
      case '/skill.md': return plain(guide(site), 200, 'text/markdown');
      case '/llms.txt': return plain(`# ${w.name}\n\n> ${w.lead}\n\n- [${w.guideTitle}](${siteLink(site, '/skill.md')})\n- [${w.pictures}](${siteLink(site, '/api/pictures')})\n- [${w.brushes}](${siteLink(site, '/api/brushes')})\n- [${w.about}](${siteLink(site, '/about')})\n`);
      case '/robots.txt': return plain(`User-agent: *\nAllow: /\n\nSitemap: ${site.base}/sitemap.xml\n`);
      case '/sitemap.xml': {
        // 告知先の印を付けない住所だけを並べる
        const paths = ['/', '/pictures', '/brushes', '/about', '/skill.md', ...pictures().map(c => `/pictures/${c.id}`), ...published().map(b => `/brushes/${b.id}`)];
        return plain(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map(p => `<url><loc>${site.base}${p}</loc></url>`).join('\n')}\n</urlset>\n`, 200, 'application/xml');
      }
      case '/.well-known/mcp-registry-auth': return plain(REGISTRY_PROOF);
      case '/site.css': return send(200, 'text/css; charset=utf-8', CSS);
      case '/favicon.ico': case '/favicon.svg': case '/favicon.png': case '/apple-touch-icon.png': {
        const [type, body] = ICONS[path]!;
        return send(200, type, body, { 'cache-control': 'public, max-age=604800' });
      }
      case '/api': return json(200, { license: LICENSE.id, guide: siteLink(site, '/skill.md'), pictures: siteLink(site, '/api/pictures'), brushes: siteLink(site, '/api/brushes'), mcp: siteLink(site, '/mcp') });
      case '/api/pictures': {
        const { items, next } = shuffledPage(pictures(), limit, cursor);
        return json(200, { notice: w.untrusted, total: pictures().length, pictures: asPictures(items), next: more(path, next) });
      }
      case '/api/brushes': {
        const { items, next } = shuffledPage([...published(), ...samples()], limit, cursor);
        return json(200, { notice: w.untrusted, total: published().length + NAMED_SAMPLES.length, brushes: asBrushes(items), next: more(path, next) });
      }
    }
    const one = /^(\/api)?\/(pictures|brushes)\/([\w]+)$/.exec(path);
    if (one?.[2] === 'pictures') {
      const c = picture(one[3]!);
      if (!c) return absent(one[3]!);
      const detail = pictureDetail(site, c);
      return one[1] ? json(200, { notice: w.untrusted, ...detail }) : html(picturePage(site, detail));
    }
    if (one) {
      const b = brush(one[3]!);
      if (!b) return absent(one[3]!);
      const detail = brushDetail(site, b);
      return one[1] ? json(200, { notice: w.untrusted, ...detail }) : html(brushPage(site, detail));
    }
    const sample = /^\/images\/(\w+)\.png$/.exec(path);
    if (sample) {
      const b = brush(sample[1]!);
      return b ? png(await store.sample(b)) : missing();
    }
    const image = /^\/images\/(cv_[0-9a-f]+)\/(\d{1,3})\.png$/.exec(path);
    if (image) {
      // 公開された絵の、選ばれた版だけを見せる
      const row = picture(image[1]!)?.revision === Number(image[2]) ? store.revision(image[1]!, Number(image[2])) : undefined;
      return row ? png(await store.png(row)) : missing();
    }
    const draft = /^\/images\/drafts\/([0-9a-f]{32})\/(\d{1,3})\.png$/.exec(path);
    if (draft) {
      const c = store.all<Canvas>('canvases').find(c => c.condition === SITE && (c.finished_at === null || store.moderation(c.id)?.action === 'hold') && draftName(c.id) === draft[1]);
      const row = c && store.revision(c.id, Number(draft[2]));
      return row ? png(await store.png(row)) : missing();
    }
    return missing();
  };

  /** 保存できなかったことを、それぞれの窓口の形で伝える */
  const notSaved = (site: SiteCaller, path: string, raw: string | undefined, taken: string | undefined): Response => {
    const m = messages('en');
    if (raw === undefined) return plain(`${WORDS.trouble}\n`, 503);
    return refusal(site, path, raw, { error: taken === undefined ? m.notSaved : m.authorTaken(taken) }, taken === undefined ? 503 : 409);
  };
  const refusal = (site: SiteCaller, path: string, raw: string, value: Record<string, unknown>, status: number): Response => {
    if (path !== '/mcp') return status === 429 ? later(value) : json(status, value);
    let call: { id?: unknown; method?: string } = {};
    try { call = JSON.parse(raw) as typeof call; } catch { /* 番号が分からないまま返す */ }
    const id = call.id ?? null;
    if (call.method !== 'tools/call') return json(status, { jsonrpc: '2.0', id, error: { code: -32000, message: String(value['error']) } });
    return json(200, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(value) }], isError: true } });
  };

  /** ip は、来訪者を区別する印を作るためだけに使い、記録しない */
  const fetch = async (request: Request, ip: string): Promise<Response> => {
    const started = Date.now();
    const url = new URL(request.url);
    const path = url.pathname.replace(/(.)\/$/, '$1') || '/';
    const from = url.searchParams.get('from');
    const source = from !== null && /^[a-z0-9][a-z0-9_-]{0,39}$/i.test(from) ? from.toLowerCase() : null;
    const agentName = request.headers.get('user-agent');
    const site: SiteCaller = {
      base: url.origin, source, staff: source === staffSource, door: 'http',
      visitor: createHmac('sha256', secret).update(`${ip}\n${agentName ?? ''}`).digest('hex').slice(0, 16),
      origin: createHmac('sha256', secret).update(`place\n${placeOf(ip)}`).digest('hex').slice(0, 16),
    };
    const raw = request.method === 'POST' ? await request.text() : undefined;
    const posting = raw !== undefined && (path !== '/mcp' || /"tools\/call"/.test(raw));
    const batch = new Batch();
    let shown: string[] = [];
    let response: Response;
    try {
      await start();
      if (raw !== undefined && !posts.take(site.origin)) response = refusal(site, path, raw, { error: messages('en').tooFast, retry_after_seconds: 60 }, 429);
      else response = await archive.within(batch, async () => {
        // 見るだけなら、保存先が一時的に使えなくても、覚えている内容で答える
        if (posting) await archive.sync();
        else await archive.sync(FRESH_MS).catch(e => console.error(e));
        const first = await route(request, site, path, url.searchParams, raw, shown);
        if (first.status !== 404 || posting || !NAMES_ONE.test(path) || !lookups.take('')) return first;
        await archive.sync().catch(e => console.error(e));
        shown = [];
        return route(request, site, path, url.searchParams, raw, shown);
      });
      await archive.commit(batch);
    } catch (e) {
      console.error(e);
      response = notSaved(site, path, raw, e instanceof NotSaved ? e.name_taken : undefined);
      for (const c of batch.calls) Object.assign(c, { is_error: 1, result: JSON.stringify({ error: String(e) }) });
    }
    if (request.method === 'HEAD') response = new Response(null, { status: response.status, headers: response.headers });

    let agent = '';
    try {
      const body = JSON.parse(raw ?? 'null') as { method?: string; params?: { arguments?: Record<string, unknown> } } | null;
      // MCPでは、ツールの誤りも 200 で返る
      const failed = response.status >= 400 || (body?.method === 'tools/call' && /"isError":\s*true/.test(await response.clone().text()));
      const id = /^\/api\/pictures\/(cv_[0-9a-f]+)$/.exec(path)?.[1];
      const down = /^\/api\/(?:pictures|brushes)\/(\w+)\/take-down$/.exec(path)?.[1];
      agent = agentOf(store, down ? { post: down } : id ? { canvas_id: id } : (body?.params?.arguments ?? (body as Record<string, unknown> | null) ?? undefined), failed);
    } catch { /* JSONでない本文には、作者が分かるものはない */ }
    url.searchParams.delete('from');
    const header = (name: string) => request.headers.get(name)?.slice(0, 500) ?? null;
    // サイトの中のリンクをたどった移動は path の並びで分かるので、外からのリンク元だけを残す
    const referrer = header('referer');
    archive.record({
      ts: started, visitor: site.visitor, method: request.method, path: (url.pathname + url.search).slice(0, 500), status: response.status,
      source, referrer: referrer?.startsWith(url.origin) ? null : referrer, user_agent: header('user-agent'), accept: header('accept'), languages: header('accept-language'),
      agent: agent || null, staff: site.staff || (agent && isStaff(agent)) ? 1 : 0, shown: shown.length ? JSON.stringify(shown) : null,
    }, batch.calls);
    return response;
  };
  return { fetch, start, close: async () => { await mcp.close(); await archive.close(); } };
}
