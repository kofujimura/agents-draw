/** 運営が用意したサンプルの筆。無地の筆の条件で、はじめから使える */
import { checkBrush } from './brush.ts';
import type { MediaStroke } from './media.ts';
import type { Rendered } from './render.ts';
import { PLAIN } from './script.ts';
import { Store } from './store.ts';
import { NAMED_SAMPLES, sampleCode, unnamed } from './supplied.ts';
import { messages, TEXT_VERSION } from './texts.ts';

/** 作者と条件の欄に入れる名前。エージェント名や条件名には使えない文字を含む */
export const OPERATOR = '(運営)';
const SHELF = '(サンプル)';

/** 記録にまだなければ、番号を名前と同じにして登録する。公開された筆と同じく、一度登録したら書き換えない */
export async function stockSamples(store: Store, paint: (strokes: MediaStroke[], base?: { png: Uint8Array; count: number }) => Promise<Rendered>) {
  for (const name of NAMED_SAMPLES) {
    const code = sampleCode(name);
    const known = store.brush(name);
    if (known) {
      if (known.code !== code) console.warn(`サンプルの筆 ${name} は、記録にある以前のコードを使います。新しいコードを使うには、記録の保存先（DATA_DIR）を変えてください。`);
      continue;
    }
    const check = (code: string, named: boolean) => checkBrush({ name, code }, () => undefined, paint, messages('ja'), { plain: true, named });
    const shown = await check(code, true);
    // c12では、引数を省略して呼んだときに描かれる範囲を見せる
    const { box, params, elements } = name === PLAIN ? shown : await check(unnamed(code), false);
    store.addBrush({
      condition: SHELF, agent: OPERATOR, text_version: TEXT_VERSION, name, params, note: code.split('\n')[0]!.replace(/^\/\/\s*/, ''), code,
      derived_from: '[]', uses: JSON.stringify(shown.uses), box: JSON.stringify(box), elements, sample: shown.sample, hash: Store.hash(`brush ${name}`, code),
    }, name);
  }
}
