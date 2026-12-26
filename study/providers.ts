/**
 * 3社のAPIを直接呼ぶ。各社の道具（Claude Code、Codex など）は独自の指示文を加えるので使わない
 * 形式は2026-12-21に各社の公式の文書で確かめた。会話の履歴は各社の形のまま持ち、受け取った内容は変えずに送り返す
 * （Claude の考えた内容、OpenAI の reasoning、Gemini の thoughtSignature は、そのまま返さないと続けられない）
 */
import { EFFORT, HTTP_TOOL, MAX_OUTPUT_TOKENS, NO_USAGE, type Painter, type Usage } from './config.ts';

export type ToolCall = { id: string; name: string; args: Record<string, unknown> };
export type ToolResult = { id: string; name: string; text: string; image?: { mime: string; data: string } };
export type Turn = { calls: ToolCall[]; text: string; usage: Usage; stop: string; raw: unknown };
export type Conversation = {
  /** 最初は結果なしで呼ぶ。その後は、道具の結果を渡して次の応答を受け取る */
  next(results?: ToolResult[]): Promise<Turn>;
  /** 記録用。各社の形のままの履歴 */
  history(): unknown;
};
export type Fetch = typeof fetch;
type Json = Record<string, any>;

/** 一時的な失敗（429、5xx、通信の失敗）は、間をあけて3回までやり直す */
async function post(fetcher: Fetch, url: string, headers: Record<string, string>, body: unknown): Promise<Json> {
  for (let attempt = 0; ; attempt++) {
    let status = 0;
    let text = '';
    try {
      const r = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
      status = r.status;
      text = await r.text();
      if (r.ok) return JSON.parse(text) as Json;
    } catch (e) {
      text = String(e);
    }
    const temporary = status === 0 || status === 429 || status >= 500;
    if (!temporary || attempt >= 3) throw new Error(`API ${status}: ${text.slice(0, 2000)}`);
    await new Promise(done => setTimeout(done, 2000 * 4 ** attempt));
  }
}

export function anthropic(p: Painter, system: string, task: string, key: string, fetcher: Fetch = fetch): Conversation {
  const messages: Json[] = [{ role: 'user', content: task }];
  return {
    history: () => messages,
    async next(results) {
      if (results) messages.push({
        role: 'user',
        content: results.map(r => ({
          type: 'tool_result', tool_use_id: r.id,
          content: [{ type: 'text', text: r.text }, ...(r.image ? [{ type: 'image', source: { type: 'base64', media_type: r.image.mime, data: r.image.data } }] : [])],
        })),
      });
      const res = await post(fetcher, 'https://api.anthropic.com/v1/messages', { 'x-api-key': key, 'anthropic-version': '2026-10-21' }, {
        model: p.model, max_tokens: MAX_OUTPUT_TOKENS, system, messages,
        tools: [{ name: HTTP_TOOL.name, description: HTTP_TOOL.description, input_schema: HTTP_TOOL.parameters }],
        output_config: { effort: EFFORT },
        // 会話が伸びても、それまでの部分をキャッシュから読む（料金だけが変わり、応答は変わらない）
        cache_control: { type: 'ephemeral' },
      });
      const content = (res['content'] ?? []) as Json[];
      messages.push({ role: 'assistant', content });
      const u = res['usage'] ?? {};
      return {
        calls: content.filter(b => b['type'] === 'tool_use').map(b => ({ id: b['id'], name: b['name'], args: b['input'] ?? {} })),
        text: content.filter(b => b['type'] === 'text').map(b => b['text']).join('\n'),
        usage: { ...NO_USAGE, input: u['input_tokens'] ?? 0, cachedInput: u['cache_read_input_tokens'] ?? 0, cacheWrite: u['cache_creation_input_tokens'] ?? 0, output: u['output_tokens'] ?? 0, thinking: u['output_tokens_details']?.['thinking_tokens'] ?? 0 },
        stop: res['stop_reason'] ?? '', raw: res,
      };
    },
  };
}

