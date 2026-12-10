import type { DeployConfig } from '../lib/config';

/**
 * デプロイ設定のテンプレート。
 * config/config.ts にコピーして、自分の値に書き換える（config/config.ts はコミット対象外）。
 */
export const config: DeployConfig = {
  /** デプロイ先のリージョン */
  region: 'ap-northeast-1',
  /** EKS クラスターの名前 */
  clusterName: 'nitro-sandboxes-demo',
  /** kubectl を実行する人の IAM ロールまたはユーザーの ARN。クラスター管理者の権限を付ける */
  adminPrincipalArn: 'arn:aws:iam::123456789012:role/Admin',
  /** Kubernetes API のパブリックエンドポイントに接続できる CIDR。kubectl を実行する場所のグローバル IP アドレスを /32 で書く。[] なら制限しない */
  allowedCidrs: ['203.0.113.10/32'],
};
