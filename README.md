# aws-nitro-sandboxes-cdk

AWS Nitro Sandboxes を EKS で試すための検証環境を、AWS CDK（TypeScript）で作成します。

Zenn の記事「クラウドでもマシンを分割してセキュアにコードを試す」で使う環境です。

## 作成するリソース

| リソース | 内容 |
| --- | --- |
| VPC | 2つの AZ に、パブリックサブネットとプライベートサブネットを1つずつ。NAT Gateway は1つ |
| EKS クラスター | EKS Auto Mode、Kubernetes 1.37。ノードはプライベートサブネットに置く |
| アクセスエントリー | 指定した IAM ロールまたはユーザーに `AmazonEKSClusterAdminPolicy` を付ける |
| Pod 用の IAM ロール | 権限は何も付けない。Pod Identity から引き受けられるようにする |
| Pod Identity の関連付け | Namespace `nitro-demo` の ServiceAccount `demo-sa` に、Pod 用の IAM ロールを関連付ける |

Namespace・ServiceAccount・Pod などの Kubernetes のリソースは、このリポジトリでは作りません。[aws-nitro-sandboxes-k8s](https://github.com/KotaOnodera/aws-nitro-sandboxes-k8s) のマニフェストを Kustomize で適用して作成します。

Auto Mode のクラスターには、`isolated-sandbox` と `confidential-sandbox` の RuntimeClass が最初から入っています。Nitro Sandboxes を使うための追加の設定はありません。

## 前提条件

この手順では、東京リージョン（`ap-northeast-1`）にデプロイします。

- 有料プランの AWS アカウント。無料プランでは EKS Auto Mode が EC2 インスタンスを起動できず、Pod が Pending のままになります。このとき NodeClaim の状態に `FreeTierIneligible` と表示されます
- Node.js 22 以上
- AWS CLI 2.32.0 以上（`aws login` を使うため）

## 使い方

### 1. 依存パッケージをインストールする

```bash
npm install
```

### 2. AWS にログインする

`aws login` を実行すると、ブラウザが開きます。マネジメントコンソールにサインインすると、その権限の一時的な認証情報を AWS CLI と CDK で使えるようになります。

```bash
aws login
```

既定以外のプロファイルにログインした場合（`aws login --profile <プロファイル名>`）は、以降のコマンドでもそのプロファイルを使うように、環境変数を設定します。

```bash
export AWS_PROFILE=<プロファイル名>
```

### 3. 設定ファイルを作成する

デプロイする人ごとに変わる値は、TypeScript のファイル `config/config.ts` に定義します。テンプレートをコピーして作成します。`config/config.ts` は `.gitignore` でコミット対象外にしています。

```bash
cp config/config.example.ts config/config.ts
```

| 項目 | 必須 | テンプレートの値 | 内容 |
| --- | --- | --- | --- |
| `region` | ○ | `ap-northeast-1` | デプロイ先のリージョン |
| `clusterName` | ○ | `nitro-sandboxes-demo` | EKS クラスターの名前 |
| `adminPrincipalArn` | ○ | `arn:aws:iam::123456789012:role/Admin` | クラスター管理者の権限を付ける IAM ロールまたはユーザーの ARN |
| `allowedCidrs` | ○ | `['203.0.113.10/32']` | Kubernetes API のパブリックエンドポイントに接続できる CIDR。`[]` にすると、すべてのアドレスから接続できます |

#### adminPrincipalArn：kubectl を実行する人の ARN

CDK では、クラスターを作るのは CloudFormation の実行ロール（`cdk bootstrap` で作られるロール）です。自動でクラスターの管理者になるのはこのロールで、`aws login` でデプロイした人ではありません。そのため、`kubectl` を実行する人の ARN を指定して、管理者の権限を付けます。

```bash
aws sts get-caller-identity --query Arn --output text
```

IAM ユーザーでログインした場合は、`arn:aws:iam::<アカウントID>:user/<ユーザー名>` が表示されます。この ARN をそのまま指定します。

ロールでログインした場合は `arn:aws:sts::<アカウントID>:assumed-role/<ロール名>/<セッション名>` の形で表示されます。これはセッションの ARN なので、次のコマンドで IAM ロールの ARN を調べて指定します。ロールにパスがある場合（`role/managed/<ロール名>` など）も、表示された ARN をそのまま指定します。

```bash
aws iam get-role --role-name <ロール名> --query Role.Arn --output text
```

#### allowedCidrs：kubectl を実行する場所のグローバル IP アドレス

パブリックエンドポイントから見える接続元は、ルーターのグローバル IP アドレスです。LAN の CIDR（`192.168.0.0/24` など）を指定しても接続できないため、プライベートアドレスは指定できないようにしています。次のコマンドで調べたアドレスを `/32` で指定します。

```bash
curl https://checkip.amazonaws.com
```

グローバル IP アドレスが変わると `kubectl` で接続できなくなります。その場合は `allowedCidrs` を直して、もう一度デプロイします。

### 4. CDK の bootstrap を実行する

デプロイ先のアカウントとリージョンで初めて CDK を使う場合は、`cdk bootstrap` を実行します。CDK がデプロイに使う S3 バケットや IAM ロールが作られます。アカウントとリージョンの組み合わせごとに1回だけ必要です。

```bash
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
npx cdk bootstrap "aws://${ACCOUNT_ID}/ap-northeast-1"
```

別のリージョンにデプロイする場合は、設定ファイルの `region` とこのコマンドのリージョンを揃えます。

### 5. デプロイする

```bash
npx cdk deploy
```

設定ファイルの値が正しくない場合は、デプロイの前にエラーで止まります。デプロイには20分ほどかかります。

### 6. kubectl でクラスターに接続する

デプロイの出力 `UpdateKubeconfigCommand` のコマンドを実行します。

```bash
aws eks update-kubeconfig --region ap-northeast-1 --name nitro-sandboxes-demo
kubectl get runtimeclass
```

`isolated-sandbox` と `confidential-sandbox` が表示されれば準備完了です。ここからは [aws-nitro-sandboxes-k8s](https://github.com/KotaOnodera/aws-nitro-sandboxes-k8s) の手順に進みます。

## 後片付け

Kubernetes のリソースを消してから、スタックを削除します。

```bash
kubectl delete namespace nitro-demo
npx cdk destroy
```

## 料金

Nitro Sandboxes 自体に追加料金はかかりません。次のリソースの利用料金には、対象となる AWS Free Tier の無料利用枠やクレジットが適用されます。検証が終わったらリソースを削除してください。[AWS Free Tier の仕組み](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier.html)

- EKS のコントロールプレーン
- EKS Auto Mode の管理料金と、Auto Mode が起動する EC2 インスタンス
- NAT Gateway

## 開発

```bash
npm run build   # 型チェック
npm test        # 単体テスト
npx cdk synth   # CloudFormation テンプレートを生成
```

`npx cdk synth` も `config/config.ts` を読み込みます。単体テストは設定ファイルがなくても実行できます。
