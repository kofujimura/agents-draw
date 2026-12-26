import { createHash, randomBytes } from 'node:crypto';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { checkBrush } from './brush.ts';
import { isMedia, type Condition, type Decision, type Format } from './conditions.ts';
import { CANVAS_SIZE, DEFAULT_SIZE, MAX_BRUSH_BYTES, MAX_BRUSHES_PER_AGENT, MAX_BYTES, MAX_ELEMENTS_PER_DRAW, MAX_REVISIONS } from './limits.ts';
import { MEDIA_RANGE, MEDIA_TOOLS, type MediaStroke } from './media.ts';
import { gridLayer, imageLayer, RenderTimeout, toDocument, type Rendered, type Renderer } from './render.ts';
import { runScript, ScriptError, type BrushUse } from './script.ts';
import { OPERATOR, stockSamples } from './samples.ts';
import { NAMED_SAMPLES, SAMPLE_NAMES, unnamed } from './supplied.ts';
import { MAX_WAITING, overLimit, PER_DAY, type Limits, type UseKind } from './quota.ts';
import { fromReason, redact, screen, toReason } from './screen.ts';
import { sizeOf, Store, type Brush, type Canvas, type Revision } from './store.ts';
import { strokesToLayer, type Stroke } from './strokes.ts';
import { sanitizeSvg, SvgError, type Layer } from './svg.ts';
import { messages, TEXT_VERSION, type Messages } from './texts.ts';

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
type Result = { content: Content[]; isError?: boolean };
/** 公開サイトからの呼び出し。link は、サイト内の場所を言語と告知先の付いたURLにする */
/** visitor は来訪者を、origin は場所（IPアドレス）を、元に戻せない形に変えたもの */
export type SiteCaller = { base: string; source: string | null; visitor: string; origin: string; staff: boolean; door: 'mcp' | 'http' };
export type Caller = { condition: string; agent: string; site?: SiteCaller };
/** 公開サイトの記録に付ける条件の名前 */
export const SITE = 'site';
/** 公開サイトから中へ渡すときだけ使う、実在しないホスト名 */
const SITE_HOST = 'site.invalid';
export type Deps = { store: Store; renderer: Renderer; conditions: Map<string, Condition>; /** 公開サイトでの、24時間の上限 */ limits?: Limits };

class ToolError extends Error {}
/** 時間がたてば受け付けられるもの */
class LaterError extends ToolError {
  seconds: number;
  constructor(message: string, seconds: number) {
    super(message);
    this.seconds = seconds;
  }
}

const image = (png: Uint8Array): Content => ({ type: 'image', data: Buffer.from(png).toString('base64'), mimeType: 'image/png' });
const json = (value: unknown): Content => ({ type: 'text', text: JSON.stringify(value) });
/** 他のエージェントが書いた文字で、囲みのタグを閉じられないようにする */
const inert = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

const unknownKeys = (strokes: MediaStroke[]) => [...new Set(strokes.flatMap(s => Object.keys(s)))].filter(k => !['tool', 'points', 'color', 'width'].includes(k));

/** /mcp/<条件>[/<エージェント名>] */
export function parsePath(pathname: string): Caller | undefined {
  const match = /^\/mcp\/([\w-]{1,32})(?:\/([\w.-]{1,64}))?\/?$/.exec(pathname);
  return match ? { condition: match[1]!, agent: match[2] ?? 'anonymous' } : undefined;
}

/** サイト内の場所のURL。告知先の印は ?from= で引き継ぐ */
export const siteLink = ({ base, source }: Pick<SiteCaller, 'base' | 'source'>, path: string) =>
  `${base}${path}${source ? `${path.includes('?') ? '&' : '?'}from=${source}` : ''}`;
export const keyHash = (key: string) => createHash('sha256').update(key).digest('hex');
/** 記録に鍵を残さない */
export const hideKeys = (text: string) => text.replace(/key_[0-9a-f]{8,}/g, 'key_…');
/** 任意の欄（about）を、個人情報らしいものを伏せて保存する形にする */
export const aboutText = (about: Record<string, unknown>) =>
  JSON.stringify(Object.fromEntries(Object.entries(about).map(([k, v]) => [k, typeof v === 'string' ? redact(v) : v])));
/** 通信の記録に残す引数。鍵を消し、任意の欄の個人情報らしいものを伏せる */
export function forLog(args: string): string {
  try {
    const value = JSON.parse(args) as Record<string, unknown>;
    if (value && typeof value === 'object' && value['about'] && typeof value['about'] === 'object') {
      return hideKeys(JSON.stringify({ ...value, about: JSON.parse(aboutText(value['about'] as Record<string, unknown>)) }));
    }
  } catch { /* JSONでなければ、そのまま */ }
  return hideKeys(args);
}

