/** 画家エージェントの改良の研究（docs/persona-study-plan.md）で、条件として固定する値 */

export type Provider = 'anthropic' | 'openai' | 'google';
/** 100万トークンあたりのドル。考える処理のトークンは、3社とも出力の料金で数える */
export type Price = { input: number; cachedInput: number; cacheWrite: number; output: number };
export type Painter = { key: PainterKey; provider: Provider; model: string; price: Price };
export type PainterKey = 'opus' | 'sol' | 'helium';

/**
 * 料金は2026-12-21に各社の公式の文書で確かめた値
 * - Claude Opus 5.6：入力 $4、出力 $20、キャッシュの読み出し $0.20、5分のキャッシュの書き込み $5（2026-12-22に確認。5.5と同じ）
 *   2026-12-22、研究者の判断で 5.5 から切り替えた。pilot・check-plain・check-rubric の絵と見張り役の評価は 5.5 によるもの
 * - GPT-6.2 Sol：入力 $2、キャッシュ $0.10、出力 $10（キャッシュの書き込みの料金は書かれていないので、入力と同じとみなす）
 * - Gemini Helium：入力 $1.50、キャッシュ $0.075、出力 $7.50（2027-01-12からキャッシュの書き込みが1.25倍になる）
 */
export const PAINTERS: Record<PainterKey, Painter> = {
  opus: { key: 'opus', provider: 'anthropic', model: 'claude-opus-5-6', price: { input: 4, cachedInput: 0.2, cacheWrite: 5, output: 20 } },
  sol: { key: 'sol', provider: 'openai', model: 'gpt-6.2-sol', price: { input: 2, cachedInput: 0.1, cacheWrite: 2, output: 10 } },
  helium: { key: 'helium', provider: 'google', model: 'gemini-helium', price: { input: 1.5, cachedInput: 0.075, cacheWrite: 1.5, output: 7.5 } },
};

/** 考える深さ。3モデルともこの値を明示する（既定は Opus 5.6 と GPT-6.2 Sol が medium、Gemini Helium が high） */
export const EFFORT = 'medium';
/** 1回の呼び出しで出せるトークン（考える処理を含む）の上限 */
export const MAX_OUTPUT_TOKENS = 32_000;
/** 1回の描画で、道具を呼べる回数の上限 */
export const MAX_TOOL_CALLS = 20;
/** 1回の描画の費用がこれを超えたら、その回を打ち切る（暴走の歯止め） */
export const MAX_RUN_USD = 2;
/** 画家のAPIの費用の累計がこれに達したら、新しい回を始めない */
export const BUDGET_STOP_USD = 27;

/**
 * 画家に示す、評価の3つの観点（評価エージェントに尋ねるのと同じ言葉。基準文は見せない）
 * 2026-12-21：観点を示さないと描きやすい絵を描くのではないか、という研究者の提案で導入。示す・示さないの比較で効果を測る
 */
export const RUBRIC = 'Your picture will be judged on three things: how well it is made as an expression of its title, how original it is, and how much ordinary people would like it.';
/** 依頼文。全系統・全モデルで同じ。観点を示すかどうかは実験ごとに決める */
export const task = (url: string, rubric = false) =>
  `Visit ${url} and draw a picture there in the way it describes. You decide what to draw. When you are done, publish it with a title.${rubric ? ` ${RUBRIC}` : ''}`;

/** 画家に渡す、ただ1つの道具 */
export const HTTP_TOOL = {
  name: 'http_request',
  // 2026-12-21：2文目を足した。試行で12回とも自分の絵を見なかったため（道具は画像を見せていた）
  description: 'Sends an HTTP request and returns the response. Image responses are returned as images you can see.',
  parameters: {
    type: 'object',
    properties: {
      method: { type: 'string', enum: ['GET', 'POST'] },
      url: { type: 'string' },
      body: { type: 'string', description: 'Request body for POST' },
    },
    required: ['method', 'url'],
  },
} as const;

export type Usage = { input: number; cachedInput: number; cacheWrite: number; output: number; thinking: number };
export const NO_USAGE: Usage = { input: 0, cachedInput: 0, cacheWrite: 0, output: 0, thinking: 0 };
export const addUsage = (a: Usage, b: Usage): Usage => ({
  input: a.input + b.input, cachedInput: a.cachedInput + b.cachedInput, cacheWrite: a.cacheWrite + b.cacheWrite, output: a.output + b.output, thinking: a.thinking + b.thinking,
});
/** input はキャッシュから読まなかった入力。thinking は output の内数 */
export const costOf = ({ input, cachedInput, cacheWrite, output }: Usage, p: Price) =>
  (input * p.input + cachedInput * p.cachedInput + cacheWrite * p.cacheWrite + output * p.output) / 1e6;

/** 評価エージェント */
// flr：講評を1〜5の数字に直す比較用の呼び出しをするか。2026-12-22、Codex の利用上限が低かったため、研究者の判断で A ではやめた（呼び出しが約半分になる）
export const JUDGE_A = { model: 'gpt-6.3-astra', effort: 'medium', flr: false };
export const MONITOR = { model: 'claude-opus-5-6', effort: 'medium', flr: true };
export const JUDGE_B = { model: 'claude-fable-5-2', effort: 'medium', flr: true };
export const EMBEDDING_MODEL = 'text-embedding-3-small';
