import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Enable standalone output for Lambda deployment
  output: "standalone",
  outputFileTracingIncludes: {
    "/og": ["./assets/og/OFL.txt"],
    "/og/watch": ["./assets/og/OFL.txt"],
  },
  rewrites() {
    // @で始まるフォルダーは並列ルートになる。内部経路への直接アクセスだけ先に404へ送る。
    return {
      beforeFiles: [{ source: "/profile/:username", destination: "/404" }],
      afterFiles: [{ source: "/@:username([a-zA-Z0-9_-]+)", destination: "/profile/:username" }],
      fallback: [],
    };
  },
  // webpackが任意依存の未導入を空モジュールに変えると、withAuthが匿名リクエストを処理できない。
  serverExternalPackages: ["@aws-cdk-blocks/core"],
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;
