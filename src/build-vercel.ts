/**
 * Vercelに載せる形（Build Output API v3）を .vercel/output に作る。
 * 載せるときは、この後に npx vercel deploy --prebuilt を実行する。
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build, type BuildOptions } from 'esbuild';
import { join } from 'node:path';
import { programVersion } from './version.ts';

const root = new URL('../', import.meta.url);
const path = (p: string) => fileURLToPath(new URL(p, root));

/** Vercelの関数が動く環境（Linux、x86_64、glibc）向けの resvg の部品 */
const VERCEL_NATIVE = 'linux-x64-gnu';

/**
 * resvg のその環境向けの部品を dest に置く。手元にない環境の部品は npm から取り寄せ、.vercel/native に取っておく
 * （npm が配布元の検証値で確かめる）
 */
function placeNative(native: string, dest: string) {
  const name = `@resvg/resvg-js-${native}`;
  const local = path(`node_modules/${name}`);
  mkdirSync(dest, { recursive: true });
  if (existsSync(local)) return cpSync(local, dest, { recursive: true });
  const version = (JSON.parse(readFileSync(path('node_modules/@resvg/resvg-js/package.json'), 'utf8')) as { version: string }).version;
  const cache = path('.vercel/native/');
  const tarball = `${cache}resvg-resvg-js-${native}-${version}.tgz`;
  if (!existsSync(tarball)) {
    mkdirSync(cache, { recursive: true });
    execFileSync('npm', ['pack', `${name}@${version}`, '--pack-destination', cache, '--silent'], { stdio: ['ignore', 'ignore', 'inherit'] });
  }
  execFileSync('tar', ['-xzf', tarball, '-C', dest, '--strip-components=1']);
}

/**
 * out の下に、関数1つ（すべての通信を受ける）と設定を書く。
 * native は resvg の部品の種類。手元で動かして確かめるときは、この機械の種類を渡す
 */
export async function buildVercel(out = path('.vercel/output/'), { native = VERCEL_NATIVE } = {}) {
  const func = join(out, 'functions/index.func');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(`${func}/src`, { recursive: true });
  const version = programVersion();
  const common: BuildOptions = {
    bundle: true, platform: 'node', format: 'esm', target: 'node22', legalComments: 'none', logLevel: 'warning',
    // resvg はその環境向けの部品（.node）を読むので、まとめずに node_modules に置く
    external: ['@resvg/resvg-js'],
    // まとめた中の CommonJS の部品が require を使えるようにする
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  };
  await build({ ...common, entryPoints: [path('src/vercel.ts')], outfile: `${func}/src/index.mjs`, define: { PROGRAM_VERSION: JSON.stringify(version) } });
  await build({ ...common, entryPoints: [path('src/render-child.ts')], outfile: `${func}/src/render-child.mjs` });
  // サイトが実行中に読むファイル（src から見て ../public、../brushes にある）
  mkdirSync(`${func}/public`);
  for (const f of ['site.css', 'mcp-registry-auth.txt', 'favicon.ico', 'favicon.svg', 'favicon.png', 'apple-touch-icon.png']) cpSync(path(`public/${f}`), `${func}/public/${f}`);
  mkdirSync(`${func}/brushes`);
  for (const f of readdirSync(path('brushes')).filter(f => f.endsWith('.js'))) cpSync(path(`brushes/${f}`), `${func}/brushes/${f}`);
  // canvas_view の方眼（SVG、数字の文字を含む）を描く部品とフォント
  const modules = join(func, 'node_modules');
  cpSync(path('node_modules/@resvg/resvg-js'), join(modules, '@resvg/resvg-js'), { recursive: true });
  placeNative(native, join(modules, `@resvg/resvg-js-${native}`));
  for (const f of ['400Regular/NotoSansJP_400Regular.ttf', '700Bold/NotoSansJP_700Bold.ttf']) {
    mkdirSync(join(modules, '@expo-google-fonts/noto-sans-jp', f, '..'), { recursive: true });
    cpSync(path(`node_modules/@expo-google-fonts/noto-sans-jp/${f}`), join(modules, '@expo-google-fonts/noto-sans-jp', f));
  }
  writeFileSync(`${func}/package.json`, JSON.stringify({ type: 'module' }));
  writeFileSync(`${func}/.vc-config.json`, JSON.stringify({
    runtime: 'nodejs22.x', handler: 'src/index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, supportsResponseStreaming: true, maxDuration: 60, memory: 1024,
  }, null, 2));
  writeFileSync(join(out, 'config.json'), JSON.stringify({ version: 3, routes: [{ handle: 'filesystem' }, { src: '/(.*)', dest: '/index' }] }, null, 2));
  return { out, version: version.version };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { out, version } = await buildVercel();
  console.log(`Vercelに載せる形を作りました: ${out}\n  プログラムの版 ${version}\n  試し: npx vercel deploy --prebuilt --environment preview\n  本番: npx vercel deploy --prebuilt --prod`);
}
