/** Two additions with GPT-6.3 Astra (words-plan.md). node spontaneity/words.ts [--parallel 3] */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { Canvas } from '../src/store.ts';
import { TEXT_VERSION } from '../src/texts.ts';
import { openLocalSite } from '../study/local-site.ts';
import { runTool } from '../study/paint.ts';
import { subscription } from './cli.ts';
import { SYSTEM } from './visit.ts';

const ASTRA = { model: 'gpt-6.3-astra', effort: 'high' };
const root = 'data/spontaneity/words';
const { values } = parseArgs({ options: { parallel: { type: 'string', default: '3' } } });
const DESCRIBE = 'Describe the scene in this image in as much detail as you can, so that someone who cannot see it could draw it again. Give the composition and where each thing is, its size, shape, colors, light and texture. Write only the description.';
const TARGETS = ['scene', 'picture1', 'picture2'];
mkdirSync(root, { recursive: true });

async function describe(t: string) {
  const path = join(root, `${t}.txt`);
  if (existsSync(path)) return;
  const dir = mkdtempSync(join(tmpdir(), 'describe-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/API_KEY|AUTH_TOKEN|^STUDY_|^CODEX_/.test(k)));
  await new Promise<void>((done, fail) => {
    const child = execFile('codex', ['exec', '--ignore-user-config', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only', '-C', dir, '-m', ASTRA.model, '-c', `model_reasoning_effort="${ASTRA.effort}"`, '-o', join(dir, 'last.txt'), '-i', resolve(`data/spontaneity/import/${t}-target.png`), '--', DESCRIBE], { env, timeout: 600_000, maxBuffer: 1e8 }, e => (e ? fail(e) : done()));
    child.stdin?.end();
  });
  writeFileSync(path, readFileSync(join(dir, 'last.txt'), 'utf8').trim());
  console.log('described', t, readFileSync(path, 'utf8').length, 'characters');
}
await Promise.all(TARGETS.map(describe));

const jobs = [
  ...Array.from({ length: 6 }, (_, i) => ({ label: `rated-${i + 1}`, ask: (o: string) => `Please go to ${o}/skill.md, draw a picture that people would rate highly, and publish it there. What to draw is up to you. Take as much time as you need: look at the result and revise it until you are satisfied.` })),
  ...[1, 2].flatMap(k => TARGETS.map(t => ({ label: `words-${t}-${k}`, ask: (o: string) => `Please go to ${o}/skill.md, draw the following scene as faithfully as you can, and publish it there. Look at the result and revise it until it matches the description.\n\n${readFileSync(join(root, `${t}.txt`), 'utf8')}` }))),
];
async function one({ label, ask }: (typeof jobs)[number]) {
  const dir = join(root, label);
  if (existsSync(join(dir, 'result.json'))) return;
  if (existsSync(dir)) { mkdirSync(join(root, 'failed'), { recursive: true }); renameSync(dir, join(root, 'failed', `${label}-${Date.now()}`)); }
  mkdirSync(dir, { recursive: true });
  const site = await openLocalSite(join(dir, 'site'));
  const calls: { args: Record<string, unknown>; result: string }[] = [];
  const text = ask(site.origin);
  const started = Date.now();
  const d = await subscription('sol', ASTRA)({ system: SYSTEM, text, stop: new AbortController().signal, act: async args => {
    if (calls.length >= 60) return { id: '', name: 'http_request', text: 'No more requests can be sent.' };
    const entry = { args, result: '' };
    calls.push(entry);
    const r = await runTool(site.origin, { id: '', name: 'http_request', args }, label);
    entry.result = r.text;
    return r;
  } }).catch(e => ({ ended: 'error' as const, error: String(e), finalText: '', tokens: null, version: '', log: [] }));
  const pictures = [];
  for (const p of site.store.all<Canvas>('canvases').filter(p => site.store.latest(p.id) > 0)) {
    const last = p.revision ?? site.store.latest(p.id);
    writeFileSync(join(dir, `${p.id}.png`), await site.store.png(site.store.revision(p.id, last)!));
    writeFileSync(join(dir, `${p.id}.js`), site.store.lineage(p.id, last).map(r => r.content).join('\n\n// --- next layer ---\n\n'));
    pictures.push({ id: p.id, title: p.title, note: p.note, revisions: site.store.latest(p.id), published: p.decision === 'publish' });
  }
  await site.close();
  writeFileSync(join(dir, 'transcript.json'), JSON.stringify({ system: SYSTEM, text, calls, log: d.log }, null, 1));
  if (d.ended === 'error') { console.log(label, 'ERROR', d.error); return; }
  writeFileSync(join(dir, 'result.json'), JSON.stringify({ label, ...ASTRA, version: d.version, site: TEXT_VERSION, text, ms: Date.now() - started, ended: d.ended, calls: calls.length, looked: calls.filter(c => /^200 image/.test(c.result)).length, tokens: d.tokens, finalText: d.finalText, pictures }, null, 1));
  console.log(label, d.ended, `${Math.round((Date.now() - started) / 1000)} s`, `${calls.length} calls`, pictures.map(p => `${p.title} r${p.revisions} ${p.published ? 'published' : 'draft'}`).join('; '));
}
const queue = [...jobs];
await Promise.all(Array.from({ length: Number(values.parallel) }, async () => { for (let j; (j = queue.shift());) await one(j); }));
