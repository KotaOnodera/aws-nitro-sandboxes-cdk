import * as cdk from 'aws-cdk-lib/core';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as eks from 'aws-cdk-lib/aws-eks-v2';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';

/** 検証用の Pod を置く Namespace（記事の pods.yaml と同じ名前） */
export const DEMO_NAMESPACE = 'nitro-demo';
/** 検証用の Pod が使う ServiceAccount（記事の pods.yaml と同じ名前） */
export const DEMO_SERVICE_ACCOUNT = 'demo-sa';

export interface AwsNitroSandboxesCdkStackProps extends cdk.StackProps {
  /** EKS クラスターの名前 */
  readonly clusterName: string;
  /**
   * クラスター管理者の権限を付ける IAM ロールまたはユーザーの ARN。
   * kubectl を実行する人の ARN を指定する。
   * 指定しない場合、デプロイした人を含め、kubectl でクラスターを操作できない。
   */
  readonly adminPrincipalArn?: string;
  /**
   * Kubernetes API のパブリックエンドポイントに接続できる CIDR。
   * 指定しない場合、すべてのアドレスから接続できる。
   */
  readonly allowedCidrs?: string[];
}

/**
 * AWS Nitro Sandboxes を試すための検証環境。
 *
 * - VPC（2つの AZ、NAT Gateway は1つ）
 * - EKS Auto Mode のクラスター（Kubernetes 1.37）
 * - 権限を何も付けない Pod 用の IAM ロールと、Pod Identity の関連付け
 *
 * Namespace・ServiceAccount・Pod などの Kubernetes のリソースは作らない。
 * aws-nitro-sandboxes-k8s のマニフェストを Kustomize で適用して作成する。
 */
export class AwsNitroSandboxesCdkStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: AwsNitroSandboxesCdkStackProps) {
    super(scope, id, props);

    const vpc = new ec2.Vpc(this, 'Vpc', {
      ipAddresses: ec2.IpAddresses.cidr('10.0.0.0/16'),
      maxAzs: 2,
      // 検証用なので、コストを抑えるため NAT Gateway は1つにする
      natGateways: 1,
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'private', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 20 },
      ],
    });

    const endpointAccess = props.allowedCidrs && props.allowedCidrs.length > 0
      ? eks.EndpointAccess.PUBLIC_AND_PRIVATE.onlyFrom(...props.allowedCidrs)
      : eks.EndpointAccess.PUBLIC_AND_PRIVATE;

    const cluster = new eks.Cluster(this, 'Cluster', {
      clusterName: props.clusterName,
      // Nitro Sandboxes には Kubernetes 1.36 以上が必要
      version: eks.KubernetesVersion.V1_37,
      // Auto Mode のクラスターには isolated-sandbox と confidential-sandbox の RuntimeClass が最初から入っている
      defaultCapacityType: eks.DefaultCapacityType.AUTOMODE,
      compute: {
        nodePools: ['system', 'general-purpose'],
      },
      vpc,
      // コントロールプレーンの ENI と Auto Mode のノードをプライベートサブネットに置く
      vpcSubnets: [{ subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS }],
      endpointAccess,
    });

    // クラスターを作るのは CloudFormation の実行ロール（cdk bootstrap で作られる）なので、自動で管理者になるのはそのロール。
    // aws login でデプロイした人には権限が付かないため、access entry で明示的に付ける
    if (props.adminPrincipalArn) {
      cluster.grantAccess('AdminAccess', props.adminPrincipalArn, [
        eks.AccessPolicy.fromAccessPolicyName('AmazonEKSClusterAdminPolicy', {
          accessScopeType: eks.AccessScopeType.CLUSTER,
        }),
      ]);
    } else {
      cdk.Annotations.of(this).addWarningV2(
        'nitro-sandboxes:no-admin',
        'adminPrincipalArn が指定されていないため、kubectl でクラスターを操作できません。config/config.ts に指定してください。',
      );
    }

    // Pod 用の IAM ロール。検証で「Pod Identity の認証情報がサンドボックスの中から使えるか」を見るためのもので、権限は何も付けない
    const podRole = new iam.Role(this, 'DemoPodRole', {
      description: 'Pod role for the Nitro Sandboxes demo. It has no permissions on purpose.',
      assumedBy: new iam.SessionTagsPrincipal(new iam.ServicePrincipal('pods.eks.amazonaws.com')),
    });

    // ServiceAccount がまだなくても関連付けは作れる。ServiceAccount は記事の pods.yaml で作る
    new eks.CfnPodIdentityAssociation(this, 'DemoPodIdentityAssociation', {
      clusterName: cluster.clusterName,
      namespace: DEMO_NAMESPACE,
      serviceAccount: DEMO_SERVICE_ACCOUNT,
      roleArn: podRole.roleArn,
    });

    new cdk.CfnOutput(this, 'ClusterName', { value: cluster.clusterName });
    new cdk.CfnOutput(this, 'UpdateKubeconfigCommand', {
      value: `aws eks update-kubeconfig --region ${this.region} --name ${cluster.clusterName}`,
    });
    new cdk.CfnOutput(this, 'DemoPodRoleArn', { value: podRole.roleArn });
  }
}
