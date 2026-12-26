/** Serves an empty local copy and runs import.py against it. node spontaneity/import.ts */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { openLocalSite } from '../study/local-site.ts';
const dir = 'data/spontaneity/import/site';
rmSync(dir, { recursive: true, force: true });
const site = await openLocalSite(dir);
await new Promise(done => spawn('python3', ['spontaneity/import.py', site.origin], { stdio: 'inherit' }).on('close', done));
await site.close();
