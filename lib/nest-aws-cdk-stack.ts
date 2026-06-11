import * as path from "node:path";

import * as cdk from "aws-cdk-lib";
import { aws_apigateway as apigateway } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as lambdaNodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as rds from "aws-cdk-lib/aws-rds";
import { Construct } from "constructs";

export class NestAwsCdkStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const apiProjectRoot = path.join(__dirname, "../../nest-aws-api");
    const lambdaEntry = path.join(apiProjectRoot, "src/lambda.ts");
    const depsLockFilePath = path.join(apiProjectRoot, "package-lock.json");

    const vpc = new ec2.Vpc(this, "NestServiceVpc", {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        {
          cidrMask: 24,
          name: "public",
          subnetType: ec2.SubnetType.PUBLIC,
        },
        {
          cidrMask: 24,
          name: "application",
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
        },
        {
          cidrMask: 24,
          name: "database",
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
        },
      ],
    });

    const lambdaSecurityGroup = new ec2.SecurityGroup(
      this,
      "LambdaSecurityGroup",
      {
        vpc,
        allowAllOutbound: true,
        description: "Security group for the Nest Lambda function.",
      }
    );

    const databaseSecurityGroup = new ec2.SecurityGroup(
      this,
      "DatabaseSecurityGroup",
      {
        vpc,
        allowAllOutbound: false,
        description: "Security group for the PostgreSQL RDS instance.",
      }
    );

    vpc.addInterfaceEndpoint("SecretsManagerEndpoint", {
      service: ec2.InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
      subnets: {
        subnetGroupName: "application",
      },
    });

    databaseSecurityGroup.addIngressRule(
      lambdaSecurityGroup,
      ec2.Port.tcp(5432),
      "Allow the Nest Lambda function to connect to PostgreSQL"
    );

    const database = new rds.DatabaseInstance(this, "NestPostgresDatabase", {
      vpc,
      vpcSubnets: {
        subnetGroupName: "database",
      },
      securityGroups: [databaseSecurityGroup],
      engine: rds.DatabaseInstanceEngine.postgres({
        version: rds.PostgresEngineVersion.VER_16,
      }),
      credentials: rds.Credentials.fromGeneratedSecret("postgres"),
      databaseName: "nestapp",
      instanceType: ec2.InstanceType.of(
        ec2.InstanceClass.BURSTABLE3,
        ec2.InstanceSize.MICRO
      ),
      allocatedStorage: 20,
      maxAllocatedStorage: 100,
      multiAz: false,
      publiclyAccessible: false,
      backupRetention: cdk.Duration.days(1),
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      deletionProtection: false,
      deleteAutomatedBackups: true,
    });

    const lambdaFunction = new lambdaNodejs.NodejsFunction(
      this,
      "LambdaFunction",
      {
        runtime: lambda.Runtime.NODEJS_20_X,
        entry: lambdaEntry,
        handler: "handler",
        depsLockFilePath,
        memorySize: 1024,
        vpc,
        vpcSubnets: {
          subnetGroupName: "application",
        },
        securityGroups: [lambdaSecurityGroup],
        timeout: cdk.Duration.seconds(29),
        bundling: {
          nodeModules: [
            "@codegenie/serverless-express",
            "@aws-sdk/client-secrets-manager",
            "@nestjs/common",
            "@nestjs/config",
            "@nestjs/core",
            "@nestjs/jwt",
            "@nestjs/passport",
            "@nestjs/platform-express",
            "@nestjs/typeorm",
            "express",
            "helmet",
            "passport",
            "passport-http",
            "passport-jwt",
            "passport-local",
            "pg",
            "reflect-metadata",
            "rxjs",
            "sql.js",
            "typeorm",
          ],
          tsconfig: path.join(apiProjectRoot, "tsconfig.json"),
          sourceMap: true,
        },
        environment: {
          NODE_ENV: "production",
          DB_HOST: database.instanceEndpoint.hostname,
          DB_PORT: database.instanceEndpoint.port.toString(),
          DB_NAME: "nestapp",
          DB_SECRET_ARN: database.secret?.secretArn ?? "",
          DB_SYNCHRONIZE: "true",
        },
      }
    );

    database.secret?.grantRead(lambdaFunction);

    const api = new apigateway.RestApi(this, "NestApi", {
      restApiName: "Nest Service",
      description: "This service serves a Nest.js application.",
      deployOptions: {
        stageName: "prod",
      },
    });

    const lambdaIntegration = new apigateway.LambdaIntegration(lambdaFunction);

    api.root.addMethod("ANY", lambdaIntegration);
    api.root.addProxy({
      anyMethod: true,
      defaultIntegration: lambdaIntegration,
    });

    new cdk.CfnOutput(this, "ApiUrl", {
      value: api.url,
      description: "Invoke URL for the Nest API Gateway endpoint.",
    });

    new cdk.CfnOutput(this, "DatabaseEndpoint", {
      value: database.instanceEndpoint.hostname,
      description: "PostgreSQL instance endpoint hostname.",
    });

    new cdk.CfnOutput(this, "DatabaseSecretArn", {
      value: database.secret?.secretArn ?? "",
      description:
        "Secrets Manager ARN for the generated database credentials.",
    });
  }
}
