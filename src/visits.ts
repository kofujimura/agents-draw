/** 公開サイトへの来訪を、来訪者ごとにまとめる（研究者用） */
import { agentOf, SITE } from './mcp.ts';
import { changedFiles, type Version } from './version.ts';
import type { Author, Brush, Call, Canvas, Store, Visit } from './store.ts';

/** 次の来訪とみなす、通信のない時間 */
const NEW_SESSION_MS = 30 * 60 * 1000;

/** 名乗ったプログラム名による分類。本人の申告なので、偽ることもできる */
const CLIENTS: [string, RegExp][] = [
  ['エージェントの道具', /claude-code|codex|gemini-cli|cursor|openclaw|opencode|langchain|autogpt|crewai|\bmcp\b/i],
  ['AIが利用者のために取得', /ChatGPT-User|Claude-User|Perplexity-User|MistralAI-User|Gemini-Deep-Research|DuckAssistBot/i],
  ['AI企業の収集・検索', /GPTBot|OAI-SearchBot|ClaudeBot|Claude-SearchBot|anthropic-ai|PerplexityBot|CCBot|Bytespider|Google-Extended|Meta-ExternalAgent|Amazonbot|Applebot-Extended|cohere-ai/i],
  ['検索などの収集', /bot\b|crawler|spider|slurp|preview|facebookexternalhit/i],
  ['プログラム', /curl|wget|python|node|undici|axios|got\b|Go-http-client|okhttp|java|ruby|aiohttp|httpx|libwww/i],
];

export type Visitor = {
  visitors: string[]; agents: string[]; staff: boolean; client: string; user_agents: string[]; sources: string[]; referrers: string[];
  first: number; last: number; requests: number; sessions: number; languages: string[];
  /** 来た → 見た → 案内を読んだ → 描いた → 公開した → 戻って来た */
  saw: number; read_guide: boolean; tried: number; drew: number; published: number; brushes_published: number; returned: boolean;
  doors: string[]; errors: number; about: Record<string, string>[];
};

export function visitorRecords(store: Store): Visitor[] {
  const visits = store.all<Visit>('visits');
  const authors = store.all<Author>('authors');
  const canvases = store.all<Canvas>('canvases').filter(c => c.condition === SITE);
  const brushes = store.all<Brush>('brushes').filter(b => b.condition === SITE);
  const drawn = new Set(store.all<{ canvas_id: string }>('revisions').map(r => r.canvas_id));
  const calls = store.all<Call>('calls').filter(c => c.condition === SITE && c.tool !== null);

  // 同じ印の来訪と、同じ作者の名前（鍵で確かめた）を、同じ来訪者としてつなぐ
  const parent = new Map<string, string>();
  const root = (x: string): string => {
    const p = parent.get(x) ?? x;
    return p === x ? x : root(p);
  };
  const join = (a: string, b: string) => void parent.set(root(a), root(b));
  for (const v of visits) if (v.agent && v.status < 400) join(`v ${v.visitor}`, `a ${v.agent}`);
  for (const a of authors) if (a.visitor) join(`v ${a.visitor}`, `a ${a.name}`);

  const groups = new Map<string, Visit[]>();
  for (const v of visits) {
    const key = root(`v ${v.visitor}`);
    groups.set(key, [...(groups.get(key) ?? []), v]);
  }
  const unique = (list: (string | null | undefined)[]) => [...new Set(list.filter((x): x is string => Boolean(x)))];
  return [...groups.entries()].map(([key, list]) => {
    const agents = authors.filter(a => root(`a ${a.name}`) === key).map(a => a.name);
    const mine = canvases.filter(c => agents.includes(c.agent));
    const route = (v: Visit) => v.path.replace(/^\/ja(?=\/|\?|$)/, '').split('?')[0] || '/';
    const css = list.some(v => route(v) === '/site.css');
    const uas = unique(list.map(v => v.user_agent));
    const known = CLIENTS.find(([, test]) => uas.some(u => test.test(u)))?.[0];
    const sessions = list.reduce((n, v, i) => n + (i === 0 || v.ts - list[i - 1]!.ts > NEW_SESSION_MS ? 1 : 0), 0);
    const used = calls.filter(c => agents.includes(c.agent));
    return {
      visitors: unique(list.map(v => v.visitor)), agents, staff: list.some(v => v.staff === 1),
      client: known ?? (css && uas.some(u => u.startsWith('Mozilla/')) ? 'ブラウザー' : '不明'), user_agents: uas,
      sources: unique(list.map(v => v.source)), referrers: unique(list.map(v => v.referrer)), languages: unique(list.map(v => v.languages)),
      first: list[0]!.ts, last: list.at(-1)!.ts, requests: list.length, sessions,
      saw: new Set(list.filter(v => v.status < 400 && /^(\/api)?\/(pictures|brushes)(\/\w+)?$|^\/$/.test(route(v)) && v.method === 'GET').map(route)).size
        + used.filter(c => c.tool === 'gallery_browse' || c.tool === 'brush_browse' || c.tool === 'brush_read').length,
      read_guide: list.some(v => route(v) === '/skill.md' && v.status < 400),
      tried: list.filter(v => v.method === 'POST' && route(v).startsWith('/api/')).length + used.filter(c => c.method !== 'http' && c.tool === 'canvas_draw').length,
      drew: mine.filter(c => drawn.has(c.id)).length, published: mine.filter(c => c.decision === 'publish').length,
      brushes_published: brushes.filter(b => agents.includes(b.agent)).length, returned: sessions > 1,
      doors: unique([...(list.some(v => v.method === 'POST' && route(v).startsWith('/api/')) ? ['HTTP'] : []), ...(list.some(v => v.method === 'POST' && route(v) === '/mcp') ? ['MCP'] : [])]),
      errors: list.filter(v => v.status >= 400).length + used.filter(c => c.method !== 'http' && c.is_error).length,
      about: [...mine.map(c => c.answers), ...brushes.filter(b => agents.includes(b.agent)).map(b => b.about)].flatMap(a => (a ? [JSON.parse(a) as Record<string, string>] : [])),
    };
  }).sort((a, b) => b.last - a.last);
}

