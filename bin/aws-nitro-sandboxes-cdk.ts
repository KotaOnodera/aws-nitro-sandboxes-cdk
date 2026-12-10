#!/usr/bin/env node
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib/core';
import { CONFIG_PATH, loadConfig } from '../lib/config';
import { AwsNitroSandboxesCdkStack } from '../lib/aws-nitro-sandboxes-cdk-stack';

const app = new cdk.App();

// デプロイする人ごとに変わる値は config/config.ts に書く（config/config.example.ts をコピーして作る）
const config = loadConfig(path.resolve(__dirname, '..', CONFIG_PATH));

new AwsNitroSandboxesCdkStack(app, 'NitroSandboxesDemoStack', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: config.region,
  },
  clusterName: config.clusterName,
  adminPrincipalArn: config.adminPrincipalArn,
  allowedCidrs: config.allowedCidrs,
});
