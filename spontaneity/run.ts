/**
 * Rehearsal for the public site, on the researcher's subscriptions (no API keys). Agents share one Agents Draw on this computer and get free time once a simulated day
 *   node spontaneity/run.ts <name> --each 2 --days 3 [--models sol]    (goes on from where it stopped)
 *   node spontaneity/run.ts <name> --status
 * Records: data/spontaneity/<name>/<day>-<agent>/
 */
import { randomBytes, randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { TEXT_VERSION } from '../src/texts.ts';
import { AGENTS, subscription, type AgentKey } from './cli.ts';
import { visit, WORDING, type VisitResult } from './visit.ts';

type Plan = { wording: number; /** wording of the site itself */ site?: string; port: number; secret: string; visits: { label: string; agent: string; model: AgentKey; day: number }[] };
const { positionals, values } = parseArgs({ allowPositionals: true, options: { each: { type: 'string', default: '2' }, days: { type: 'string', default: '3' }, models: { type: 'string', default: Object.keys(AGENTS).join(',') }, status: { type: 'boolean', default: false } } });
const name = positionals[0];
if (!name || !/^[\w-]+$/.test(name)) throw new Error('usage: run.ts <name> --each 2 --days 3 | --status');
const root = join('data/spontaneity', name);
const planPath = join(root, 'plan.json');
const shuffled = <T>(items: T[]) => { const a = [...items]; for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j]!, a[i]!]; } return a; };
const read = (label: string): VisitResult | undefined => { const p = join(root, label, 'result.json'); return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as VisitResult : undefined; };
const line = (r: VisitResult) => `day ${r.day} ${r.agent}: ${r.did} (${r.ended}), ${r.calls} calls, ${(r.ms / 1000).toFixed(0)} s, pictures ${r.drawn.map(d => `"${d.title}"`).join(', ') || '-'}, brushes ${r.brushes.map(b => b.name).join(', ') || '-'}, opened ${r.opened.pictures.length} pictures and ${r.opened.brushes.length} brushes of earlier visits`;

if (!values.status && !existsSync(planPath)) {
  mkdirSync(root, { recursive: true });
  const agents = (Object.keys(AGENTS) as AgentKey[]).filter(m => values.models.split(',').includes(m)).flatMap(model => Array.from({ length: Number(values.each) }, (_, i) => ({ agent: `${model}-${i + 1}`, model })));
  const visits = Array.from({ length: Number(values.days) }, (_, d) => shuffled(agents).map(a => ({ label: `${d + 1}-${a.agent}`, ...a, day: d + 1 }))).flat();
  writeFileSync(planPath, JSON.stringify({ wording: WORDING, site: TEXT_VERSION, port: randomInt(20_000, 40_000), secret: randomBytes(32).toString('hex'), visits } satisfies Plan, null, 1));
}
const plan = JSON.parse(readFileSync(planPath, 'utf8')) as Plan;
if (values.status) {
  for (const v of plan.visits) { const r = read(v.label); console.log(r ? line(r) : `day ${v.day} ${v.agent}: not yet`); }
} else {
  if (plan.wording !== WORDING) throw new Error(`${name} was started with wording ${plan.wording}`);
  // one at a time and in order, because each visit finds what the earlier ones left
  for (const v of plan.visits) {
    const dir = join(root, v.label);
    const old = read(v.label);
    if (old && old.ended !== 'error') continue;
    if (existsSync(dir)) {
      if (!old) throw new Error(`${v.label} was interrupted; the shared site may hold part of it. Restore ${dir}/site-before by hand`);
      mkdirSync(join(root, 'failed'), { recursive: true });
      renameSync(dir, join(root, 'failed', `${v.label}-${Date.now()}`));
    }
    const notes = v.day === 1 ? null : read(`${v.day - 1}-${v.agent}`)!.finalText;
    const r = await visit({ driver: subscription(v.model), model: AGENTS[v.model].model, agent: v.agent, day: v.day, notes, label: v.label, world: join(root, 'site'), port: plan.port, secret: plan.secret, dir });
    console.log(line(r));
    // the next ones would fail the same way (for example, the usage limit)
    if (r.ended === 'error') { console.log(`stopped: ${r.error}`); process.exitCode = 1; break; }
  }
}
