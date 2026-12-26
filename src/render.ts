import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SIZE, RENDER_TIMEOUT_MS, type Size } from './limits.ts';
import type { MediaStroke } from './media.ts';

export type Rendered = {
  png: Buffer;
  preview: Buffer;
  bbox: [number, number, number, number] | null;
  ratio: number;
};
/** SVGの文書か、画材の線のリスト。size は紙の大きさ */
export type Job = ({ svg: string } | { media: MediaStroke[]; base?: PaintBase | undefined }) & { size?: Size | undefined };
/** 描き足す元の版の画像と、そこまでに引いた線の数 */
export type PaintBase = { png: Uint8Array; count: number };
export class RenderTimeout extends Error {}

export const toDocument = (layers: string[], [width, height]: Size = DEFAULT_SIZE) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
  `viewBox="0 0 ${width} ${height}" font-family="Noto Sans JP">${layers.join('')}</svg>`;

/** 描き終わった画像を、格子などの下に敷く */
export const imageLayer = (png: Uint8Array, [width, height]: Size = DEFAULT_SIZE) =>
  `<image width="${width}" height="${height}" href="data:image/png;base64,${Buffer.from(png).toString('base64')}"/>`;

/** 100ごとの番号付き格子。返す画像にだけ重ねる */
export function gridLayer([width, height]: Size = DEFAULT_SIZE): string {
  const parts: string[] = [];
  const line = (d: string) => parts.push(`<path d="${d}" stroke="#808080" stroke-width="1.5" opacity="0.6"/>`);
  const label = (x: number, y: number, v: number) => parts.push(`<text x="${x}" y="${y}" font-size="24" fill="#404040" stroke="#ffffff" stroke-width="4" paint-order="stroke">${v}</text>`);
  for (let v = 100; v < Math.max(width, height); v += 100) {
    if (v < width) line(`M${v} 0V${height}`);
    if (v < height) line(`M0 ${v}H${width}`);
    if (v < width) label(v + 4, 24, v);
    if (v < height) label(4, v - 6, v);
  }
  return `<g>${parts.join('')}</g>`;
}

/** 描画を別プロセスで行う。時間切れのときはプロセスごと止める */
export class Renderer {
  #child: ChildProcess | undefined;
  #tail: Promise<unknown> = Promise.resolve();
  /** 描き終わっていない依頼の数 */
  waiting = 0;
  #timeout: number;
  #script: string;
  #inline: boolean;

  /** script は描画を受け持つプログラムの場所。inline なら別プロセスを使わずに描く（子プロセスを起動できない環境のため。時間切れで止められない） */
  constructor(timeout = RENDER_TIMEOUT_MS, { script = fileURLToPath(new URL('./render-child.ts', import.meta.url)), inline = false }: { script?: string; inline?: boolean } = {}) {
    this.#timeout = timeout;
    this.#script = script;
    this.#inline = inline;
  }

  render(svg: string, size?: Size): Promise<Rendered> {
    return this.#enqueue({ svg, size });
  }

  paint(media: MediaStroke[], base?: PaintBase, size?: Size): Promise<Rendered> {
    return this.#enqueue({ media, base, size });
  }

  #enqueue(job: Job): Promise<Rendered> {
    const result = this.#tail.then(() => this.#run(job));
    this.waiting++;
    this.#tail = result.catch(() => {}).finally(() => { this.waiting--; });
    return result;
  }

  async #run(job: Job): Promise<Rendered> {
    if (this.#inline) {
      const { runJob } = await import('./render-job.ts');
      const r = await runJob(job);
      return { ...r, bbox: r.bbox as Rendered['bbox'], png: Buffer.from(r.png), preview: Buffer.from(r.preview) };
    }
    const child = (this.#child ??= fork(this.#script, [], {
      serialization: 'advanced',
      execArgv: ['--disable-warning=ExperimentalWarning', '--max-old-space-size=512'],
    }));
    return new Promise((resolve, reject) => {
      const done = (action: () => void, kill = false) => {
        clearTimeout(timer);
        child.off('message', onMessage).off('exit', onExit);
        if (kill) {
          child.kill('SIGKILL');
          this.#child = undefined;
        }
        action();
      };
      const onMessage = (r: { error: string } | Rendered) =>
        done(() => ('error' in r ? reject(new Error(r.error)) : resolve({ ...r, png: Buffer.from(r.png), preview: Buffer.from(r.preview) })));
      const onExit = () => done(() => reject(new Error('renderer exited')), true);
      const timer = setTimeout(() => done(() => reject(new RenderTimeout()), true), this.#timeout);
      child.on('message', onMessage).on('exit', onExit);
      child.send(job);
    });
  }

  close() {
    this.#child?.kill();
    this.#child = undefined;
  }
}
