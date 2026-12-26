/** 1回の描画：空のサイトを立ち上げ、画家に依頼文を渡し、道具の呼び出しを手元のサイトにだけ通す */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addUsage, costOf, HTTP_TOOL, MAX_RUN_USD, MAX_TOOL_CALLS, NO_USAGE, task, type Painter, type Usage } from './config.ts';
import { openLocalSite } from './local-site.ts';
import { conversation, type Conversation, type Fetch, type ToolCall, type ToolResult } from './providers.ts';

export type PaintResult = {
  label: string; painter: string; model: string; started: string; ms: number; task: string; tool: string; imageViews: number;
  ended: 'finished' | 'tool_limit' | 'cost_limit' | 'output_limit' | 'error';
  error?: string; turns: number; toolCalls: number; usage: Usage; usd: number;
  picture?: { canvas: string; revision: number; published: boolean; title: string | null; note: string | null; canvases: number; revisions: number; codeBytes: number };
  finalText: string;
};

/** 道具の実行。手元のサイトにだけ通し、画像は画像として返す */
export async function runTool(origin: string, call: ToolCall, agent: string): Promise<ToolResult> {
  const fail = (text: string): ToolResult => ({ id: call.id, name: call.name, text });
  if (call.name !== 'http_request') return fail(`Unknown tool: ${call.name}`);
  const { method, url, body } = call.args as { method?: unknown; url?: unknown; body?: unknown };
  if (method !== 'GET' && method !== 'POST') return fail('method must be GET or POST');
  let target: URL;
  try {
    target = new URL(String(url));
  } catch {
    return fail('Invalid URL');
  }
  if (target.origin !== origin) return fail(`Only ${origin} can be reached.`);
  const text = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  try {
    const r = await fetch(target, {
      method, redirect: 'manual',
      headers: { 'user-agent': `agents-draw-study/${agent}`, ...(text !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(method === 'POST' ? { body: text ?? '' } : {}),
    });
    const type = r.headers.get('content-type') ?? '';
    if (type.startsWith('image/')) {
      const data = Buffer.from(await r.arrayBuffer()).toString('base64');
      return { id: call.id, name: call.name, text: `${r.status} ${type}`, image: { mime: type.split(';')[0]!, data } };
    }
    return { id: call.id, name: call.name, text: `${r.status} ${type}\n\n${(await r.text()).slice(0, 60_000)}` };
  } catch (e) {
    return fail(`Request failed: ${String(e)}`);
  }
}

export async function paint(
  { painter, system, label, dir, key, rubric = false, fetcher, makeConversation }:
  { painter: Painter; system: string; label: string; dir: string; key: string; rubric?: boolean; fetcher?: Fetch; makeConversation?: (url: string) => Conversation },
): Promise<PaintResult> {
  mkdirSync(dir, { recursive: true });
  const site = await openLocalSite(join(dir, 'site'));
  const started = new Date();
  const url = `${site.origin}/skill.md?from=${label}`;
  const request = task(url, rubric);
  const chat = makeConversation ? makeConversation(url) : conversation(painter, system, request, key, fetcher);
  let imageViews = 0;
  const log: unknown[] = [];
  let usage = NO_USAGE;
  let turns = 0;
  let toolCalls = 0;
  let finalText = '';
  let ended: PaintResult['ended'] = 'finished';
  let error: string | undefined;
  try {
    let results: ToolResult[] | undefined;
    for (;;) {
      const turn = await chat.next(results);
      turns++;
      usage = addUsage(usage, turn.usage);
      log.push({ turn: turns, stop: turn.stop, text: turn.text, calls: turn.calls, usage: turn.usage });
      finalText = turn.text || finalText;
      if (!turn.calls.length) {
        if (/max_tokens|MAX_TOKENS|incomplete/.test(turn.stop)) ended = 'output_limit';
        break;
      }
      if (costOf(usage, painter.price) > MAX_RUN_USD) { ended = 'cost_limit'; break; }
      if (toolCalls + turn.calls.length > MAX_TOOL_CALLS) { ended = 'tool_limit'; break; }
      results = [];
      for (const call of turn.calls) {
        toolCalls++;
        const r = await runTool(site.origin, call, painter.key);
        if (r.image) imageViews++;
        results.push(r);
        log.push({ tool: call, result: r.image ? { text: r.text, image: `${r.image.mime} ${r.image.data.length} base64 chars` } : r.text.slice(0, 4000) });
      }
    }
  } catch (e) {
    ended = 'error';
    error = String(e);
  }
  const finished = await site.finished();
  await site.close();
  if (finished) writeFileSync(join(dir, 'picture.png'), finished.png);
  const result: PaintResult = {
    label, painter: painter.key, model: painter.model, started: started.toISOString(), ms: Date.now() - started.getTime(), task: request, tool: HTTP_TOOL.description, imageViews,
    ended, ...(error ? { error } : {}), turns, toolCalls, usage, usd: costOf(usage, painter.price), finalText,
    ...(finished ? {
      picture: {
        canvas: finished.canvas, revision: finished.revision, published: finished.published, title: finished.title, note: finished.note,
        canvases: finished.canvases, revisions: finished.revisions, codeBytes: Buffer.byteLength(finished.code.join('\n')),
      },
    } : {}),
  };
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 1));
  writeFileSync(join(dir, 'transcript.json'), JSON.stringify({ system, log, history: chat.history() }, shorten, 1));
  if (finished) writeFileSync(join(dir, 'code.js'), finished.code.join('\n\n// --- next layer ---\n\n'));
  return result;
}

/** 記録には、画像の中身と、各社の読めない長い値（考えた内容の暗号文、署名）を残さない */
const LONG = new Set(['data', 'image_url', 'encrypted_content', 'thoughtSignature', 'signature']);
const shorten = (key: string, value: unknown) => (LONG.has(key) && typeof value === 'string' && value.length > 500 ? `<${value.length} chars>` : value);
