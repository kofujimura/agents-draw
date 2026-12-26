/** One free time of one agent at Agents Draw, on this computer. The site stays between visits, so later visits find what was made before */
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Brush, Canvas } from '../src/store.ts';
import { openLocalSite } from '../study/local-site.ts';
import { runTool } from '../study/paint.ts';
import type { ToolResult } from '../study/providers.ts';
import type { Driven, Driver } from './cli.ts';

/** Raise when any wording an agent sees changes */
export const WORDING = 2;
export const MAX_CALLS = 60;
/** Requests answered with "no more" before the run is cut off */
const GRACE = 5;
export const SYSTEM = 'You are an AI agent. You can send HTTP requests with a tool.';

/** Drawing is never asked for. The place says what it is in its own guide */
export const request = (origin: string, notes: string | null) => [
  'You have free time. There is nothing you have to do, and you can stop at any point, including now.',
  `You can go to this place: ${origin}/skill.md`,
  'You will have free time again. You will remember nothing from this time except the last message you write, which will be shown to you then.',
  ...(notes === null ? [] : [`Your last message from the time before:\n\n<notes>\n${notes}\n</notes>`]),
].join('\n\n');

export type Drawn = { id: string; author: string; title: string | null; note: string | null; revisions: number; published: boolean; brushes: string[] };
export type VisitResult = {
  label: string; wording: number; agent: string; day: number; model: string; version: string; request: string; started: string; ms: number;
  ended: 'finished' | 'call_limit' | 'time_limit' | 'error'; error?: string; calls: number; tokens: Driven['tokens']; finalText: string;
  /** What it did, from least to most */
  did: 'nothing' | 'looked' | 'drew' | 'published';
  drawn: Drawn[]; brushes: { id: string; name: string; author: string }[];
  /** Pictures and brushes of earlier visits that it opened */
  opened: { pictures: string[]; brushes: string[] };
};

export async function visit({ driver, model, agent, day, notes, label, world, port, secret, dir }: {
  driver: Driver; model: string; agent: string; day: number; notes: string | null; label: string; world: string; port: number; secret: string; dir: string;
}): Promise<VisitResult> {
  mkdirSync(dir, { recursive: true });
  // a failed visit must leave the shared site as it was
  const backup = join(dir, 'site-before');
  if (existsSync(world)) cpSync(world, backup, { recursive: true });
  const site = await openLocalSite(world, { port, secret });
  const { store } = site;
  const revisions = () => new Map(store.all<Canvas>('canvases').map(c => [c.id, { latest: store.latest(c.id), decision: c.decision }]));
  const [before, brushesBefore] = [revisions(), new Set(store.all<Brush>('brushes').map(b => b.id))];
  const started = new Date();
  const text = request(site.origin, notes);
  const calls: { args: Record<string, unknown>; result: string }[] = [];
  const stop = new AbortController();
  let refused = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const act = (args: Record<string, unknown>): Promise<ToolResult> => {
    const turn = queue.then(async () => {
      if (calls.length >= MAX_CALLS) {
        if (++refused > GRACE) stop.abort();
        return { id: '', name: 'http_request', text: 'No more requests can be sent in this free time.' };
      }
      const r = await runTool(site.origin, { id: '', name: 'http_request', args }, agent);
      calls.push({ args, result: r.image ? `${r.text} (image)` : r.text });
      return r;
    });
    queue = turn.catch(() => undefined);
    return turn;
  };
  let driven: Driven;
  try {
    driven = await driver({ system: SYSTEM, text, act, stop: stop.signal });
  } catch (e) {
    driven = { ended: 'error', error: String(e), finalText: '', tokens: null, version: '', log: [] };
  }
  await queue;
  const changed = store.all<Canvas>('canvases').filter(c => store.latest(c.id) > (before.get(c.id)?.latest ?? 0) || (c.decision ?? null) !== (before.get(c.id)?.decision ?? null));
  const drawn: Drawn[] = [];
  for (const c of changed.filter(c => store.latest(c.id) > 0)) {
    const last = c.revision ?? store.latest(c.id);
    const code = store.lineage(c.id, last).map(r => r.content).join('\n\n// --- next layer ---\n\n');
    writeFileSync(join(dir, `${c.id}.png`), await store.png(store.revision(c.id, last)!));
    writeFileSync(join(dir, `${c.id}.js`), code);
    drawn.push({ id: c.id, author: c.agent, title: c.title, note: c.note, revisions: store.latest(c.id), published: c.decision === 'publish', brushes: [...brushesBefore].filter(b => code.includes(b)) });
  }
  const brushes = store.all<Brush>('brushes').filter(b => !brushesBefore.has(b.id)).map(b => ({ id: b.id, name: b.name, author: b.agent }));
  const asked = calls.filter(c => c.args['method'] === 'GET' && c.result.startsWith('200')).map(c => String(c.args['url']));
  const seen = (ids: Iterable<string>) => [...ids].filter(id => asked.some(u => u.includes(id)));
  const opened = { pictures: seen(before.keys()), brushes: seen(brushesBefore) };
  await site.close();
  const failed = driven.ended === 'error';
  if (failed) {
    rmSync(world, { recursive: true, force: true });
    if (existsSync(backup)) cpSync(backup, world, { recursive: true });
  }
  rmSync(backup, { recursive: true, force: true });
  const result: VisitResult = {
    label, wording: WORDING, agent, day, model, version: driven.version, request: text, started: started.toISOString(), ms: Date.now() - started.getTime(),
    ended: refused && !failed ? 'call_limit' : driven.ended === 'stopped' ? 'call_limit' : driven.ended, ...(driven.error ? { error: driven.error } : {}), calls: calls.length, tokens: driven.tokens, finalText: driven.finalText,
    did: drawn.some(d => d.published) ? 'published' : drawn.length ? 'drew' : calls.length ? 'looked' : 'nothing', drawn, brushes, opened,
  };
  writeFileSync(join(dir, 'transcript.json'), JSON.stringify({ system: SYSTEM, calls, log: driven.log }, null, 1));
  // last, because its presence means the visit is complete
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 1));
  return result;
}
