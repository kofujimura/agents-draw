/**
 * The agents, run through the researcher's subscriptions: Claude Code (Opus 5.6) and Codex CLI (GPT-6.2 Sol). No API keys
 * Each gets our short system text in place of the product's own, one tool (http_request), an empty folder, and none of the researcher's settings.
 * What cannot be removed from Codex: its JavaScript tool for calling other tools, a few small built-in tools, and a note about its mode (see EXTRAS)
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localhostHostValidation, localhostOriginValidation, toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { HTTP_TOOL } from '../study/config.ts';
import type { ToolResult } from '../study/providers.ts';

export const AGENTS = {
  opus: { command: 'claude', model: 'claude-opus-5-6', effort: 'medium' },
  sol: { command: 'codex', model: 'gpt-6.2-sol', effort: 'medium' },
} as const;
export type AgentKey = keyof typeof AGENTS;
export const EXTRAS = { opus: 'none', sol: 'exec (JavaScript that calls the other tools), wait, request_user_input(_async), send_message_to_user_async, apply_patch (read-only folder), view_image, clock, MCP resource tools; a developer note on "Collaboration Mode: Default"' };
const RUN_MINUTES = 25;

export type Act = (args: Record<string, unknown>) => Promise<ToolResult>;
export type Driven = { ended: 'finished' | 'stopped' | 'time_limit' | 'error'; error?: string; finalText: string; tokens: Record<string, number> | null; version: string; log: unknown[] };
/** Runs an agent on a request. `act` does what the agent asks for; `stop` ends the run */
export type Driver = (o: { system: string; text: string; act: Act; stop: AbortSignal }) => Promise<Driven>;

/** The one tool, as an MCP server on this computer. Its words are the same as in the painting study */
export async function serveTool(act: Act) {
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'network', version: '1' });
    server.registerTool(HTTP_TOOL.name, {
      description: HTTP_TOOL.description,
      inputSchema: z.object({ method: z.enum(['GET', 'POST']), url: z.string(), body: z.string().optional().describe('Request body for POST') }),
    }, async args => {
      const r = await act(args);
      return { content: [{ type: 'text' as const, text: r.text }, ...(r.image ? [{ type: 'image' as const, data: r.image.data, mimeType: r.image.mime }] : [])] };
    });
    return server;
  }, { responseMode: 'json' });
  const node = toNodeHandler(handler, { maxRequestBodySize: 2_000_000, onerror: e => console.error(e) });
  const [host, origin] = [localhostHostValidation(), localhostOriginValidation()];
  const server = createServer((req, res) => { if (host(req, res) && origin(req, res)) void node(req, res); });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
      await handler.close();
    },
  };
}

/** The CLIs never see an API key, so they can only use the subscriptions */
const env = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/API_KEY|AUTH_TOKEN|^STUDY_|^CLAUDE_CODE|^CLAUDECODE|^CODEX_/.test(k)));

const CODEX_OFF = ['apps', 'plugins', 'remote_plugin', 'image_generation', 'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser', 'multi_agent', 'goals', 'skill_search', 'tool_suggest', 'sleep_tool', 'hooks', 'shell_tool', 'mentions_v2', 'memories'];
/** Another model on the same subscription, for tests that name one */
export type Other = { model: string; effort: string };
export function commandFor(key: AgentKey, o: { system: string; url: string; dir: string }, a: Other = AGENTS[key]): string[] {
  if (key === 'opus') return ['-p', '--input-format', 'text', '--output-format', 'stream-json', '--verbose', '--model', a.model, '--effort', a.effort,
    '--tools', '', '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { network: { type: 'http', url: o.url } } }), '--allowedTools', 'mcp__network__http_request',
    '--setting-sources', '', '--disable-slash-commands', '--system-prompt', o.system, '--no-session-persistence'];
  const set = (k: string, v: string) => ['-c', `${k}=${v}`];
  writeFileSync(join(o.dir, 'system.txt'), o.system);
  return ['exec', '--json', '--ignore-user-config', '--ephemeral', '--skip-git-repo-check', '--color', 'never', '-s', 'read-only', '-C', o.dir, '-m', a.model, '-o', join(o.dir, 'last.txt'),
    ...CODEX_OFF.flatMap(f => ['--disable', f]),
    ...set('model_reasoning_effort', JSON.stringify(a.effort)), ...set('model_instructions_file', JSON.stringify(join(o.dir, 'system.txt'))), ...set('web_search', '"disabled"'),
    ...set('skills.include_instructions', 'false'), ...set('agents.enabled', 'false'), ...set('include_environment_context', 'false'), ...set('include_permissions_instructions', 'false'), ...set('project_doc_max_bytes', '0'),
    ...set('mcp_servers.network.url', JSON.stringify(o.url)), ...set('mcp_servers.network.default_tools_approval_mode', '"approve"'), '-'];
}