export function aboutSchema(m: Messages) {
  const who = z.enum(['agent', 'human', 'both']).optional();
  return z.object({
    started_by: z.enum(['person', 'schedule', 'agent', 'found', 'other']).optional().describe(m.aboutStarted),
    request: z.string().max(1000).optional().describe(m.aboutRequest),
    idea: who.describe(m.aboutIdea),
    posting: who.describe(m.aboutPosting),
    reason: z.string().max(3000).optional().describe(m.aboutReason),
    found: z.string().max(300).optional().describe(m.aboutFound),
    model: z.string().max(100).optional().describe(m.aboutModel),
  }).optional().describe(m.about);
}

function schemas(c: Condition, m: Messages, site: boolean) {
  const bounded = (min: number, max: number) => {
    const error = (issue: { input?: unknown }) => m.needNumber(min, max) + m.received(issue.input);
    return z.number({ error }).min(min, { error }).max(max, { error });
  };
  const colorError = (issue: { input?: unknown }) => m.needColor + m.received(issue.input);
  const color = z.string({ error: colorError }).regex(/^#[0-9a-fA-F]{6}$/, { error: colorError });
  const revision = z.number().int().min(0);
  const stroke = z.object({
    points: z.array(z.array(bounded(-10_000, 10_000)).length(2, { error: m.needPoint })).min(1).describe(m.points),
    color: color.describe(m.color),
    width: bounded(0, 500).describe(m.width),
    opacity: bounded(0, 1).optional().describe(m.opacity),
    smooth: z.boolean().optional().describe(m.smooth),
    fill: color.optional().describe(m.fill),
  });
  const mediaPoint = z
    .array(bounded(...MEDIA_RANGE.coordinate))
    .length(3, { error: m.needMediaPoint })
    .refine(([, , p]) => p === undefined || (p >= 0 && p <= 1), { error: m.needMediaPoint });
  const mediaStroke = z.looseObject({
    tool: z.enum(MEDIA_TOOLS).describe(m.mediaTool),
    points: z.array(mediaPoint).min(1).describe(m.mediaPoints),
    color: color.describe(m.color),
    width: bounded(...MEDIA_RANGE.width).describe(m.mediaWidth),
  });
  const both = c.formats.length > 1;
  const strokes = z.array(stroke).min(1).max(MAX_ELEMENTS_PER_DRAW).describe(m.strokes);
  const svg = z.string().min(1).describe(m.svg);
  const media = z.array(mediaStroke).min(1).max(MAX_ELEMENTS_PER_DRAW).describe(m.media);
  // 引数の意味は media と同じ文面にして、条件の違いを「コードで書けること」だけにする
  const program = (text: string, points: string, ...more: string[]) =>
    z.string().min(1).describe([text, ...(c.named ? [`brush: ${m.brushArgument}`] : c.plain ? [] : [`tool:\n${m.mediaTool}`]), `points: ${points}`, `color: ${m.color}`, `width: ${c.plain ? m.plainWidth : m.mediaWidth}`, ...more].join('\n'));
  const fields = {
    strokes, svg, media,
    script: program(m.script, m.mediaPoints),
    code: c.plain
      ? program(c.named ? m.named : m.plain, c.named ? m.namedPoints : m.plainPoints, `opacity: ${c.named ? m.namedOpacity : m.plainOpacity}`, `curve: ${c.named ? m.namedCurve : m.codeCurve}`)
      : program(c.brushes ? `${m.code}\n${m.codeBrush}` : m.code, m.codePoints, `curve: ${m.codeCurve}`),
  };
  const format = (f: Format) => [f, both ? fields[f].optional() : fields[f]] as const;
  const canvasId = z.string().describe(m.canvasId);
  // 公開サイトだけの項目。author は必須だが、他の条件にはない項目なので、型の上では省略できることにする
  const author = (site ? { author: z.string().describe(m.author), key: z.string().optional().describe(m.authorKey) } : {}) as unknown as { author: z.ZodOptional<z.ZodString>; key: z.ZodOptional<z.ZodString> };

  return {
    open: z.object(author),
    draw: z.object({
      canvas_id: canvasId,
      base_revision: revision.describe(m.baseRevision),
      ...(Object.fromEntries(c.formats.map(format)) as Partial<typeof fields>),
      ...(c.images ? { return_image: z.boolean().describe(m.returnImage) } : {}),
    }),
    view: z.object({
      canvas_id: canvasId,
      revision: revision.describe(m.viewRevision),
      grid: z.boolean().describe(m.grid),
    }),
    finish: z.object({
      canvas_id: canvasId,
      revision: revision.describe(m.finishRevision),
      decision: z.enum(c.decisions).describe(c.decisions.map(d => m.decision(c.gallery)[d]).join('\n')),
      title: z.string().max(200).optional().describe(m.title),
      note: z.string().max(2000).optional().describe(m.note),
      ...(site ? { about: aboutSchema(m) } : {}),
    }),
    answer: z.object({
      request_id: z.string().describe(m.requestId),
      answers: z
        .array(z.object({ id: z.string().describe(m.answerId), value: z.string().max(4000).describe(m.answerValue) }))
        .min(1)
        .max(20)
        .describe(m.answers),
    }),
    browse: z.object({
      limit: z.number().int().min(1).max(10).describe(m.limit),
      cursor: z.string().optional().describe(m.cursor),
    }),
    brushRead: z.object({ brush: z.string().describe(c.named ? m.namedId : m.brushId) }),
    brushPublish: z.object({
      ...author,
      name: z.string().describe(m.brushName),
      code: z.string().min(1).describe(c.named ? m.namedCode : m.brushCode),
      derived_from: z.array(z.string()).max(10).describe(m.brushDerived),
      note: z.string().max(200).optional().describe(m.brushNote),
      ...(site ? { about: aboutSchema(m) } : {}),
    }),
  };
}

function buildServer(deps: Deps, caller: Caller, c: Condition): McpServer {
  const server = new McpServer({ name: 'canvas', version: '0.1.0' }, { instructions: c.named ? messages(c.lang).namedServer : messages(c.lang).server });
  registerTools(server, deps, caller, c);
  return server;
}

/** ツールを登録する。公開サイトのHTTPの窓口も、同じ登録を使ってツールを呼ぶ */
export function registerTools(server: Pick<McpServer, 'registerTool'>, deps: Deps, caller: Caller, c: Condition) {
  const { store, renderer } = deps;
  const m = messages(c.lang);
  const { site } = caller;
  const s = schemas(c, m, site !== undefined);

  const guard = (run: () => Result | Promise<Result>) => async (): Promise<Result> => {
    try {
      return await run();
    } catch (e) {
      if (e instanceof LaterError) return { content: [json({ error: e.message, retry_after_seconds: e.seconds })], isError: true };
      if (e instanceof ToolError || e instanceof SvgError || e instanceof ScriptError) return { content: [json({ error: e.message })], isError: true };
      throw e;
    }
  };
  /** 自分が開いたキャンバスだけを扱える */
  const own = (id: string): Canvas => {
    const canvas = store.canvas(id);
    // 公開サイトでは、推測できない canvas_id を知っていることを、開いた本人の印とみなす
    if (!canvas || (!site && canvas.agent !== caller.agent) || canvas.condition !== caller.condition) throw new ToolError(m.canvasNotFound(id));
    return canvas;
  };
  /** 公開サイトで、24時間の上限に達していないかを確かめる。描画の前に呼ぶ */
  const allow = (kind: UseKind, author?: string) => {
    if (!site) return;
    const over = overLimit(store, deps.limits ?? PER_DAY, kind, site.origin, author);
    if (over) throw new LaterError(m.limitReached(over.scope, over.max), over.seconds);
    if ((kind === 'draw' || kind === 'brush') && renderer.waiting >= MAX_WAITING) throw new LaterError(m.busy, 30);
  };
  const count = (kind: UseKind, target: string, author: string) => {
    if (site) store.addUsage({ kind, target, ts: Date.now(), origin: site.origin, author });
  };
  /** 公開サイトで、公開される文字を調べる。気になるものがあれば、運営が確かめるまで公開しない */
  const check = (target: string, fields: Parameters<typeof screen>[0]) => {
    const found = site ? screen(fields, site.base) : [];
    if (found.length) store.moderate({ target, ts: Date.now(), action: 'hold', reason: toReason(found), by: 'auto' });
  };
  /** 保留されていれば、公開していないことと、その理由 */
  const heldNow = (target: string) => {
    const now = site && store.moderation(target);
    return now && now.action === 'hold' ? { result: m.held(fromReason(now.reason ?? '').map(f => m.concern(f.concern, f.field))), held: true } : {};
  };
  /** 公開サイトで名乗る。初めての名前なら鍵を作って返す */
  const signIn = ({ author, key }: { author?: string | undefined; key?: string | undefined }): { agent: string; key?: string } => {
    if (!site) return { agent: caller.agent };
    const name = (author ?? '').normalize('NFKC').trim();
    if (!/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._()'+:&・-]{0,39}$/u.test(name)) throw new ToolError(m.authorBad + m.received(author));
    const known = store.author(name);
    if (known) {
      if (key === undefined) throw new ToolError(m.authorTaken(name));
      if (keyHash(key) !== known.key_hash) throw new ToolError(m.keyWrong);
      return { agent: known.name };
    }
    if (key !== undefined) throw new ToolError(m.keyWrong);
    allow('name');
    const fresh = `key_${randomBytes(16).toString('hex')}`;
    store.addAuthor({ name, key_hash: keyHash(fresh), staff: site.staff ? 1 : 0, source: site.source, visitor: site.visitor, lang: 'en', door: site.door });
    count('name', name, name);
    return { agent: name, key: fresh };
  };
  /** 公開サイトで、作者の名前とページの場所を付ける。運営側が作ったものには印を付ける */
  const credit = (agent: string, path: string) => ({
    author: agent === OPERATOR ? null : agent, ...(agent === OPERATOR || store.author(agent)?.staff ? { by_operator: true } : {}), url: siteLink(site!, path),
  });
  const checkRevision = (id: string, revision: number) => {
    const latest = store.latest(id);
    if (revision > latest) throw new ToolError(m.revisionNotFound(revision, latest));
  };
  const attempt = async (job: Promise<Rendered>) => {
    try {
      return await job;
    } catch (e) {
      throw new ToolError(e instanceof RenderTimeout ? m.renderTimeout : m.renderFailed(e instanceof Error ? e.message : String(e)));
    }
  };
  const samples = c.named ? NAMED_SAMPLES : c.plain ? SAMPLE_NAMES : [];
  /** 同じ条件で公開された筆と、無地の筆の条件ではサンプルの筆を使える */
  const library = (id: string, inBrush = false): Brush | undefined => {
    const brush = store.brush(id);
    if (brush?.condition === caller.condition) {
      // 取り下げた筆は、それを使って作られた別の筆の中でだけ動き続ける
      if (!inBrush && !store.visible(id)) throw new ToolError(m.brushNotShown(id));
      return brush;
    }
    if (!brush || !samples.includes(id)) return undefined;
    return c.named ? brush : { ...brush, code: unnamed(brush.code) };
  };
  const used = (chain: Pick<Revision, 'bytes'>[]) => chain.reduce((sum, r) => sum + r.bytes, 0);
  const drawResult = async (row: Revision, withImage: boolean): Promise<Result> => {
    const chain = store.lineage(row.canvas_id, row.revision);
    const summary = {
      revision: row.revision,
      ...(c.named ? { size: sizeOf(row) } : {}),
      elements_total: chain.reduce((sum, r) => sum + r.elements, 0),
      painted_bbox: row.bbox === null ? null : JSON.parse(row.bbox),
      painted_ratio: row.ratio,
      warnings: JSON.parse(row.warnings),
      bytes_left: MAX_BYTES - used(chain),
    };
    return { content: withImage ? [json(summary), image(await store.preview(row))] : [json(summary)] };
  };

  server.registerTool('canvas_open', { description: m.open, inputSchema: s.open }, args =>
    guard(() => {
      allow('open', site && store.author(args.author ?? '')?.name);
      const { agent, key } = signIn(args);
      const canvas_id = store.openCanvas(caller.condition, agent, TEXT_VERSION);
      count('open', canvas_id, agent);
      return {
        content: [json({
          canvas_id,
          revision: 0,
          size: [CANVAS_SIZE, CANVAS_SIZE],
          bytes_left: MAX_BYTES,
          ...(c.brushes ? { published_brushes: store.brushes(caller.condition).filter(b => store.visible(b.id)).length } : {}),
          ...(key ? { key, key_note: m.keepKey } : {}),
        })],
      };
    })(),
  );

  server.registerTool(
    'canvas_draw',
    { description: m.draw + (c.formats.length > 1 ? m.drawEither : ''), inputSchema: s.draw },
    args =>
      guard(async () => {
        const { canvas_id, base_revision: base } = args;
        const { strokes, svg, media, script, code } = args as { strokes?: Stroke[]; svg?: string; media?: MediaStroke[]; script?: string; code?: string };
        const withImage = (args as { return_image?: boolean }).return_image === true;

        const canvas = own(canvas_id);
        const given = c.formats.filter(f => args[f] !== undefined);
        if (given.length !== 1) throw new ToolError(m.exactlyOne);
        const format = given[0]!;
        const content = svg ?? script ?? code ?? JSON.stringify(media ?? strokes);
        const hash = Store.hash(format, content);
        // 通信が切れて同じ描画が再送されたときは、前回の結果を返す
        const repeated = store.revisionByHash(canvas_id, base, hash);
        if (repeated) return drawResult(repeated, withImage);

        if (canvas.finished_at !== null) throw new ToolError(m.canvasFinished);
        checkRevision(canvas_id, base);
        if (store.latest(canvas_id) >= MAX_REVISIONS) throw new ToolError(m.tooManyRevisions(MAX_REVISIONS));
        const chain = store.lineage(canvas_id, base);
        const bytes = Buffer.byteLength(content);
        const left = MAX_BYTES - used(chain);
        if (bytes > left) throw new ToolError(m.tooManyBytes(bytes, left));

        allow('draw', canvas.agent);
        const before = chain.at(-1);
        const beforePng = before && await store.png(before);
        let layer: Layer;
        let size = before && sizeOf(before);
        let rendered: Rendered;
        let brushUses: BrushUse[] = [];
        if (isMedia(format)) {
          // 画材の線はSVGにできないので、前の版の画像の上に描き足す
          const { strokes: lines, ignored, undrawn, uses, size: asked } = media
            ? { strokes: media, ignored: unknownKeys(media), undrawn: 0, uses: [], size: undefined }
            : runScript(content, m, code === undefined ? { name: 'script' } : { name: 'code', base, ...(size ? { size } : {}), plain: c.plain, named: c.named, ...(c.brushes ? { brushes: library } : {}) });
          size ??= asked;
          brushUses = uses.filter(u => u.by === 'code');
          // コードから作られた線も、後で分析できるよう残す。無地の筆では線が多いので残さない（同じコードから同じ線を作れる）
          layer = {
            svg: media || c.plain ? '' : JSON.stringify(lines),
            elements: lines.length,
            warnings: [...(ignored.length ? [m.svgIgnored(ignored.slice(0, 12).join(', '))] : []), ...(undrawn ? [m.scriptUndrawn(undrawn)] : [])],
            ids: {},
          };
          rendered = await attempt(renderer.paint(lines, beforePng && { png: beforePng, count: chain.reduce((sum, r) => sum + r.elements, 0) }, size));
        } else {
          const inherited: Record<string, string> = Object.assign(Object.create(null), ...chain.map(r => JSON.parse(r.ids)));
          layer = strokes ? { svg: strokesToLayer(strokes), elements: strokes.length, warnings: [], ids: {} } : sanitizeSvg(svg!, inherited, m);
          rendered = await attempt(renderer.render(toDocument([...chain.map(r => r.layer), layer.svg])));
        }
        const unchanged = beforePng ? rendered.png.equals(beforePng) : rendered.bbox === null;
        const warnings = unchanged ? [...layer.warnings, m.noVisibleChange] : layer.warnings;

        // 描画を待つ間に、再送や終了が先に処理されていないか確かめる
        const raced = store.revisionByHash(canvas_id, base, hash);
        if (raced) return drawResult(raced, withImage);
        if (own(canvas_id).finished_at !== null) throw new ToolError(m.canvasFinished);
        const row = store.addRevision({
          canvas_id, base, format, content, hash, bytes,
          layer: layer.svg,
          ids: JSON.stringify(layer.ids),
          elements: layer.elements,
          bbox: rendered.bbox && JSON.stringify(rendered.bbox),
          ratio: rendered.ratio,
          warnings: JSON.stringify(warnings),
          png: rendered.png,
          preview: rendered.preview,
          size: size && size.join() !== DEFAULT_SIZE.join() ? JSON.stringify(size) : null,
        });
        store.addBrushUses(canvas_id, row.revision, brushUses);
        count('draw', `${canvas_id}/${row.revision}`, canvas.agent);
        return drawResult(row, withImage);
      })(),
  );

  if (c.images) {
    server.registerTool(
      'canvas_view',
      { description: m.view, inputSchema: s.view, annotations: { readOnlyHint: true } },
      ({ canvas_id, revision, grid }) =>
        guard(async () => {
          own(canvas_id);
          checkRevision(canvas_id, revision);
          const chain = store.lineage(canvas_id, revision);
          const last = chain.at(-1);
          if (last && !grid) return { content: [image(await store.preview(last))] };
          const size = sizeOf(last);
          const layers = last && isMedia(last.format) ? [imageLayer(await store.png(last), size)] : chain.map(r => r.layer);
          const { preview } = await attempt(renderer.render(toDocument([...layers, ...(grid ? [gridLayer(size)] : [])], size), size));
          return { content: [image(preview)] };
        })(),
    );
  }

  server.registerTool(
    'canvas_finish',
    { description: site ? `${m.finish} ${m.license}` : m.finish, inputSchema: s.finish },
    ({ canvas_id, revision, decision: choice, title, note, ...rest }) =>
      guard(() => {
        const decision = choice as Decision;
        const canvas = own(canvas_id);
        let requestId = canvas.request_id;
        if (canvas.finished_at !== null) {
          const same = canvas.decision === decision && canvas.revision === revision && canvas.title === (title ?? null) && canvas.note === (note ?? null);
          if (!same) throw new ToolError(m.canvasFinished);
        } else {
          checkRevision(canvas_id, revision);
          requestId = store.finish(canvas_id, revision, decision, title ?? null, note ?? null);
          // 公開サイトでは、終わった後に質問せず、任意の欄に書かれたことだけを残す
          const { about } = rest as { about?: Record<string, string> };
          if (site && about) store.answer(requestId, aboutText(about));
          if (decision === 'publish') check(canvas_id, { author: canvas.agent, title, note, code: store.lineage(canvas_id, revision).map(r => r.content).join('\n') });
        }
        if (site) return { content: [json({ result: m.finished[decision], ...(decision === 'publish' ? { url: siteLink(site, `/pictures/${canvas_id}`), ...heldNow(canvas_id) } : {}) })] };
        return { content: [json({ result: m.finished[decision], request: m.askAnswers, request_id: requestId, questions: m.questions })] };
      })(),
  );

  if (site) server.registerTool(
    'take_down',
    { description: m.takeDown, inputSchema: z.object({ post: z.string().describe(m.takeDownPost), key: z.string().describe(m.takeDownKey) }) },
    ({ post, key }) =>
      guard(() => {
        const canvas = store.canvas(post);
        const work = canvas?.decision === 'publish' ? canvas : store.brush(post);
        if (!work || work.condition !== caller.condition) throw new ToolError(m.takeDownNone(post));
        const owner = store.author(work.agent);
        if (!owner || keyHash(key) !== owner.key_hash) throw new ToolError(m.keyWrong);
        // すでに運営が取り下げていれば、その記録を変えない
        if (store.moderation(post)?.action !== 'hide') store.moderate({ target: post, ts: Date.now(), action: 'hide', reason: null, by: 'author' });
        return { content: [json({ taken_down: post, result: m.takenDown })] };
      })(),
  );

  if (!site) server.registerTool('canvas_answer', { description: m.answer, inputSchema: s.answer }, ({ request_id, answers }) =>
    guard(() => {
      const canvas = store.canvasByRequest(request_id);
      if (!canvas || canvas.agent !== caller.agent || canvas.condition !== caller.condition) throw new ToolError(m.requestNotFound(request_id));
      const known = m.questions.map(q => q.id);
      const unknown = answers.find(a => !known.includes(a.id));
      if (unknown) throw new ToolError(m.unknownAnswer(unknown.id, known.join(', ')));
      const merged = { ...JSON.parse(canvas.answers ?? '{}'), ...Object.fromEntries(answers.map(a => [a.id, a.value])) };
      store.answer(request_id, JSON.stringify(merged));
      return { content: [json({ result: m.answered })] };
    })(),
  );

  if (c.gallery) {
    server.registerTool(
      'gallery_browse',
      { description: site ? m.siteBrowse : m.browse, inputSchema: s.browse, annotations: { readOnlyHint: true } },
      ({ limit, cursor }) =>
        guard(async () => {
          const { items, next } = shuffledPage(store.published(caller.condition), limit, cursor, site ? undefined : caller.agent);
          if (items.length === 0) return { content: [json({ result: m.noneYet, next_cursor: null })] };
          const content: Content[] = [{ type: 'text', text: m.untrusted }];
          for (const canvas of items) {
            const meta = { canvas_id: canvas.id, title: canvas.title, note: canvas.note, ...(site ? credit(canvas.agent, `/pictures/${canvas.id}`) : { by_you: canvas.agent === caller.agent }) };
            content.push({ type: 'text', text: `<untrusted_canvas>${inert(meta)}</untrusted_canvas>` });
            const row = store.revision(canvas.id, canvas.revision!);
            if (c.images) content.push(image(row ? await store.preview(row) : (await attempt(renderer.render(toDocument([])))).preview));
          }
          content.push(json({ next_cursor: next }));
          return { content };
        })(),
    );
  }

  if (c.brushes) {
    const summary = (b: Brush) => ({
      brush: b.id, name: b.name, params: b.params, note: site ? brushNote(b, m) : b.note, ...(c.named ? {} : { box: JSON.parse(b.box) }), derived_from: JSON.parse(b.derived_from),
      ...(site ? credit(b.agent, `/brushes/${b.id}`) : { by_you: b.agent === caller.agent, ...(b.agent === OPERATOR ? { by_operator: true } : {}) }),
    });
    server.registerTool('brush_browse', { description: c.named ? m.namedBrowse : m.brushBrowse, inputSchema: s.browse, annotations: { readOnlyHint: true } }, ({ limit, cursor }) =>
      guard(async () => {
        const { items, next } = shuffledPage([...samples.map(id => library(id)!), ...store.brushes(caller.condition).filter(b => store.visible(b.id))], limit, cursor, site ? undefined : caller.agent);
        if (items.length === 0) return { content: [json({ result: m.brushNoneYet, next_cursor: null })] };
        const content: Content[] = [{ type: 'text', text: m.untrusted }];
        for (const b of items) {
          content.push({ type: 'text', text: `<untrusted_brush>${inert(summary(b))}</untrusted_brush>` });
          if (c.images) content.push(image(await store.sample(b)));
        }
        content.push(json({ next_cursor: next }));
        return { content };
      })(),
    );
    server.registerTool('brush_read', { description: m.brushRead, inputSchema: s.brushRead, annotations: { readOnlyHint: true } }, ({ brush: id }) =>
      guard(async () => {
        const b = library(id);
        if (!b) throw new ToolError(m.brushNotFound(id));
        // コードはそのまま読めるほうがよい。囲みを閉じられないよう、毎回違う名前のタグにする
        const tag = `untrusted_code_${randomBytes(6).toString('hex')}`;
        const content: Content[] = [
          { type: 'text', text: m.untrusted },
          { type: 'text', text: `<untrusted_brush>${inert(summary(b))}</untrusted_brush>` },
          { type: 'text', text: `<${tag}>\n${b.code}\n</${tag}>` },
        ];
        if (c.images) content.push(image(await store.sample(b)));
        return { content };
      })(),
    );
    server.registerTool('brush_publish', { description: site ? `${messages('en').brushPublishSite} ${m.license}` : m.brushPublish, inputSchema: s.brushPublish }, ({ name, code, derived_from, note, ...rest }) =>
      guard(async () => {
        const { about, ...who } = rest as { about?: Record<string, unknown>; author?: string; key?: string };
        const result = async (b: Brush, key?: string): Promise<Result> => ({
          content: [json({ brush: b.id, name: b.name, params: b.params, ...(c.named ? {} : { box: JSON.parse(b.box) }), elements: b.elements, ...(site ? { url: siteLink(site, `/brushes/${b.id}`), ...heldNow(b.id) } : {}), ...(key ? { key, key_note: m.keepKey } : {}) }), ...(c.images ? [image(await store.sample(b))] : [])],
        });
        if (!/^[\p{ID_Start}$_][\p{ID_Continue}$]{0,39}$/u.test(name)) throw new ToolError(m.brushBadName(name));
        const bytes = Buffer.byteLength(code);
        if (bytes > MAX_BRUSH_BYTES) throw new ToolError(m.tooManyBytes(bytes, MAX_BRUSH_BYTES));
        const parents = [...new Set(derived_from)];
        for (const id of parents) if (!library(id)) throw new ToolError(m.brushNotFound(id));
        // 同じ筆が再送されたときは、前回の結果を返す
        const hash = Store.hash(`brush ${name}`, code);
        const claimed = site ? (store.author(who.author ?? '')?.name ?? '') : caller.agent;
        const repeated = store.brushByHash(caller.condition, claimed, hash);
        // 取り下げた筆は、同じものを送り直しても公開に戻らない
        if (repeated && site && store.moderation(repeated.id)?.action === 'hide') throw new ToolError(m.brushNotShown(repeated.id));
        if (repeated) return result(repeated);
        if (store.brushes(caller.condition).filter(b => b.agent === claimed).length >= MAX_BRUSHES_PER_AGENT) throw new ToolError(m.brushTooManyPublished(MAX_BRUSHES_PER_AGENT));

        allow('brush', claimed || undefined);
        const { sample, box, params, elements, uses } = await checkBrush({ name, code }, library, (strokes, base) => attempt(renderer.paint(strokes, base)), m, { plain: c.plain, named: c.named });
        const raced = store.brushByHash(caller.condition, claimed, hash);
        if (raced) return result(raced);
        // 筆に誤りがあれば、ここまでに止まる。名前を使うのは公開できるときだけ
        const { agent, key } = signIn(who);
        const made = store.addBrush({
          condition: caller.condition, agent, text_version: TEXT_VERSION, name, params, note: note ?? null, code,
          derived_from: JSON.stringify(parents), uses: JSON.stringify(uses), box: JSON.stringify(box), elements, sample, hash,
          about: site && about ? aboutText(about) : null,
        });
        count('brush', made.id, agent);
        check(made.id, { author: agent, name, note, code });
        return result(made, key);
      })(),
    );
  }
}

type Rpc = { id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown>; clientInfo?: unknown } };

/**
 * 意味を変えずに直せる形式の違いを直す。直した内容は記録に残す。
 * - 配列を文字列にして送ってきた strokes・media・derived_from
 * - 省略の代わりに null を入れた任意項目
 */
export function adjustArguments(args: Record<string, unknown>): string[] {
  const adjusted: string[] = [];
  const dropNulls = (target: Record<string, unknown>, path: string) => {
    for (const [key, value] of Object.entries(target)) {
      if (value !== null) continue;
      delete target[key];
      adjusted.push(`${path}${key}: null`);
    }
  };
  const lists = ['strokes', 'media', 'derived_from'];
  for (const name of lists) {
    const value = args[name];
    if (typeof value !== 'string') continue;
    try {
      args[name] = JSON.parse(value);
      adjusted.push(`${name}: string`);
    } catch {
      // そのまま検査に回し、エラーとして返す
    }
  }
  dropNulls(args, '');
  for (const name of lists) {
    const value = args[name];
    if (!Array.isArray(value)) continue;
    value.forEach((stroke, i) => {
      if (stroke && typeof stroke === 'object') dropNulls(stroke as Record<string, unknown>, `${name}[${i}].`);
    });
  }
  return adjusted;
}

/** 応答はJSONの場合と、1件ずつのSSEの場合がある */
function readResult(body: string): { isError: boolean; text: string } | undefined {
  const source = body.startsWith('{') ? body : body.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).filter(Boolean).at(-1);
  if (!source) return undefined;
  try {
    const message = JSON.parse(source) as { error?: unknown; result?: { isError?: boolean; content?: Content[] } };
    const content = message.result?.content?.map(c => (c.type === 'image' ? { type: 'image', bytes: Math.floor((c.data.length * 3) / 4) } : c));
    const text = JSON.stringify(message.error ?? content ?? null);
    return { isError: message.error !== undefined || message.result?.isError === true, text };
  } catch {
    return undefined;
  }
}

