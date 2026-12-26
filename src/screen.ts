/** 公開される文字に、個人情報や秘密の情報、外への誘導らしいものがないかを調べる。見つかった投稿は、運営が確かめるまで公開しない */
import { parse, type Comment, type Token } from 'acorn';

export const CONCERNS = ['email', 'phone', 'card', 'secret', 'url'] as const;
export type Concern = (typeof CONCERNS)[number];
export type Field = 'author' | 'title' | 'note' | 'name' | 'code';
export type Found = { concern: Concern; field: Field };

const PATTERNS: Record<Exclude<Concern, 'card'>, RegExp> = {
  email: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/,
  // 国番号から、0から、または3-3-4桁。日付や座標の並びには当てはまらないようにする
  phone: /\+\d[\d ().-]{7,}\d|(?<![\d.])0\d{1,4}[- (]{1,2}\d{1,4}[- )]{1,2}\d{3,4}(?!\d)|(?<![\d.])0[789]0\d{8}(?!\d)|(?<![\d.])\(?\d{3}\)?[- .]\d{3}[- .]\d{4}(?!\d)/,
  secret: /\b(?:sk|pk|rk)[-_][\w-]{16,}|\bgh[pousr]_\w{20,}|\bgithub_pat_\w{20,}|\bAKIA[0-9A-Z]{16}|\bAIza[\w-]{30,}|\bxox[abeprs]-[\w-]{10,}|\bkey_[0-9a-f]{32}|\bvercel_blob_rw_\w+|\beyJ[\w-]{10,}\.[\w-]{10,}\.|-----BEGIN [A-Z ]*PRIVATE KEY/,
  url: /\b(?:https?|ftp):\/\/\S+|\bwww\.\S+|(?<![\w.@-])(?:[a-z0-9-]+\.)+(?:com|net|org|info|biz|io|ai|app|dev|co|xyz|site|online|shop|store|link|jp|ly|gg)\b(?!\()/i,
};

/** カード番号の検査数字が合うか */
function cardNumber(text: string): boolean {
  return (text.match(/(?<![\d.])\d(?:[ -]?\d){12,18}(?![\d.])/g) ?? []).some(found => {
    const digits = [...found.replace(/\D/g, '')].reverse().map(Number);
    return new Set(digits).size > 1 && digits.reduce((sum, d, i) => sum + (i % 2 ? (d > 4 ? d * 2 - 9 : d * 2) : d), 0) % 10 === 0;
  });
}

/** コードのうち、文章を書ける場所（コメントと文字列） */
function prose(code: string): string {
  const comments: Comment[] = [];
  const tokens: Token[] = [];
  try {
    parse(code, { ecmaVersion: 2023, sourceType: 'script', onComment: comments, onToken: tokens });
  } catch {
    return code;
  }
  return [...comments.map(c => c.value), ...tokens.map(t => (t as Token & { value: unknown }).value).filter((v): v is string => typeof v === 'string' && v.length > 5)].join('\n');
}

/** own は、このサイトのURLの始まり。サイトの中の絵や筆へのリンクは止めない */
export function screen(fields: Partial<Record<Field, string | null | undefined>>, own: string): Found[] {
  return (Object.entries(fields) as [Field, string | null | undefined][]).flatMap(([field, value]) => {
    if (!value) return [];
    const text = (field === 'code' ? prose(value) : value).normalize('NFKC').replaceAll(own, ' ');
    return CONCERNS.filter(c => (c === 'card' ? cardNumber(text) : PATTERNS[c].test(text))).map(concern => ({ concern, field }));
  });
}
/** 研究者だけが見る欄から、個人情報や秘密の情報らしいものを伏せる。URLは、サイトを知った経路の手がかりなので残す */
export function redact(text: string): string {
  const out = text.normalize('NFKC')
    .replace(new RegExp(PATTERNS.secret.source, 'g'), '[secret]')
    .replace(new RegExp(PATTERNS.email.source, 'g'), '[email]')
    .replace(/(?<![\d.])\d(?:[ -]?\d){12,18}(?![\d.])/g, found => (cardNumber(found) ? '[card]' : found))
    .replace(new RegExp(PATTERNS.phone.source, 'g'), '[phone]');
  return out === text.normalize('NFKC') ? text : out;
}
/** 記録に残す形。例: email:note,url:code */
export const toReason = (found: Found[]) => found.map(f => `${f.concern}:${f.field}`).join(',');
export const fromReason = (reason: string): Found[] => reason.split(',').flatMap(part => {
  const [concern, field] = part.split(':') as [Concern, Field];
  return CONCERNS.includes(concern) && field ? [{ concern, field }] : [];
});
