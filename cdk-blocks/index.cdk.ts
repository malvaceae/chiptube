import * as cdk from "aws-cdk-lib";

import { Scope, Hosting, HostingPresets, BlocksStack, BlocksPresets } from "aws-cdk-blocks/cdk";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { getStackName } from "aws-cdk-blocks/scripts";

const __dirname = dirname(fileURLToPath(import.meta.url));

const app = new cdk.App();

const sandboxMode = app.node.tryGetContext("sandboxMode") === "true";
// `npm run sandbox:preview` also sets previewMode: a sandbox with hosting in preview shape.
const previewMode = app.node.tryGetContext("previewMode") === "true";
const projectRoot = app.node.tryGetContext("projectRoot") || process.cwd();

const stackName = getStackName({ sandbox: sandboxMode, projectRoot });
const defaults = sandboxMode
  ? previewMode
    ? {
        ...BlocksPresets.sandbox,
        // preview環境ではstubIdp画面がバックエンドAPI GatewayのオリジンからPOSTするため許可する
        allowedOrigins: [
          ...BlocksPresets.sandbox.allowedOrigins,
          "https://[a-z0-9]+\\.execute-api\\.[a-z0-9-]+\\.amazonaws\\.com",
        ],
      }
    : BlocksPresets.sandbox
  : BlocksPresets.production;

export const blocksStack = await BlocksStack.create(app, stackName, {
  backendHandlerPath: join(__dirname, "index.handler.ts"),
  backendCDKPath: join(__dirname, "index.ts"),
  defaults,
});

if (!sandboxMode) {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  if (!clientId) throw new Error("GOOGLE_OAUTH_CLIENT_ID is required in production");
  const backend = blocksStack.node.findChild("chiptube");
  if (!(backend instanceof Scope)) throw new Error("Missing backend scope");
  backend.defaultCompute.setEnv("GOOGLE_OAUTH_CLIENT_ID", clientId);
}

// Add Next.js SSR hosting when deploying, and to a preview sandbox in preview
// shape (served by API Gateway, no CloudFront). A plain sandbox is backend-only.
if (!sandboxMode || previewMode) {
  new Hosting(blocksStack, "Hosting", {
    ...(previewMode ? HostingPresets.preview : HostingPresets.production),
    root: join(__dirname, ".."),
    buildCommand: "npm run build",
    framework: "nextjs",
    environment: previewMode ? { CHIPTUBE_PREVIEW: "1" } : undefined,
    api: blocksStack,
    compute: {
      memorySize: 1024,
      timeout: 30,
    },
  });
}
