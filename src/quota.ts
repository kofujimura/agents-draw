/** 大量の投稿と、重い描画の繰り返しを抑える */
import type { Store } from './store.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * 24時間に保存できる回数。描いた版と、公開した筆を数える。絵を開く回数も、別に同じ数まで。
 * 同じ会社のサービスで動く多くのエージェントが、同じ場所（IPアドレス）から来ることがあるので、場所ごとの数には余裕を持たせる
 */
export const PER_DAY = { author: 100, origin: 300, site: 1000, names: 100 };
/** 1分に受け付ける投稿の通信。サーバー1つごとに数える */
export const POSTS_PER_MINUTE = 60;
/** 知らない番号を求められたとき、保存先を読み直す回数。1分あたり、サーバー1つごと */
export const LOOKUPS_PER_MINUTE = 30;
/** 描画の順番を待てる数 */
export const MAX_WAITING = 8;

export type Limits = typeof PER_DAY;
export type UseKind = 'open' | 'draw' | 'brush' | 'name';
export type Over = { scope: keyof Limits; max: number; seconds: number };

/** 上限に達していれば、どの上限かと、次に保存できるまでの秒数を返す */
export function overLimit(store: Store, limits: Limits, kind: UseKind, origin: string, author: string | undefined, now = Date.now()): Over | undefined {
  const kinds: UseKind[] = kind === 'draw' || kind === 'brush' ? ['draw', 'brush'] : [kind];
  const scopes: [keyof Limits, { origin?: string; author?: string }][] = kind === 'name'
    ? [['names', { origin }]]
    : [...(author === undefined ? [] : [['author', { author }] as [keyof Limits, { author: string }]]), ['origin', { origin }], ['site', {}]];
  for (const [scope, who] of scopes) {
    const oldest = store.nthUse(kinds, who, limits[scope]);
    if (oldest !== undefined && oldest > now - DAY_MS) return { scope, max: limits[scope], seconds: Math.ceil((oldest + DAY_MS - now) / 1000) };
  }
  return undefined;
}

/** 直近1分の回数を、相手ごとに数える */
export class PerMinute {
  #max: number;
  #seen = new Map<string, number[]>();
  constructor(max: number) { this.#max = max; }
  /** 受け付けられるなら true */
  take(key: string, now = Date.now()): boolean {
    if (this.#seen.size > 10_000) this.#seen.clear();
    const recent = (this.#seen.get(key) ?? []).filter(t => t > now - 60_000);
    const ok = recent.length < this.#max;
    if (ok) recent.push(now);
    this.#seen.set(key, recent);
    return ok;
  }
}
