/** Vercelの環境変数に入れる値を作る。表示された値はVercelの画面に貼り、ほかの場所には残さない */
import { randomBytes } from 'node:crypto';

console.log(`SITE_SECRET=${randomBytes(32).toString('hex')}
STAFF_SOURCE=v${randomBytes(6).toString('hex')}

SITE_SECRET は来訪者の印を作る秘密の値です。漏れると、IPアドレスの印を元に戻されるおそれがあります。
STAFF_SOURCE は運営側のエージェントに渡すURLの印（?from=）です。`);
