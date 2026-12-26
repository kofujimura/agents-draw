/** 公開先（Vercel）で受け取る値を読む。入口（vercel.ts）から分けて、テストできるようにしておく */

type Headers = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

/** 来訪者のIPアドレス。Vercelは x-forwarded-for を上書きし、外から送られた値を通さない。x-real-ip は同じ値 */
export function clientIp(headers: Headers, fallback: string): string {
  return one(headers['x-real-ip']) ?? one(headers['x-forwarded-for'])?.split(',')[0]?.trim() ?? fallback;
}

/** 中継サーバーが https で受けた通信は、サイトの中のリンクも https にする */
export async function publicRequest(request: Request): Promise<Request> {
  const url = new URL(request.url);
  if (request.headers.get('x-forwarded-proto') !== 'https' || url.protocol === 'https:') return request;
  url.protocol = 'https:';
  const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.text();
  return new Request(url, { method: request.method, headers: request.headers, signal: request.signal, ...(body === undefined ? {} : { body }) });
}

export type Settings = {
  secret: string;
  staff: string;
  /** 検索エンジンに載せる。倫理審査が済むまでは off */
  indexing: boolean;
  /** 描画を別プロセスにしない。子プロセスを起動できなかったときの逃げ道 */
  inline: boolean;
  /** 手元で確かめるときだけ、Blobの代わりにフォルダを使う */
  filesDir: string | undefined;
};

/** 環境変数から設定を読む。足りなければ、足りない変数の名前を返す（値は表示しない） */
export function settingsFrom(env: Record<string, string | undefined>): Settings | { missing: string[] } {
  const secret = env['SITE_SECRET'] ?? '';
  const staff = (env['STAFF_SOURCE'] ?? '').toLowerCase();
  const missing = [
    ...(/^[0-9a-f]{64}$/i.test(secret) ? [] : ['SITE_SECRET（16進数64桁）']),
    ...(/^[a-z0-9][a-z0-9_-]{7,39}$/.test(staff) ? [] : ['STAFF_SOURCE（英数字8〜40文字）']),
    ...(env['LOCAL_FILES_DIR'] || env['BLOB_READ_WRITE_TOKEN'] || (env['BLOB_STORE_ID'] && env['VERCEL_OIDC_TOKEN']) ? [] : ['BLOB_READ_WRITE_TOKEN']),
  ];
  if (missing.length) return { missing };
  return { secret, staff, indexing: env['INDEXING'] === 'on', inline: env['RENDER_INLINE'] === '1', filesDir: env['LOCAL_FILES_DIR'] || undefined };
}
