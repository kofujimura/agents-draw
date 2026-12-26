import { createServer } from 'node:http';
import { join } from 'node:path';
import { localhostHostValidation, localhostOriginValidation, toNodeHandler } from '@modelcontextprotocol/node';
import { loadConditions } from './conditions.ts';
import { MAX_REQUEST_BYTES } from './limits.ts';
import { createHandler } from './mcp.ts';
import { Renderer } from './render.ts';
import { Store } from './store.ts';
import { createViewer, serveViewer } from './viewer.ts';

const HOST = '127.0.0.1';
const mcpPort = Number(process.env['MCP_PORT'] ?? 8787);
const viewerPort = Number(process.env['VIEWER_PORT'] ?? 8788);
const dataDir = process.env['DATA_DIR'] ?? 'data';

const conditions = loadConditions(new URL('../conditions.json', import.meta.url));
const store = new Store(join(dataDir, 'canvas.db'));
const renderer = new Renderer();
const handler = createHandler({ store, renderer, conditions });

const mcp = toNodeHandler(handler, { maxRequestBodySize: MAX_REQUEST_BYTES, onerror: e => console.error(e) });
const validHost = localhostHostValidation();
const validOrigin = localhostOriginValidation();

const servers = [
  createServer((req, res) => {
    if (validHost(req, res) && validOrigin(req, res)) void mcp(req, res);
  }).listen(mcpPort, HOST, () => {
    console.log(`MCP     http://${HOST}:${mcpPort}/mcp/<条件>/<エージェント名>   条件: ${[...conditions.keys()].join(', ')}`);
  }),
  serveViewer(createViewer([{ name: dataDir, store }]), viewerPort, () => console.log(`閲覧画面 http://${HOST}:${viewerPort}/`)),
];

const stop = async () => {
  for (const server of servers) server.close();
  await handler.close();
  renderer.close();
  store.close();
  process.exit(0);
};
process.once('SIGINT', stop).once('SIGTERM', stop);
