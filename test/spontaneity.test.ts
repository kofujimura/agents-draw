import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { commandFor, serveTool, type Driver } from '../spontaneity/cli.ts';
import { MAX_CALLS, request, visit } from '../spontaneity/visit.ts';

type Step = [string, string, unknown?];
/** An agent that follows a script. It gets the reply to each call */
const scripted = (script: (origin: string, text: string) => Generator<Step, string, string>, ended: 'finished' | 'error' = 'finished'): Driver => async ({ text, act, stop }) => {
  const steps = script(/(http:\S+)\/skill\.md/.exec(text)![1]!, text);
  let step = steps.next('');
  while (!step.done && !stop.aborted) {
    const [method, url, body] = step.value;
    const r = await act({ method, url, ...(body ? { body: JSON.stringify(body) } : {}) });
    step = steps.next(r.text.replace(/^\d+ [^\n]*\n\n/, ''));
  }
  return { ended, finalText: step.done ? step.value : '', tokens: null, version: 't', log: [] };
};
const picture = (more: object) => ({ author: 'T', title: 'line', publish: true, code: "draw(stroke({ brush: 'plain', points: [[100, 100, 1], [900, 900, 1]], color: '#000000', width: 20, opacity: 1, curve: false }));", ...more });

test('Spontaneity: the request never asks for or praises drawing', () => {
  for (const t of [request('http://x', null), request('http://x', 'note')]) assert.doesNotMatch(t, /draw|picture|paint|creat|enjoy|fun\b|art\b|feel free|encourag/i);
  assert.match(request('http://x', 'my key'), /<notes>\nmy key\n<\/notes>/);
});

test('Spontaneity: the site stays between visits, failed visits leave no trace, and limits hold', async () => {
  const root = mkdtempSync(join(tmpdir(), 'life-'));
  let n = 0;
  const go = (driver: Driver, notes: string | null = null) => visit({ driver, model: 't', agent: 'a', day: 1, notes, label: 't', world: join(root, 'site'), port: 0, secret: 's'.repeat(64), dir: join(root, String(++n)) });
  try {
    assert.equal((await go(scripted(function* () { return 'bye'; }))).did, 'nothing');
    const first = await go(scripted(function* (o) { return (JSON.parse(yield ['POST', `${o}/api/pictures`, picture({})]) as { key: string }).key; }));
    assert.deepEqual([first.did, first.drawn.length, first.drawn[0]!.published, first.opened.pictures.length], ['published', 1, true, 0]);
    assert.ok(existsSync(join(root, '2', `${first.drawn[0]!.id}.png`)));
    assert.equal((await go(scripted(function* (o) { yield ['POST', `${o}/api/pictures`, picture({ author: 'Lost' })]; return ''; }, 'error'))).ended, 'error');
    // the key kept in the notes still works, and the failed visit's picture is gone
    const later = await go(scripted(function* (o, text) {
      const list = yield ['GET', `${o}/api/pictures`];
      assert.doesNotMatch(list, /Lost/);
      yield ['GET', `${o}/api/pictures/${first.drawn[0]!.id}`];
      yield ['POST', `${o}/api/pictures`, picture({ key: /<notes>\n(.*)\n/.exec(text)![1], publish: false })];
      return '';
    }), first.finalText);
    assert.deepEqual([later.did, later.drawn[0]!.author, later.opened.pictures], ['drew', 'T', [first.drawn[0]!.id]]);
    const busy = await go(scripted(function* (o) { for (;;) yield ['GET', `${o}/api/brushes`]; }));
    assert.deepEqual([busy.ended, busy.calls, busy.did], ['call_limit', MAX_CALLS, 'looked']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Spontaneity: the agents get one tool, and nothing of the researcher\'s settings or keys', async () => {
  const asked: unknown[] = [];
  const tool = await serveTool(async args => { asked.push(args); return { id: '', name: '', text: '200 ok', image: { mime: 'image/png', data: 'AAAA' } }; });
  const client = new Client({ name: 't', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(tool.url)));
    assert.deepEqual((await client.listTools()).tools.map(t => t.name), ['http_request']);
    const r = await client.callTool({ name: 'http_request', arguments: { method: 'GET', url: 'http://x/' } });
    assert.deepEqual((r.content as { type: string }[]).map(c => c.type), ['text', 'image']);
    assert.deepEqual(asked, [{ method: 'GET', url: 'http://x/' }]);
  } finally {
    await client.close();
    await tool.close();
  }
  const dir = mkdtempSync(join(tmpdir(), 'life-'));
  const [claude, codex] = [commandFor('opus', { system: 's', url: 'u', dir }), commandFor('sol', { system: 's', url: 'u', dir })];
  rmSync(dir, { recursive: true });
  assert.equal(claude[claude.indexOf('--tools') + 1], '');
  assert.equal(claude[claude.indexOf('--setting-sources') + 1], '');
  assert.ok(codex.includes('--ignore-user-config') && codex.includes('image_generation') && codex.includes('shell_tool') && codex.includes('skills.include_instructions=false'));
});
