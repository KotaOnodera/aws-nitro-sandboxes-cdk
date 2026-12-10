import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CONFIG_TEMPLATE_PATH, loadConfig, validateConfig } from '../lib/config';

/** 正しい設定の例。各テストは確かめたい項目だけを上書きする */
const VALID = {
  region: 'ap-northeast-1',
  clusterName: 'nitro-sandboxes-demo',
  adminPrincipalArn: 'arn:aws:iam::123456789012:role/managed/Admin',
  allowedCidrs: ['203.0.113.10/32'],
};

/**
 * 目的: 配布する設定テンプレートを読み込めて、README の手順と同じリージョンを指すことを守る。
 * 期待値: config/config.example.ts を読み込むとエラーにならず、region が 'ap-northeast-1' になる。
 * 理由: README の手順は、有料プランのアカウントで東京リージョンを使う前提のため。
 */
test('テンプレートの設定ファイルを読み込める', () => {
  const config = loadConfig(path.resolve(__dirname, '..', CONFIG_TEMPLATE_PATH));
  expect(config.region).toBe('ap-northeast-1');
});

/**
 * 目的: 設定ファイルを作り忘れたとき、何をすればよいかが分かるエラーにする。
 * 期待値: 存在しないファイルを読み込むと、テンプレートのパス（config/config.example.ts）を含むエラーになる。
 * 理由: 設定ファイルはコミット対象外なので、クローンした直後は必ず存在しない。
 */
test('設定ファイルがないときは、テンプレートからの作成を促す', () => {
  const missing = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'config-')), 'config.ts');
  expect(() => loadConfig(missing)).toThrow(CONFIG_TEMPLATE_PATH);
});

/**
 * 目的: kubectl を実行する人の ARN を指定し忘れたまま、デプロイできないようにする。
 * 期待値: adminPrincipalArn がないと、'adminPrincipalArn を指定してください' を含むエラーになる。
 * 理由: クラスターを作るのは CloudFormation の実行ロールなので、指定しないとデプロイした人も kubectl で操作できない。
 */
test('adminPrincipalArn は必須', () => {
  const { adminPrincipalArn, ...withoutAdmin } = VALID;
  expect(() => validateConfig(withoutAdmin, 'test')).toThrow('adminPrincipalArn を指定してください');
});

/**
 * 目的: aws sts get-caller-identity の結果をそのまま貼るミスを防ぐ。
 * 期待値: arn:aws:sts::...:assumed-role/... を指定すると、get-role で調べ直すよう促すエラーになる。
 * 理由: access entry にはセッションではなく IAM ロールの ARN が必要。パス付きのロール（role/managed/Admin）は、そのまま指定できる。
 */
test('adminPrincipalArn にセッションの ARN は指定できない', () => {
  const config = {
    ...VALID,
    adminPrincipalArn: 'arn:aws:sts::123456789012:assumed-role/Admin/session',
  };
  expect(() => validateConfig(config, 'test')).toThrow('aws iam get-role');
});

/**
 * 目的: パブリックエンドポイントの接続元に、届くことのないアドレスを指定するミスを防ぐ。
 * 期待値: LAN の CIDR（192.168.11.0/24）を指定すると、'プライベートアドレス' を含むエラーになる。
 * 理由: パブリックエンドポイントから見える接続元はルーターのグローバル IP アドレスなので、LAN の CIDR を指定すると誰も接続できない。
 */
test('allowedCidrs にプライベートアドレスは指定できない', () => {
  const config = { ...VALID, allowedCidrs: ['192.168.11.0/24'] };
  expect(() => validateConfig(config, 'test')).toThrow('プライベートアドレス');
});

/**
 * 目的: 接続元を絞らない設定も選べることを守る。
 * 期待値: allowedCidrs が [] でもエラーにならず、そのまま [] を返す。
 * 理由: 空の配列は「すべてのアドレスから接続できる」の意味で、スタック側でその扱いにしている。
 */
test('allowedCidrs は空の配列でもよい', () => {
  expect(validateConfig({ ...VALID, allowedCidrs: [] }, 'test').allowedCidrs).toEqual([]);
});
