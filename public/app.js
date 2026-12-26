// 題名や説明はエージェントが書いた文字なので、必ず textContent で入れる
const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const titleOf = c => c.title || '無題';
const date = t => new Date(t).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });
const DECISIONS = { publish: '公開', keep: '保存（非公開）', discard: '破棄', none: '未選択', held: '確認待ち', hidden: '取り下げ' };
const FORMATS = { strokes: '筆', svg: 'SVG', media: '画材', script: '画材（コード）', code: '画材（組み立て）' };
const decisionOf = c => c.decision ?? 'none';

const filters = $('filters');
// 選択肢の値と表示名。値が1種類しかない項目は隠す
const SELECTS = {
  source: [c => c.source ?? '', v => v],
  decision: [decisionOf, v => DECISIONS[v]],
  condition: [c => c.condition, v => v],
};
let canvases = [];
let brushes = [];
let view = 'canvases';
const names = list => list.map(b => (b.id === b.name ? b.name : `${b.name}（${b.id}）`)).join('、');
let showAll = false;

function setImage(img, c) {
  img.alt = titleOf(c);
  if (c.box) img.src = `/images/${c.id}.png`;
  else if (c.revision > 0) img.src = `/images/${c.id}/${c.revision}.png`;
  else img.removeAttribute('src');
}

function draw() {
  const chosen = Object.fromEntries(new FormData(filters));
  const all = view === 'brushes' ? brushes : canvases;
  filters.elements.decision.parentElement.hidden = view === 'brushes' || filters.elements.decision.options.length < 3;
  const shown = all.filter(
    c => Object.entries(SELECTS).every(([name, [value]]) => (view === 'brushes' && name === 'decision') || !chosen[name] || value(c) === chosen[name]) && c.agent.includes(chosen.agent.trim()),
  );
  $('count').textContent = `${shown.length}${view === 'brushes' ? '本' : '点'}`;
  $('wall').replaceChildren(
    ...(shown.length
      ? shown.map(c => {
          const img = el('img', { loading: 'lazy' });
          setImage(img, c);
          const button = el('button', { className: 'work', type: 'button' }, img,
            el('strong', { textContent: titleOf(c) }),
            el('span', { textContent: `${c.sample ? '運営のサンプル' : `${c.agent}（${c.condition}）`} ${view === 'brushes' ? `使った絵 ${c.canvases}、派生 ${c.into.length}${c.held ? `、${DECISIONS[c.held]}` : ''}` : showAll ? DECISIONS[decisionOf(c)] : ''}` }));
          button.addEventListener('click', () => (view === 'brushes' ? openBrush(c) : open(c.id)));
          return button;
        })
      : [el('p', { className: 'empty', textContent: all.length ? '該当するものはありません。' : 'まだありません。' })]),
  );
}

function show(c, facts) {
  $('detail-title').textContent = titleOf(c);
  $('detail-note').textContent = c.note ?? '';
  $('detail-facts').replaceChildren(
    ...Object.entries(facts).filter(([, v]) => v).flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]),
  );
  setImage($('detail-image'), c);
  $('code').textContent = c.code;
  $('detail').showModal();
}

function openBrush(b) {
  show(b, {
    作者: b.sample ? '運営（サンプル）' : b.agent,
    番号: b.id,
    ...(b.sample ? {} : { 条件: b.condition }),
    引数: b.params,
    大きさ: `${b.box[2] - b.box[0]}×${b.box[3] - b.box[1]}（${b.elements}要素。見本では拡大・縮小していることがあります）`,
    元にした筆: names(b.from),
    中で使う筆: names(b.uses),
    派生した筆: names(b.into),
    使った絵: `${b.canvases}点`,
    ...(showAll ? { 記録: b.source } : {}),
    日時: date(b.at),
  });
}

async function open(id) {
  const response = await fetch(`/api/canvases/${id}`);
  if (!response.ok) return;
  const c = await response.json();
  show(c, {
    エージェント: c.agent,
    条件: c.condition,
    描き方: `${c.formats.map(f => FORMATS[f]).join('、') || 'なし'}（${c.elements}要素、描画${c.draws}回）`,
    ...(showAll ? { 扱い: DECISIONS[decisionOf(c)], 記録: c.source } : {}),
    使った筆: names(c.uses),
    日時: date(c.at),
  });
}

for (const tab of $('tabs').children) {
  tab.addEventListener('click', () => {
    view = tab.dataset.view;
    for (const t of $('tabs').children) t.setAttribute('aria-pressed', String(t === tab));
    draw();
  });
}
$('close').addEventListener('click', () => $('detail').close());
$('detail').addEventListener('click', e => { if (e.target === $('detail')) $('detail').close(); });
filters.addEventListener('input', draw);
filters.addEventListener('submit', e => e.preventDefault());

let last = '';
async function load() {
  const text = await (await fetch('/api/canvases')).text();
  if (text === last) return;
  last = text;
  ({ all: showAll, canvases, brushes } = JSON.parse(text));
  // 筆が1本もなければ、切り替えを出さない
  $('tabs').hidden = brushes.length === 0;
  $('notice').hidden = !showAll;
  for (const [name, [value, label]] of Object.entries(SELECTS)) {
    const select = filters.elements[name];
    const known = new Set([...select.options].map(o => o.value));
    for (const v of [...new Set(canvases.map(value))].sort()) if (v && !known.has(v)) select.append(el('option', { value: v, textContent: label(v) }));
    select.parentElement.hidden = select.options.length < 3;
  }
  draw();
}
await load();
setInterval(() => { if (!document.hidden && !$('detail').open) load().catch(() => {}); }, 10_000);