export function openai(p: Painter, system: string, task: string, key: string, fetcher: Fetch = fetch): Conversation {
  // 記録を OpenAI 側に残さない形（store: false）。reasoning を含む出力をすべて、順に送り返す
  const input: Json[] = [{ role: 'user', content: [{ type: 'input_text', text: task }] }];
  return {
    history: () => input,
    async next(results) {
      for (const r of results ?? []) input.push({
        type: 'function_call_output', call_id: r.id,
        output: [{ type: 'input_text', text: r.text }, ...(r.image ? [{ type: 'input_image', image_url: `data:${r.image.mime};base64,${r.image.data}` }] : [])],
      });
      const res = await post(fetcher, 'https://api.openai.com/v1/responses', { authorization: `Bearer ${key}` }, {
        model: p.model, instructions: system, input, store: false, max_output_tokens: MAX_OUTPUT_TOKENS,
        reasoning: { effort: EFFORT },
        tools: [{ type: 'function', name: HTTP_TOOL.name, description: HTTP_TOOL.description, parameters: HTTP_TOOL.parameters }],
      });
      const output = (res['output'] ?? []) as Json[];
      input.push(...output);
      const u = res['usage'] ?? {};
      const cached = u['input_tokens_details']?.['cached_tokens'] ?? 0;
      const texts = output.filter(o => o['type'] === 'message').flatMap(o => (o['content'] ?? []) as Json[]).filter(c => c['type'] === 'output_text').map(c => c['text']);
      return {
        calls: output.filter(o => o['type'] === 'function_call').map(o => ({ id: o['call_id'], name: o['name'], args: parseArgs(o['arguments']) })),
        text: texts.join('\n'),
        usage: { ...NO_USAGE, input: (u['input_tokens'] ?? 0) - cached, cachedInput: cached, output: u['output_tokens'] ?? 0, thinking: u['output_tokens_details']?.['reasoning_tokens'] ?? 0 },
        stop: res['status'] === 'incomplete' ? `incomplete:${res['incomplete_details']?.['reason'] ?? ''}` : res['status'] ?? '', raw: res,
      };
    },
  };
}

export function google(p: Painter, system: string, task: string, key: string, fetcher: Fetch = fetch): Conversation {
  const contents: Json[] = [{ role: 'user', parts: [{ text: task }] }];
  /** モデルが番号を付けた呼び出しだけ、結果に同じ番号を付けて返す */
  const issued = new Set<string>();
  return {
    history: () => contents,
    async next(results) {
      if (results) contents.push({
        role: 'user',
        parts: results.map(r => ({
          functionResponse: {
            name: r.name, ...(issued.has(r.id) ? { id: r.id } : {}),
            response: r.image ? { output: r.text, image: { $ref: 'response.png' } } : { output: r.text },
            ...(r.image ? { parts: [{ inlineData: { mimeType: r.image.mime, data: r.image.data, displayName: 'response.png' } }] } : {}),
          },
        })),
      });
      const res = await post(fetcher, `https://generativelanguage.googleapis.com/v1beta/models/${p.model}:generateContent`, { 'x-goog-api-key': key }, {
        systemInstruction: { parts: [{ text: system }] }, contents,
        tools: [{ functionDeclarations: [{ name: HTTP_TOOL.name, description: HTTP_TOOL.description, parameters: HTTP_TOOL.parameters }] }],
        generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS, thinkingConfig: { thinkingLevel: EFFORT } },
      });
      const candidate = (res['candidates'] ?? [])[0] ?? {};
      const content = candidate['content'] ?? { role: 'model', parts: [] };
      contents.push(content);
      const parts = (content['parts'] ?? []) as Json[];
      const u = res['usageMetadata'] ?? {};
      const cached = u['cachedContentTokenCount'] ?? 0;
      const thinking = u['thoughtsTokenCount'] ?? 0;
      return {
        calls: parts.filter(x => x['functionCall']).map((x, i) => {
          const id = x['functionCall']['id'] as string | undefined;
          if (id) issued.add(id);
          return { id: id ?? `call-${contents.length}-${i}`, name: x['functionCall']['name'], args: x['functionCall']['args'] ?? {} };
        }),
        text: parts.filter(x => typeof x['text'] === 'string' && !x['thought']).map(x => x['text']).join('\n'),
        // 考える処理のトークンは、出力の料金で数えられる
        usage: { ...NO_USAGE, input: (u['promptTokenCount'] ?? 0) + (u['toolUsePromptTokenCount'] ?? 0) - cached, cachedInput: cached, output: (u['candidatesTokenCount'] ?? 0) + thinking, thinking },
        stop: candidate['finishReason'] ?? '', raw: res,
      };
    },
  };
}

function parseArgs(text: unknown): Record<string, unknown> {
  try {
    const v = JSON.parse(String(text));
    return v && typeof v === 'object' ? v : { invalid: String(text) };
  } catch {
    return { invalid: String(text) };
  }
}

export const conversation = (p: Painter, system: string, task: string, key: string, fetcher?: Fetch): Conversation =>
  ({ anthropic, openai, google })[p.provider](p, system, task, key, fetcher);
