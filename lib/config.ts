import * as fs from 'node:fs';

/** テンプレートの場所。リポジトリにコミットする */
export const CONFIG_TEMPLATE_PATH = 'config/config.example.ts';
/** デプロイする人が作る設定ファイルの場所。.gitignore でコミット対象外にしている */
export const CONFIG_PATH = 'config/config.ts';

/** デプロイする人ごとに変わる値。config/config.ts で `export const config: DeployConfig = { ... }` として定義する */
export interface DeployConfig {
  /** デプロイ先のリージョン */
  readonly region: string;
  /** EKS クラスターの名前 */
  readonly clusterName: string;
  /** クラスター管理者の権限を付ける IAM ロールまたはユーザーの ARN */
  readonly adminPrincipalArn: string;
  /** Kubernetes API のパブリックエンドポイントに接続できる CIDR。空の配列なら、すべてのアドレスから接続できる */
  readonly allowedCidrs: string[];
}

/**
 * 設定ファイル（TypeScript）を読み込み、値を検証して返す。
 * 設定ファイルはコミット対象外で、クローンした直後は存在しない。
 * そのため静的な import ではなく、実行時に require する（cdk.json の tsx と jest は .ts をそのまま読める）。
 */
export function loadConfig(filePath: string): DeployConfig {
  if (!fs.existsSync(filePath)) {
    throw new Error(
      `設定ファイル ${filePath} がありません。${CONFIG_TEMPLATE_PATH} をコピーして作成してください。`,
    );
  }
  const loaded: { config?: unknown } = require(filePath);
  if (loaded.config === undefined) {
    throw new Error(`${filePath}: export const config: DeployConfig = { ... } の形で定義してください。`);
  }
  return validateConfig(loaded.config, filePath);
}

/**
 * 設定の値を検証する。
 * 型は TypeScript で確かめられるが、ARN の形や CIDR の範囲は型では確かめられないため、ここで確かめる。
 */
export function validateConfig(raw: unknown, source: string): DeployConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${source}: config はオブジェクトで定義してください。`);
  }
  const value = raw as Record<string, unknown>;
  const errors: string[] = [];

  const region = requireString(value, 'region', errors);
  const clusterName = requireString(value, 'clusterName', errors);
  const adminPrincipalArn = requireString(value, 'adminPrincipalArn', errors);
  if (adminPrincipalArn && adminPrincipalArn.includes(':assumed-role/')) {
    errors.push(
      'adminPrincipalArn にセッションの ARN（assumed-role）は指定できません。'
      + 'aws iam get-role --role-name <ロール名> --query Role.Arn --output text で調べた IAM ロールの ARN を指定してください。',
    );
  } else if (adminPrincipalArn && !/^arn:aws[a-z-]*:iam::\d{12}:(role|user)\/.+$/.test(adminPrincipalArn)) {
    errors.push(`adminPrincipalArn は IAM ロールまたはユーザーの ARN で指定してください: ${adminPrincipalArn}`);
  }

  const allowedCidrs = value.allowedCidrs;
  if (!Array.isArray(allowedCidrs) || !allowedCidrs.every((cidr) => typeof cidr === 'string')) {
    errors.push('allowedCidrs は文字列の配列で指定してください（すべてのアドレスを許可する場合は []）。');
  } else {
    for (const cidr of allowedCidrs) {
      const problem = checkPublicCidr(cidr);
      if (problem) {
        errors.push(`allowedCidrs の ${cidr}: ${problem}`);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`${source} の値が正しくありません。\n- ${errors.join('\n- ')}`);
  }
  return {
    region: region!,
    clusterName: clusterName!,
    adminPrincipalArn: adminPrincipalArn!,
    allowedCidrs: allowedCidrs as string[],
  };
}

function requireString(value: Record<string, unknown>, key: string, errors: string[]): string | undefined {
  const item = value[key];
  if (typeof item !== 'string' || item.trim() === '') {
    errors.push(`${key} を指定してください。`);
    return undefined;
  }
  return item;
}

/**
 * パブリックエンドポイントの接続元として使える IPv4 の CIDR かを調べる。
 * 問題があれば理由を、なければ undefined を返す。
 */
function checkPublicCidr(cidr: string): string | undefined {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(cidr);
  if (!match) {
    return 'IPv4 の CIDR（例：203.0.113.10/32）で指定してください。';
  }
  const octets = match.slice(1, 5).map(Number);
  const prefix = Number(match[5]);
  if (octets.some((octet) => octet > 255) || prefix > 32) {
    return 'IPv4 の CIDR（例：203.0.113.10/32）で指定してください。';
  }
  const [a, b] = octets;
  const isPrivate = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  if (isPrivate) {
    return 'プライベートアドレス（LAN の CIDR）は指定できません。'
      + 'パブリックエンドポイントから見える接続元は、ルーターのグローバル IP アドレスです。'
      + 'curl https://checkip.amazonaws.com で調べたアドレスを /32 で指定してください。';
  }
  return undefined;
}