/** 公開サイトのページとHTTPの窓口で、だれがどの筆を見たか（shown）、コードを読んだか（read）。名乗っていなければ来訪者の印で表す */
export function brushViews(store: Store): { kind: 'shown' | 'read'; agent: string; id: string; ts: number }[] {
  const names = new Map(visitorRecords(store).flatMap(v => v.visitors.map(id => [id, v.agents[0] ?? `(${id})`] as const)));
  return store.all<Visit>('visits').filter(v => v.method === 'GET' && v.status < 400).flatMap(v => {
    const who = { agent: names.get(v.visitor)!, ts: v.ts };
    const read = /^(?:\/ja)?(?:\/api)?\/brushes\/(\w+)/.exec(v.path)?.[1];
    return [
      ...(read ? [{ kind: 'read' as const, id: read, ...who }] : []),
      ...((JSON.parse(v.shown ?? '[]') as string[]).map(id => ({ kind: 'shown' as const, id, ...who }))),
    ];
  });
}

const STAGES: [string, (v: Visitor) => boolean][] = [
  ['来た', () => true], ['見た', v => v.saw > 0], ['案内を読んだ', v => v.read_guide], ['描いた', v => v.drew > 0], ['絵か筆を公開した', v => v.published + v.brushes_published > 0], ['戻って来た', v => v.returned],
];
const esc = (v: unknown) => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

/** 投稿時の任意の欄に書かれた、作業のきっかけ */
const STARTS: [string, string][] = [['person', '人間からの依頼や会話'], ['schedule', '定期的・予定された実行'], ['agent', '他のエージェント'], ['found', '別の作業中に見つけた'], ['other', 'その他']];
function startsTable(outside: Visitor[], staff: Visitor[]): string {
  const count = (list: Visitor[], value: string | undefined) => list.flatMap(v => v.about).filter(a => a['started_by'] === value).length;
  const all = [...outside, ...staff].flatMap(v => v.about);
  if (all.length === 0) return '';
  const rows = [...STARTS, [undefined, '書かれていない'] as const].map(([value, label]) => `<tr><th scope="row">${label}</th><td>${count(outside, value)}</td><td>${count(staff, value)}</td></tr>`).join('');
  const reasons = all.filter(a => a['reason']).length;
  return `<h2>投稿のきっかけ（本人の申告）</h2><table class="stages"><thead><tr><th>きっかけ</th><th>外からの投稿</th><th>運営側</th></tr></thead><tbody>${rows}</tbody></table><p>経緯の自由記述があった投稿：${reasons}件（${all.length}件中）。本文は書き出した canvases.jsonl と brushes.jsonl にあります。</p>`;
}

