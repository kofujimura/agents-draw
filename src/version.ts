/** 動いているプログラムの版。中身から決めるので、少しでも変えれば別の版になる */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { TEXT_VERSION } from './texts.ts';

export type Version = { version: string; text_version: string; first_seen: number; /** ファイル名と全文のJSON */ files: string };

/** エージェントに見せる文面、上限、描き方は、すべてこれらのファイルの中にある */
export function programVersion(): Omit<Version, 'first_seen'> {
  const root = new URL('../', import.meta.url);
  const paths = [
    ...readdirSync(new URL('src/', root)).filter(f => f.endsWith('.ts')).map(f => `src/${f}`),
    ...readdirSync(new URL('brushes/', root)).filter(f => f.endsWith('.js')).map(f => `brushes/${f}`),
    'public/site.css', 'package.json', 'package-lock.json',
  ].sort();
  const files = JSON.stringify(Object.fromEntries(paths.map(p => [p, readFileSync(new URL(p, root), 'utf8')])));
  return { version: createHash('sha256').update(files).digest('hex').slice(0, 12), text_version: TEXT_VERSION, files };
}

/** 前の版から変わったファイル */
export function changedFiles(before: Version | undefined, after: Version): string[] {
  const [a, b] = [JSON.parse(before?.files ?? '{}') as Record<string, string>, JSON.parse(after.files) as Record<string, string>];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(p => a[p] !== b[p]).sort();
}
