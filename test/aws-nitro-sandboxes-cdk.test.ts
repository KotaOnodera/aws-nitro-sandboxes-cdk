import * as cdk from 'aws-cdk-lib/core';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import {
  AwsNitroSandboxesCdkStack,
  AwsNitroSandboxesCdkStackProps,
  DEMO_NAMESPACE,
  DEMO_SERVICE_ACCOUNT,
} from '../lib/aws-nitro-sandboxes-cdk-stack';

/** テスト用のクラスター管理者の ARN。実在しないアカウント ID（123456789012）を使う */
const ADMIN_ARN = 'arn:aws:iam::123456789012:role/Admin';

/**
 * 各テストで共通に使う、スタックを合成してテンプレートを返すヘルパー。
 * 既定では config/config.example.ts と同じリージョンとクラスター名、ADMIN_ARN を渡す。
 * テストごとに確かめたい props だけを上書きする。
 */
function synth(props: Partial<AwsNitroSandboxesCdkStackProps> = {}) {
  const app = new cdk.App();
  const stack = new AwsNitroSandboxesCdkStack(app, 'TestStack', {
    env: { account: '123456789012', region: 'ap-northeast-1' },
    clusterName: 'nitro-sandboxes-demo',
    adminPrincipalArn: ADMIN_ARN,
    ...props,
  });
  return { stack, template: Template.fromStack(stack) };
}

/**
 * 目的: Nitro Sandboxes を使える EKS クラスターの条件を守る。
 * 期待値: Version が '1.37'、ComputeConfig.Enabled が true（Auto Mode）、ノードプールが system と general-purpose、AuthenticationMode が 'API'。
 * 理由: Nitro Sandboxes には Kubernetes 1.36 以上が必要で、Auto Mode には isolated-sandbox の RuntimeClass が最初から入っている。
 *   管理者の権限は access entry で付けるため、認証モードは API にする。
 */
test('EKS Auto Mode のクラスターを Kubernetes 1.37 で作る', () => {
  const { template } = synth();
  template.hasResourceProperties('AWS::EKS::Cluster', {
    Name: 'nitro-sandboxes-demo',
    Version: '1.37',
    ComputeConfig: {
      Enabled: true,
      NodePools: ['system', 'general-purpose'],
    },
    AccessConfig: Match.objectLike({ AuthenticationMode: 'API' }),
  });
});

/**
 * 目的: Kubernetes のリソースを CDK から適用しない構成を守る。
 * 期待値: 論理 ID に KubectlProvider を含むリソースと、型が Custom::AWSCDK-EKS- で始まるリソースが1つもない。
 * 理由: Kubernetes のリソースは aws-nitro-sandboxes-k8s で Kustomize を使って管理する。CDK からも適用すると管理が二重になる。
 * 確認方法: aws-eks-v2 は kubectlProviderOptions を指定したときだけ kubectl handler を作るので、その名前と型が現れないことで確かめる。
 */
test('Kubernetes のリソースを適用する Lambda（kubectl handler）を作らない', () => {
  const { template } = synth();
  const resources = template.toJSON().Resources as Record<string, { Type: string }>;
  for (const [logicalId, resource] of Object.entries(resources)) {
    expect(logicalId).not.toMatch(/KubectlProvider/);
    expect(resource.Type).not.toMatch(/^Custom::AWSCDK-EKS-/);
  }
});

/**
 * 目的: adminPrincipalArn で指定した人が、kubectl でクラスターを操作できることを守る。
 * 期待値: PrincipalArn が ADMIN_ARN の access entry があり、AmazonEKSClusterAdminPolicy がクラスター全体（AccessScope の Type が 'cluster'）に付いている。
 * 理由: CDK ではクラスターを CloudFormation の実行ロールが作るため、自動で管理者になるのはそのロールで、デプロイした人ではない。
 *   また、k8s リポジトリのマニフェストは Namespace も作るため、特定の Namespace ではなくクラスター全体の権限が必要。
 * 確認方法: PolicyArn はパーティションを埋め込むため Fn::Join になる。そのため JSON の文字列にしてポリシー名を探す。
 */
test('指定した ARN にクラスター管理者の権限を付ける', () => {
  const { template } = synth();
  const entries = template.findResources('AWS::EKS::AccessEntry', {
    Properties: { PrincipalArn: ADMIN_ARN },
  });
  const entry = Object.values(entries)[0];
  expect(entry).toBeDefined();
  expect(JSON.stringify(entry.Properties.AccessPolicies)).toContain('AmazonEKSClusterAdminPolicy');
  expect(entry.Properties.AccessPolicies[0].AccessScope).toEqual({ Type: 'cluster' });
});

/**
 * 目的: adminPrincipalArn を指定し忘れたことに、デプロイ前に気付けるようにする。
 * 期待値: adminPrincipalArn を渡さずに合成すると、'adminPrincipalArn' を含む警告が出る。
 * 理由: 指定しなくてもデプロイは成功するが、そのままでは kubectl でクラスターを操作できない。デプロイに約20分かかるため、合成の時点で知らせる。
 */
