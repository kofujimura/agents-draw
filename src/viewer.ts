import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { localhostHostValidation, localhostOriginValidation } from '@modelcontextprotocol/node';
import { OPERATOR } from './samples.ts';
import type { Brush, BrushUseRow, Canvas, Store } from './store.ts';
import { visitsPage } from './visits.ts';

const asset = (name: string) => readFileSync(new URL(`../public/${name}`, import.meta.url));
const ASSETS: Record<string, [string, Buffer]> = {
  '/': ['text/html; charset=utf-8', asset('index.html')],
  '/app.js': ['text/javascript; charset=utf-8', asset('app.js')],
  '/style.css': ['text/css; charset=utf-8', asset('style.css')],
};
/** 公開サイトで公開を止められている絵の扱い */
const HELD: Record<string, string | undefined> = { hold: 'held', hide: 'hidden' };
export type Source = { name: string; store: Store };

/**
 * 人間用の閲覧専用画面。ふだんは公開されたキャンバスだけを返す。
 * all を true にするのは研究者用の一覧だけで、非公開・破棄・未選択のものも返す。
 * 筆は、公開されたものしか記録にないので、どちらにも出す。
 */
export function createViewer(sources: Source[], all = false) {
  /** 選ばれた版。まだ選ばれていなければ最新の版 */
  const shown = (store: Store, c: Canvas) => (c.decision === null ? store.latest(c.id) : c.revision!);
  const visible = (store: Store, c: Canvas) => (c.decision === 'publish' && store.visible(c.id)) || (all && shown(store, c) > 0);
  const fields = ({ name, store }: Source, c: Canvas) => ({
    id: c.id, agent: c.agent, condition: c.condition, title: c.title, note: c.note, decision: (all && c.decision === 'publish' && HELD[store.moderation(c.id)?.action ?? 'show']) || c.decision,
    revision: shown(store, c), at: c.finished_at ?? c.last_at, ...(all ? { source: name } : {}),
  });
  const find = (id: string) => {
    for (const source of sources) {
      const canvas = source.store.canvas(id);
      if (canvas) return visible(source.store, canvas) ? { source, canvas } : undefined;
    }
    return undefined;
  };

  const listBrushes = ({ name, store }: Source) => {
    const uses = store.all<BrushUseRow>('brush_uses');
    const brushes = store.brushes().filter(b => all || store.visible(b.id));
    const label = (id: string) => ({ id, name: store.brush(id)?.name ?? id });
    // 公開されていない絵に使われたことは、研究者用の一覧でだけ数える
    const canvasesOf = (b: Brush) => [...new Set(uses.filter(u => u.brush_id === b.id).map(u => u.canvas_id))].filter(id => visible(store, store.canvas(id)!));
    return brushes.map(b => ({
      id: b.id, agent: b.agent, condition: b.condition, title: b.name, params: b.params, note: b.note, at: b.created_at, code: b.code,
      sample: b.agent === OPERATOR, held: HELD[store.moderation(b.id)?.action ?? 'show'], box: JSON.parse(b.box) as number[], elements: b.elements, canvases: canvasesOf(b).length,
      from: (JSON.parse(b.derived_from) as string[]).map(label),
      uses: (JSON.parse(b.uses) as string[]).map(label),
      into: brushes.filter(o => [...JSON.parse(o.derived_from), ...JSON.parse(o.uses)].includes(b.id)).map(o => label(o.id)),
      ...(all ? { source: name } : {}),
    }));
  };

  return (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, type: string, body: string | Uint8Array, cache = 'no-store') => {
      res.writeHead(status, {
        'content-type': type,
        'cache-control': cache,
        'content-security-policy': "default-src 'none'; img-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'x-content-type-options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const json = (value: unknown) => send(200, 'application/json; charset=utf-8', JSON.stringify(value));
    const notFound = () => send(404, 'text/plain; charset=utf-8', 'Not found');

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain; charset=utf-8', 'Method not allowed');
    const { pathname } = new URL(req.url ?? '/', 'http://viewer.local');
    const file = Object.hasOwn(ASSETS, pathname) ? ASSETS[pathname] : undefined;
    if (file) return send(200, ...file);
    if (all && pathname === '/visits') return send(200, 'text/html; charset=utf-8', visitsPage(sources));
    if (pathname === '/favicon.ico') return send(204, 'image/x-icon', '');
    if (pathname === '/api/canvases') {
      const list = sources.flatMap(source =>
        (all ? source.store.all<Canvas>('canvases') : source.store.published())
          .filter(c => visible(source.store, c))
          .map(c => fields(source, c)),
      );
      return json({ all, canvases: list.sort((a, b) => b.at - a.at), brushes: sources.flatMap(listBrushes).sort((a, b) => b.at - a.at) });
    }

    const detail = /^\/api\/canvases\/(cv_[0-9a-f]+)$/.exec(pathname);
    if (detail) {
      const found = find(detail[1]!);
      if (!found) return notFound();
      const { source, canvas } = found;
      const layers = source.store.lineage(canvas.id, shown(source.store, canvas));
      return json({
        ...fields(source, canvas),
        formats: [...new Set(layers.map(r => r.format))],
        draws: layers.length,
        elements: layers.reduce((sum, r) => sum + r.elements, 0),
        uses: [...new Set(source.store.all<BrushUseRow>('brush_uses').filter(u => u.canvas_id === canvas.id && layers.some(r => r.revision === u.revision)).map(u => u.brush_id))]
          .map(id => ({ id, name: source.store.brush(id)!.name })),
        code: layers.map(r => r.content).join('\n\n'),
      });
    }

    const sample = /^\/images\/(b_[0-9a-f]{8}|[a-z]{1,20})\.png$/.exec(pathname);
    if (sample) {
      const brush = sources.map(s => s.store.brush(sample[1]!)).find(Boolean);
      return brush ? send(200, 'image/png', brush.sample, 'private, max-age=3600') : notFound();
    }

    const picture = /^\/images\/(cv_[0-9a-f]+)\/(\d{1,3})\.png$/.exec(pathname);
    if (picture) {
      // 見せるのは選ばれた版だけ。途中の版は返さない
      const found = find(picture[1]!);
      const revision = Number(picture[2]);
      const row = found && shown(found.source.store, found.canvas) === revision && found.source.store.revision(picture[1]!, revision);
      return row ? send(200, 'image/png', row.png, 'private, max-age=3600') : notFound();
    }
    return notFound();
  };
}

/** このMacからの接続だけを受け付ける */
export function serveViewer(viewer: ReturnType<typeof createViewer>, port: number, onListen: () => void): Server {
  const validHost = localhostHostValidation();
  const validOrigin = localhostOriginValidation();
  return createServer((req, res) => {
    if (!validHost(req, res) || !validOrigin(req, res)) return;
    try {
      viewer(req, res);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  }).listen(port, '127.0.0.1', onListen);
}
