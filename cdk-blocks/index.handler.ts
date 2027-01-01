import { createLambdaHandler } from "aws-cdk-blocks/lambda-handler";

const dispatch = createLambdaHandler(() => import("./index.js"));

// BlocksContextにはHTTPメソッドがないため、Lambdaでも開発サーバーと同じくRPCをPOSTに限る。
export const handler: typeof dispatch = async (event, context) => {
  const method = event.httpMethod || event.requestContext?.http?.method;
  const path = event.path || event.requestContext?.http?.path;
  if (method !== "POST" && method !== "OPTIONS" && /^\/(cdk|aws)-blocks\/api(\/|$)/.test(path))
    return { statusCode: 405, headers: { Allow: "POST, OPTIONS" }, body: "" };
  return dispatch(event, context);
};
