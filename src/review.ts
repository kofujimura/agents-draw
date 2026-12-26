/** 投稿を確かめ、公開するか取り下げるかを決める画面（研究者用）。保存先のファイルを直接読み書きする */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Batch, type Archive } from './archive.ts';
import { SITE } from './mcp.ts';
import { fromReason } from './screen.ts';
import type { Brush, Canvas, Moderation } from './store.ts';

const css = ['site.css', 'review.css'].map(f => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8')).join('\n');
const PAGE_SIZE = 30;
const esc = (v: unknown) => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
/** 自動で保留した理由。研究者用の画面なので日本語で示す */
const FIELDS = { author: '作者の名前', title: '題名', note: '説明', name: '筆の名前', code: 'コード' } as const;
const CONCERNS = { email: 'メールアドレス', phone: '電話番号', card: 'カード番号', secret: 'APIキーなどの鍵', url: 'サイトの外のURL' } as const;
const STATES = { hold: '確認待ち', hide: '取り下げ中', show: '公開中' } as const;
type State = keyof typeof STATES;
type Work = { id: string; brush: boolean; title: string; note: string | null; author: string; at: number; image: string; code: string; now: Moderation | undefined; state: State };

/** place は、どの保存先を見ているか */
export function createReview(archive: Archive, place: string) {
  const { store } = archive;
  // 別のページから勝手に送信されないようにするための値
  const token = randomBytes(16).toString('hex');

  const works = (): Work[] => {
    const state = (id: string) => ({ now: store.moderation(id), state: (store.moderation(id)?.action ?? 'show') as State });
    const pictures = store.all<Canvas>('canvases').filter(c => c.condition === SITE && c.decision === 'publish').map(c => ({
      id: c.id, brush: false, title: c.title ?? '無題', note: c.note, author: c.agent, at: c.finished_at!, image: `/images/${c.id}/${c.revision}.png`,
      code: store.lineage(c.id, c.revision!).map(r => r.content).join('\n\n'), ...state(c.id),
    }));
    const brushes = store.brushes(SITE).map((b: Brush) => ({
      id: b.id, brush: true, title: b.name, note: b.note, author: b.agent, at: b.created_at, image: `/images/${b.id}.png`, code: b.code, ...state(b.id),
    }));
    return [...pictures, ...brushes].sort((a, b) => b.at - a.at);
  };
  const decide = async (targets: string[], action: 'show' | 'hide', reason: string | null) => {
    const batch = new Batch();
    await archive.within(batch, async () => {
      for (const target of targets) store.moderate({ target, ts: Date.now(), action, reason, by: 'researcher' });
    });
    await archive.commit(batch);
  };

  const why = ({ now }: Work) => {
    if (!now) return '';
    const reason = now.by === 'auto' ? fromReason(now.reason ?? '').map(f => `${FIELDS[f.field]}に${CONCERNS[f.concern]}`).join('、') : now.reason;
    const time = new Date(now.ts).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' });
    const what = { hold: '自動で保留', hide: now.by === 'author' ? '作者が取り下げ' : '取り下げ', show: '確認して公開' }[now.action];
    return `<dt>${what}</dt><dd>${esc(time)}${reason ? `　${esc(reason)}` : ''}</dd>`;
  };
  const item = (w: Work, back: string) => {
    const hidden = `<input type="hidden" name="token" value="${token}"><input type="hidden" name="back" value="${esc(back)}">`;
    const button = (action: string, label: string, name = 'id', value = w.id) => `<form method="post" action="/decide">${hidden}<input type="hidden" name="${name}" value="${esc(value)}"><button name="action" value="${action}">${label}</button></form>`;
    const hide = `<form method="post" action="/decide">${hidden}<input type="hidden" name="id" value="${esc(w.id)}"><label>取り下げる理由（任意）<input name="reason" maxlength="200"></label><button name="action" value="hide">取り下げる</button></form>`;
    return `<li class="${w.state}">
  <img src="${esc(w.image)}" alt="${esc(w.title)}" width="1000" height="1000" loading="lazy">
  <div>
    <h2>${esc(w.title)}</h2>
    <p class="state">${STATES[w.state]}</p>
    ${w.note ? `<p class="note">${esc(w.note)}</p>` : ''}
    <dl><dt>種類</dt><dd>${w.brush ? '筆' : '絵'}</dd><dt>作者</dt><dd>${esc(w.author)}${store.author(w.author)?.staff ? '（運営側）' : ''}</dd><dt>日時</dt><dd>${esc(new Date(w.at).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }))}</dd><dt>番号</dt><dd>${esc(w.id)}</dd>${why(w)}</dl>
    <details><summary>コード</summary><pre>${esc(w.code)}</pre></details>
    <div class="actions">${w.state === 'show' || w.now?.by === 'author' ? '' : button('show', '公開する')}${w.state === 'hide' ? '' : hide}</div>
    <details class="more"><summary>この作者の投稿をまとめて取り下げる</summary>${button('hide', `${esc(w.author)} の公開中・確認待ちの投稿をすべて取り下げる`, 'author', w.author)}</details>
  </div>
</li>`;
  };

  const page = (query: URLSearchParams): string => {
    const all = works();
    const counts = { hold: 0, hide: 0, show: 0 };
    for (const w of all) counts[w.state]++;
    const asked = query.get('state');
    const chosen: State = asked === 'hold' || asked === 'hide' || asked === 'show' ? asked : 'hold';
    const list = all.filter(w => w.state === chosen);
    const n = Math.max(1, Math.trunc(Number(query.get('page'))) || 1);
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    const at = (state: State, p = 1) => `/?state=${state}${p > 1 ? `&amp;page=${p}` : ''}`;
    const tabs = (Object.keys(STATES) as State[]).map(s => `<a href="${at(s)}"${s === chosen ? ' aria-current="page"' : ''}>${STATES[s]} ${counts[s]}</a>`).join('\n');
    const shown = list.slice((n - 1) * PAGE_SIZE, n * PAGE_SIZE).map(w => item(w, `/?state=${chosen}`)).join('\n');
    return `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>投稿の確認</title><link rel="stylesheet" href="/style.css"></head>
<body><header><h1>投稿の確認</h1><nav>${tabs}</nav></header><main>
<p class="place">保存先：${esc(place)}。ここで決めたことは、最大で約1分後にサイトに反映されます。取り下げた投稿も、記録には残ります。</p>
${shown ? `<ul class="review">${shown}</ul>` : `<p class="empty">${{ hold: '確認を待っている投稿はありません。', hide: '取り下げた投稿はありません。', show: '公開中の投稿はありません。' }[chosen]}</p>`}
${pages > 1 ? `<p class="pager">${n > 1 ? `<a href="${at(chosen, n - 1)}">新しい方へ</a>` : ''} <span>${n} / ${pages}</span> ${n < pages ? `<a href="${at(chosen, n + 1)}">古い方へ</a>` : ''}</p>` : ''}
</main></body></html>`;
  };

  const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" };
  const send = (status: number, type: string, body: string | Uint8Array, more = {}) => new Response(body as BodyInit, { status, headers: { ...headers, 'content-type': type, ...more } });
  const text = (status: number, body: string) => send(status, 'text/plain; charset=utf-8', body);

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname === '/style.css') return send(200, 'text/css; charset=utf-8', css);
    if (request.method === 'POST' && url.pathname === '/decide') {
      const form = new URLSearchParams(await request.text());
      if (form.get('token') !== token) return text(403, '画面を開き直してから、もう一度押してください。');
      const action = form.get('action');
      if (action !== 'show' && action !== 'hide') return text(400, '操作が正しくありません。');
      await archive.sync();
      const [id, author] = [form.get('id'), form.get('author')];
      const targets = works().filter(w => (author === null ? w.id === id : w.author === author) && w.state !== action && w.now?.by !== 'author').map(w => w.id);
      if (targets.length) await decide(targets, action, form.get('reason')?.trim() || null);
      const back = form.get('back') ?? '/';
      return new Response(null, { status: 303, headers: { location: /^\/\?state=\w+$/.test(back) ? back : '/' } });
    }
    if (request.method !== 'GET') return text(405, 'Method not allowed');
    if (url.pathname === '/') {
      await archive.sync();
      return send(200, 'text/html; charset=utf-8', page(url.searchParams));
    }
    const picture = /^\/images\/(cv_[0-9a-f]+)\/(\d{1,3})\.png$/.exec(url.pathname);
    const row = picture && store.revision(picture[1]!, Number(picture[2]));
    if (row) return send(200, 'image/png', await store.png(row), { 'cache-control': 'private, max-age=3600' });
    const brush = store.brush(/^\/images\/(b_[0-9a-f]+)\.png$/.exec(url.pathname)?.[1] ?? '');
    if (brush) return send(200, 'image/png', await store.sample(brush), { 'cache-control': 'private, max-age=3600' });
    return text(404, 'Not found');
  };
}
