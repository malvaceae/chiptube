import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Enable standalone output for Lambda deployment
  output: "standalone",
  // webpackが任意依存の未導入を空モジュールに変えると、withAuthが匿名リクエストを処理できない。
  serverExternalPackages: ["@aws-cdk-blocks/core"],
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;
