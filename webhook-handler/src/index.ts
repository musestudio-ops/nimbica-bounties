import { createWebhookServer, configFromEnv } from "./server.js";

export { verifyGitHubSignature, signPayload } from "./verify.js";
export { decideDeploy } from "./filter.js";
export type { FilterConfig, DeployDecision } from "./filter.js";
export { triggerDeploy } from "./deploy.js";
export type { DeployConfig, DeployResult } from "./deploy.js";
export { createWebhookServer, configFromEnv } from "./server.js";
export type { HandlerConfig } from "./server.js";

// Run as a service when executed directly: `npm start`
const isMain = process.argv[1]?.endsWith("index.ts") || process.argv[1]?.endsWith("index.js");
if (isMain) {
  const config = configFromEnv();
  const server = createWebhookServer(config);
  server.listen(config.port, () => {
    console.log(`nimbica-github-webhook-handler listening on :${config.port} (POST /webhooks/github)`);
  });
}