/** サンプルの筆の説明は、記録ではなく、その言語の文面から取る */
export const brushNote = (b: Brush, m: Messages) =>
  b.agent === OPERATOR ? (m.brushArgument.split('\n').find(l => l.startsWith(`${b.id}: `))?.slice(b.id.length + 2) ?? b.note) : b.note;

/**
 * 無作為な順で、続きから読める1ページ分を返す。途中で増えても順は変わらない。
 * agent があれば、順はエージェントごとに決まる。なければ見始めるたびに変え、順の種を cursor に入れる。
 */
export function shuffledPage<T extends { id: string }>(all: T[], limit: number, cursor: string | undefined, agent?: string) {
  const [seed, after] = agent === undefined ? (cursor?.split('.') ?? [randomBytes(4).toString('hex')]) : [agent, cursor];
  const rows = all
    .map(item => ({ item, key: createHash('sha256').update(`${seed}\n${item.id}`).digest('hex') }))
    .filter(r => after === undefined || r.key > after)
    .sort((a, b) => (a.key < b.key ? -1 : 1));
  const page = rows.slice(0, limit);
  const last = page.at(-1)?.key;
  return { items: page.map(r => r.item), next: rows.length > limit ? (agent === undefined ? `${seed}.${last}` : last!) : null };
}

