import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { verifyGitHubSignature } from "./verify.js";
import { decideDeploy, type FilterConfig } from "./filter.js";
import { triggerDeploy, type DeployConfig, type DeployResult } from "./deploy.js";

export interface HandlerConfig {
  webhookSecret: string;
  deploy: DeployConfig;
  filter?: FilterConfig;
  /** Max request body bytes. Default 1 MiB (GitHub payloads are far smaller). */
  maxBodyBytes?: number;
  /** Injectable deploy trigger for tests. */
  deployFn?: typeof triggerDeploy;
  log?: (line: string) => void;
}

function send(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(text);
}

async function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += buf.length;
    if (total > maxBytes) throw new Error("body_too_large");
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/**
 * HTTP handler: POST /webhooks/github, GET /health.
 * Flow: read raw body -> verify HMAC -> parse JSON -> decide -> trigger deploy.
 * Responds 202 when a deploy was triggered, 200 when intentionally skipped,
 * 401 on bad signature, 400 on malformed payload, 502 when the deploy hook fails.
 */
export function createWebhookServer(config: HandlerConfig): Server {
  const deployFn = config.deployFn ?? triggerDeploy;
  const log = config.log ?? (() => {});
  const maxBodyBytes = config.maxBodyBytes ?? 1024 * 1024;

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (req.method === "GET" && url.pathname === "/health") {
      return send(res, 200, { ok: true, service: "nimbica-github-webhook-handler" });
    }
    if (req.method !== "POST" || url.pathname !== "/webhooks/github") {
      return send(res, 404, { ok: false, error: "not_found" });
    }

    let raw: Buffer;
    try {
      raw = await readRawBody(req, maxBodyBytes);
    } catch {
      return send(res, 413, { ok: false, error: "body_too_large" });
    }

    const signature = req.headers["x-hub-signature-256"];
    if (!verifyGitHubSignature(config.webhookSecret, raw, typeof signature === "string" ? signature : undefined)) {
      log("rejected delivery: bad signature");
      return send(res, 401, { ok: false, error: "bad_signature" });
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    } catch {
      return send(res, 400, { ok: false, error: "invalid_json" });
    }

    const event = typeof req.headers["x-github-event"] === "string" ? req.headers["x-github-event"] : "";
    const delivery = typeof req.headers["x-github-delivery"] === "string" ? req.headers["x-github-delivery"] : undefined;
    const decision = decideDeploy(event, payload, config.filter);
    log(`delivery ${delivery ?? "-"} event=${event} trigger=${decision.trigger} (${decision.reason})`);

    if (!decision.trigger) {
      return send(res, 200, { ok: true, triggered: false, reason: decision.reason });
    }

    let result: DeployResult;
    try {
      result = await deployFn(config.deploy, decision, delivery);
    } catch (err) {
      log(`deploy trigger threw: ${err instanceof Error ? err.message : String(err)}`);
      return send(res, 502, { ok: false, error: "deploy_hook_error" });
    }
    if (!result.ok) {
      log(`deploy hook failed: status=${result.status} attempts=${result.attempts}`);
      return send(res, 502, { ok: false, error: "deploy_hook_failed", status: result.status, attempts: result.attempts });
    }
    return send(res, 202, { ok: true, triggered: true, reason: decision.reason, deployStatus: result.status, attempts: result.attempts });
  });
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): HandlerConfig & { port: number } {
  const webhookSecret = env.GITHUB_WEBHOOK_SECRET ?? "";
  const hookUrl = env.DEPLOY_HOOK_URL ?? "";
  if (!webhookSecret) throw new Error("GITHUB_WEBHOOK_SECRET is required");
  if (!hookUrl) throw new Error("DEPLOY_HOOK_URL is required");
  return {
    port: Number(env.PORT ?? 8787),
    webhookSecret,
    deploy: { hookUrl, hookToken: env.DEPLOY_HOOK_TOKEN || undefined },
    filter: {
      events: env.DEPLOY_EVENTS ? env.DEPLOY_EVENTS.split(",").map((s) => s.trim()) : undefined,
      branches: env.DEPLOY_BRANCHES ? env.DEPLOY_BRANCHES.split(",").map((s) => s.trim()) : undefined,
      workflowSuccessOnly: env.DEPLOY_WORKFLOW_SUCCESS_ONLY !== "false",
    },
    log: (line) => console.log(`[webhook] ${line}`),
  };
}