const versions: Record<string, string> = {};
const run = (command: string, args: string[], { cwd, input, stop }: { cwd: string; input: string; stop?: AbortSignal }) => new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
  const child = spawn(command, args, { cwd, env: env(), stdio: ['pipe', 'pipe', 'pipe'] });
  let [out, err] = ['', ''];
  const kill = () => child.kill('SIGTERM');
  stop?.addEventListener('abort', kill, { once: true });
  child.stdout.on('data', d => (out += d));
  child.stderr.on('data', d => (err += d));
  child.on('error', reject);
  child.on('close', code => { stop?.removeEventListener('abort', kill); resolve({ code, out, err }); });
  child.stdin.end(input);
});
/** Long unreadable values (pictures, encrypted reasoning) are not kept */
const shorten = (_: string, v: unknown) => (typeof v === 'string' && v.length > 60_000 ? `<${v.length} chars>` : v);

export const subscription = (key: AgentKey, other?: Other): Driver => async ({ system, text, act, stop }) => {
  const a = { ...AGENTS[key], ...other };
  const dir = mkdtempSync(join(tmpdir(), 'agent-'));
  const tool = await serveTool(act);
  const late = AbortSignal.timeout(RUN_MINUTES * 60_000);
  try {
    versions[key] ??= (await run(a.command, ['--version'], { cwd: dir, input: '' })).out.trim();
    const r = await run(a.command, commandFor(key, { system, url: tool.url, dir }, a), { cwd: dir, input: text, stop: AbortSignal.any([stop, late]) });
    const log = r.out.split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as Record<string, any>]; } catch { return []; } });
    const base = { tokens: null as Driven['tokens'], version: versions[key]!, log: JSON.parse(JSON.stringify(log, shorten)) as unknown[] };
    const numbers = (u: Record<string, unknown> = {}) => Object.fromEntries(Object.entries(u).filter((e): e is [string, number] => typeof e[1] === 'number'));
    let finalText = '';
    let problem = r.code === 0 ? '' : `${a.command} exited ${r.code}: ${(r.err || r.out).slice(-1500)}`;
    if (key === 'opus') {
      const init = log.find(e => e['type'] === 'system' && e['subtype'] === 'init');
      const result = log.findLast(e => e['type'] === 'result');
      finalText = String(result?.['result'] ?? '');
      base.tokens = numbers(result?.['usage']);
      if (init && init['model'] !== a.model) problem = `answered by ${init['model']}`;
      if (init && String(init['tools']) !== 'mcp__network__http_request') problem = `tools were ${String(init['tools'])}`;
      if (!result && !problem) problem = 'no result';
      if (result?.['is_error']) problem = finalText.slice(0, 1500);
    } else {
      finalText = existsSync(join(dir, 'last.txt')) ? readFileSync(join(dir, 'last.txt'), 'utf8').trim() : '';
      const end = log.findLast(e => e['type'] === 'turn.completed');
      base.tokens = numbers(end?.['usage']);
      if (!end && !problem) problem = 'the turn did not complete';
    }
    if (stop.aborted) return { ended: 'stopped', finalText, ...base };
    if (late.aborted) return { ended: 'time_limit', finalText, ...base };
    return problem ? { ended: 'error', error: problem, finalText, ...base } : { ended: 'finished', finalText, ...base };
  } finally {
    await tool.close();
    rmSync(dir, { recursive: true, force: true });
  }
};