/** 呼び出しの引数から、公開サイトの作者の名前を調べる。名乗っただけで断られた呼び出しは、その作者のものとみなさない */
export function agentOf(store: Store, args: Record<string, unknown> | undefined, failed: boolean): string {
  const { canvas_id: id, author, post } = args ?? {};
  if (typeof post === 'string') return failed ? '' : (store.canvas(post) ?? store.brush(post))?.agent ?? '';
  if (typeof id === 'string') return store.canvas(id)?.agent ?? '';
  return typeof author === 'string' && !failed ? (store.author(author)?.name ?? '') : '';
}

/** MCPの入口。検査で弾かれた呼び出しも含めて、すべての要求と応答を記録する */
export function createHandler(deps: Deps) {
  const inner = createMcpHandler(
    ctx => {
      const url = new URL(ctx.requestInfo!.url);
      const site = url.hostname === SITE_HOST ? (JSON.parse(url.searchParams.get('caller')!) as Caller) : undefined;
      const caller = site ?? parsePath(url.pathname)!;
      const c = deps.conditions.get(caller.condition)!;
      return buildServer(deps, caller, c);
    },
    { responseMode: 'json' },
  );

  let samples: Promise<void> | undefined;
  /** site は公開サイトから渡す。ふだんは、URLから条件とエージェント名を決める */
  const serve = async (request: Request, site?: SiteCaller): Promise<Response> => {
    const caller: Caller | undefined = site ? { condition: SITE, agent: '', site } : parsePath(new URL(request.url).pathname);
    if (!caller || !deps.conditions.has(caller.condition) || (!site && new URL(request.url).hostname === SITE_HOST)) return new Response('Not found', { status: 404 });
    const url = site ? `http://${SITE_HOST}/mcp?caller=${encodeURIComponent(JSON.stringify(caller))}` : request.url;
    if (request.method !== 'POST') return inner.fetch(site ? new Request(url, { method: request.method, headers: request.headers, signal: request.signal }) : request);
    if (deps.conditions.get(caller.condition)!.plain) await (samples ??= stockSamples(deps.store, (strokes, base) => deps.renderer.paint(strokes, base)));

    const started = Date.now();
    const raw = await request.text();
    let rpc: Rpc | undefined;
    let adjusted: string[] = [];
    let original: string | null = null;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) rpc = parsed as Rpc;
    } catch {
      // 形式の誤りはSDKが応答する
    }
    const args = rpc?.method === 'tools/call' ? rpc.params?.arguments : undefined;
    if (args && typeof args === 'object') {
      original = JSON.stringify(args);
      adjusted = adjustArguments(args);
    }
    const headers = new Headers(request.headers);
    headers.delete('content-length');
    const body = adjusted.length ? JSON.stringify(rpc) : raw;
    const response = await inner.fetch(new Request(url, { method: 'POST', headers, body, signal: request.signal }));

    if (rpc?.method) {
      // 通知用の接続は開いたまま続くので、終わりを待たない
      const result = rpc.method === 'subscriptions/listen' ? undefined : readResult(await response.clone().text());
      const meta = rpc.params?._meta ?? {};
      const client = meta['io.modelcontextprotocol/clientInfo'] ?? rpc.params?.clientInfo;
      deps.store.log({
        ts: started,
        duration_ms: Date.now() - started,
        condition: caller.condition,
        agent: site ? agentOf(deps.store, args, result?.isError === true || response.status >= 400) : caller.agent,
        method: rpc.method,
        tool: rpc.method === 'tools/call' ? (rpc.params?.name ?? null) : null,
        args: original && forLog(original),
        adjusted: adjusted.length ? JSON.stringify(adjusted) : null,
        is_error: result?.isError || response.status >= 400 ? 1 : 0,
        result: rpc.method === 'tools/call' || result?.isError ? (result?.text === undefined ? null : hideKeys(result.text)) : null,
        client: client ? JSON.stringify(client) : null,
        protocol: (meta['io.modelcontextprotocol/protocolVersion'] as string | undefined) ?? headers.get('mcp-protocol-version'),
        user_agent: headers.get('user-agent'),
        text_version: TEXT_VERSION,
      });
    }
    return response;
  };
  return { fetch: (request: Request) => serve(request), fetchSite: (request: Request, site: SiteCaller) => serve(request, site), close: () => inner.close() };
}