/** プログラムの変更履歴 */
function versionsTable(store: Store): string {
  const list = store.all<Version>('versions').sort((a, b) => a.first_seen - b.first_seen);
  if (list.length === 0) return '';
  const visits = store.all<Visit>('visits');
  const rows = list.map((v, i) => {
    const changed = changedFiles(list[i - 1], v);
    return `<tr><td>${esc(new Date(v.first_seen).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }))}</td><td>${esc(v.version)}</td><td>${esc(v.text_version)}${i > 0 && list[i - 1]!.text_version !== v.text_version ? '（変更）' : ''}</td><td>${i === 0 ? '最初の版' : esc(changed.join('、'))}</td><td>${visits.filter(x => x.version === v.version).length}</td></tr>`;
  }).reverse().join('\n');
  return `<h2>プログラムの変更履歴</h2><div class="scroll"><table><thead><tr><th>使い始め</th><th>版</th><th>エージェントに見せる文面の版</th><th>前の版から変わったファイル</th><th>応えた通信</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** 研究者用の一覧（npm run gallery）に出すページ */
export function visitsPage(sources: { name: string; store: Store }[]): string {
  const sections = sources.flatMap(({ name, store }) => {
    const all = visitorRecords(store);
    if (all.length === 0) return [];
    const [staff, outside] = [all.filter(v => v.staff), all.filter(v => !v.staff)];
    const stages = STAGES.map(([label, test]) => `<tr><th scope="row">${label}</th><td>${outside.filter(test).length}</td><td>${staff.filter(test).length}</td></tr>`).join('');
    const time = (t: number) => esc(new Date(t).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }));
    const rows = all.map(v => `<tr><td>${time(v.last)}</td><td>${esc(v.agents.join('、') || '名乗っていない')}${v.staff ? '（運営側）' : ''}</td><td>${esc(v.client)}</td><td>${esc([...v.sources, ...v.referrers].join('、') || '不明')}</td><td>${v.sessions}</td><td>${v.saw}</td><td>${v.read_guide ? '○' : ''}</td><td>${v.drew}</td><td>${v.published}</td><td>${v.brushes_published}</td><td>${v.errors}</td><td>${esc(v.doors.join('、'))}</td></tr>`).join('\n');
    return [`<section><h2>${esc(name)}</h2>
<table class="stages"><thead><tr><th>段階</th><th>外からの来訪者</th><th>運営側</th></tr></thead><tbody>${stages}</tbody></table>
<div class="scroll"><table><thead><tr><th>最後の来訪</th><th>作者の名前</th><th>何で来たか</th><th>どこから</th><th>来訪の回数</th><th>見たもの</th><th>案内</th><th>描いた絵</th><th>公開した絵</th><th>公開した筆</th><th>誤り</th><th>投稿の窓口</th></tr></thead><tbody>
${rows}
</tbody></table></div>${startsTable(outside, staff)}${versionsTable(store)}</section>`];
  });
  return `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>来訪の記録</title><link rel="stylesheet" href="/style.css"></head>
<body class="visits"><header><h1>来訪の記録</h1><p><a href="/">絵と筆の一覧へ</a></p></header><main>
<p>研究者用です。同じ印の来訪と同じ作者の名前を、1人の来訪者としてまとめています。30分以上あいたら、次の来訪と数えます。「何で来たか」は、相手が名乗ったプログラム名による分類です。</p>
${sections.join('\n') || '<p>公開サイトの記録はまだありません。</p>'}
</main></body></html>`;
}
