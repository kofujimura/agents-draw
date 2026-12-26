import { readFileSync } from 'node:fs';
import * as z from 'zod/v4';

const unique = <T>(a: T[]) => new Set(a).size === a.length;
/** 画材で描く形式。SVGにはできず、画素として記録する */
export const isMedia = (format: string) => format === 'media' || format === 'script' || format === 'code';
const Condition = z.strictObject({
  lang: z.enum(['ja', 'en']),
  formats: z
    .array(z.enum(['strokes', 'svg', 'media', 'script', 'code']))
    .min(1)
    .refine(unique)
    .refine(f => f.length === 1 || !f.some(isMedia), { error: 'media・script・code は他の描き方と組み合わせられません' }),
  decisions: z.array(z.enum(['publish', 'keep', 'discard'])).length(3).refine(unique),
  images: z.boolean(),
  gallery: z.boolean(),
  /** 筆の共有 */
  brushes: z.boolean().default(false),
  /** 画材を選ばず、無地の筆だけを使う。画材はサンプルの筆として用意する */
  plain: z.boolean().default(false),
  /** 線や面を描くたびに、筆の名前（brush）を必ず選ぶ */
  named: z.boolean().default(false),
}).refine(c => !c.brushes || c.formats.includes('code'), { error: '筆の共有は、code の条件だけで使えます' }).refine(c => !c.plain || c.brushes, { error: '無地の筆は、筆の共有がある条件だけで使えます' }).refine(c => !c.named || c.plain, { error: '筆の名前を選ぶ書き方は、無地の筆の条件だけで使えます' });
export type Condition = z.infer<typeof Condition>;
export type Format = Condition['formats'][number];
export type Decision = Condition['decisions'][number];

export function loadConditions(path: string | URL): Map<string, Condition> {
  const parsed = z.record(z.string().regex(/^[\w-]{1,32}$/), Condition).parse(JSON.parse(readFileSync(path, 'utf8')));
  return new Map(Object.entries(parsed));
}