test('adminPrincipalArn がないときは警告を出す', () => {
  const { stack } = synth({ adminPrincipalArn: undefined });
  Annotations.fromStack(stack).hasWarning('*', Match.stringLikeRegexp('adminPrincipalArn'));
});

/**
 * 目的: Pod 用の IAM ロールが、Pod Identity から引き受けられ、かつ何の権限も持たないことを守る。
 * 期待値: 信頼ポリシーの Principal が pods.eks.amazonaws.com で、Action が sts:AssumeRole と sts:TagSession。
 *   ManagedPolicyArns と Policies がなく、どの AWS::IAM::Policy にもこのロールが含まれない。
 * 理由: このロールは、Pod Identity の認証情報がサンドボックスの中から使えるかを確かめるためだけにある。
 *   権限がなければ、サンドボックスで試すコードが認証情報を使えても AWS のリソースは操作できない。
 *   Pod Identity はセッションタグを付けるため、sts:TagSession も必要。
 * 確認方法: CDK のインラインポリシーはロールとは別の AWS::IAM::Policy として作られるため、その Roles にロールの論理 ID がないことも確かめる。
 */
test('Pod 用の IAM ロールには権限を何も付けず、Pod Identity から引き受けられるようにする', () => {
  const { template } = synth();
  template.hasResourceProperties('AWS::IAM::Role', {
    Description: Match.stringLikeRegexp('Nitro Sandboxes demo'),
    AssumeRolePolicyDocument: {
      Statement: [
        Match.objectLike({
          Action: ['sts:AssumeRole', 'sts:TagSession'],
          Principal: { Service: 'pods.eks.amazonaws.com' },
        }),
      ],
    },
    ManagedPolicyArns: Match.absent(),
    Policies: Match.absent(),
  });

  const policies = template.findResources('AWS::IAM::Policy');
  const roles = template.findResources('AWS::IAM::Role', {
    Properties: { Description: Match.stringLikeRegexp('Nitro Sandboxes demo') },
  });
  const podRoleId = Object.keys(roles)[0];
  for (const policy of Object.values(policies)) {
    expect(JSON.stringify(policy.Properties.Roles ?? [])).not.toContain(podRoleId);
  }
});

/**
 * 目的: Pod Identity の関連付けが、k8s リポジトリで作る ServiceAccount を指していることを守る。
 * 期待値: Namespace が 'nitro-demo'、ServiceAccount が 'demo-sa'。
 * 理由: 名前がずれても、関連付けも ServiceAccount もエラーにならずに作られ、Pod に認証情報が渡らないだけになるため。
 * 確認方法: 定数の値も直接確かめる。定数を変えるとテンプレートのテストは通ったまま k8s リポジトリとずれるため。
 * 関連: aws-nitro-sandboxes-k8s の base/namespace.yaml と base/serviceaccount.yaml。
 */
test('記事と同じ Namespace と ServiceAccount に Pod Identity を関連付ける', () => {
  const { template } = synth();
  template.hasResourceProperties('AWS::EKS::PodIdentityAssociation', {
    Namespace: DEMO_NAMESPACE,
    ServiceAccount: DEMO_SERVICE_ACCOUNT,
  });
  expect(DEMO_NAMESPACE).toBe('nitro-demo');
  expect(DEMO_SERVICE_ACCOUNT).toBe('demo-sa');
});

/**
 * 目的: allowedCidrs を指定すると、Kubernetes API のパブリックエンドポイントに接続できる送信元を絞れることを守る。
 * 期待値: パブリックとプライベートの両方のエンドポイントが有効で、PublicAccessCidrs が指定した ['203.0.113.10/32'] だけになる。
 * 理由: 既定ではすべてのアドレスから接続できるため、利用者が自分の IP アドレスだけに絞れるようにする。
 *   接続元を絞っても VPC 内の Auto Mode のノードがコントロールプレーンに接続できるように、プライベートエンドポイントも有効にする。
 * 確認方法: 203.0.113.10/32 はドキュメント用に予約されたアドレス（TEST-NET-3）。
 */
test('allowedCidrs を指定するとパブリックエンドポイントの接続元を絞る', () => {
  const { template } = synth({ allowedCidrs: ['203.0.113.10/32'] });
  template.hasResourceProperties('AWS::EKS::Cluster', {
    ResourcesVpcConfig: Match.objectLike({
      EndpointPublicAccess: true,
      EndpointPrivateAccess: true,
      PublicAccessCidrs: ['203.0.113.10/32'],
    }),
  });
});

/**
 * 目的: 検証環境のコストを抑える設定を守る。
 * 期待値: AWS::EC2::NatGateway がちょうど1つ。
 * 理由: 既定では AZ ごとに NAT Gateway を作り、2つの AZ では料金が2倍になる。検証用なので1つで足りる。
 * 影響: NAT Gateway のある AZ に障害が起きると、両方のプライベートサブネットから外に出られなくなる。検証用なので許容する。
 */
test('NAT Gateway は1つだけ作る', () => {
  const { template } = synth();
  template.resourceCountIs('AWS::EC2::NatGateway', 1);
});
