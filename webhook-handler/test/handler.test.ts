import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyGitHubSignature, signPayload } from "../src/verify.js";
import { decideDeploy } from "../src/filter.js";
import { triggerDeploy } from "../src/deploy.js";
import { createWebhookServer } from "../src/server.js";

const SECRET = "test-webhook-secret";

test("signature verification accepts valid and rejects tampered payloads", () => {
  const body = Buffer.from(JSON.stringify({ zen: "Keep it logically awesome." }));
  const sig = signPayload(SECRET, body);
  assert.equal(verifyGitHubSignature(SECRET, body, sig), true);
  assert.equal(verifyGitHubSignature(SECRET, Buffer.from("{}"), sig), false);
  assert.equal(verifyGitHubSignature("wrong-secret", body, sig), false);
  assert.equal(verifyGitHubSignature(SECRET, body, undefined), false);
  assert.equal(verifyGitHubSignature(SECRET, body, "sha256=deadbeef"), false);
});

test("push to main triggers; other branches and docs-only pushes skip", () => {
  const base = {
    ref: "refs/heads/main",
    after: "abc123",
    repository: { full_name: "acme/site" },
    sender: { login: "dev" },
    commits: [{ added: ["src/app.ts"], modified: [], removed: [] }],
  };
  assert.equal(decideDeploy("push", base).trigger, true);
  assert.equal(decideDeploy("push", { ...base, ref: "refs/heads/feature-x" }).trigger, false);
  const docsOnly = { ...base, commits: [{ added: [], modified: ["docs/readme.md"], removed: [] }] };
  assert.equal(decideDeploy("push", docsOnly).trigger, false);
  assert.equal(decideDeploy("ping", {}).trigger, false);
  assert.equal(decideDeploy("issues", base).trigger, false);
});

test("workflow_run requires completed + success by default", () => {
  const payload = {
    action: "completed",
    workflow_run: { conclusion: "success", head_branch: "main", head_sha: "def456" },
    repository: { full_name: "acme/site" },
    sender: { login: "dev" },
  };
  assert.equal(decideDeploy("workflow_run", payload).trigger, true);
  const failed = { ...payload, workflow_run: { ...payload.workflow_run, conclusion: "failure" } };
  assert.equal(decideDeploy("workflow_run", failed).trigger, false);
  assert.equal(decideDeploy("workflow_run", failed, { workflowSuccessOnly: false }).trigger, true);
});

test("deploy trigger retries 5xx and stops on 4xx", async () => {
  const decision = decideDeploy("push", {
    ref: "refs/heads/main",
    after: "abc",
    repository: { full_name: "acme/site" },
    sender: { login: "dev" },
    commits: [{ added: ["a.ts"], modified: [], removed: [] }],
  });
  let calls = 0;
  const flaky = (async () => {
    calls++;
    return calls < 3 ? new Response("err", { status: 503 }) : new Response("ok", { status: 200 });
  }) as typeof fetch;
  const ok = await triggerDeploy(
    { hookUrl: "https://deploy.example/hook", fetchFn: flaky, sleepFn: async () => {} },
    decision,
    "delivery-1",
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.attempts, 3);

  let calls4xx = 0;
  const bad = (async () => {
    calls4xx++;
    return new Response("nope", { status: 400 });
  }) as typeof fetch;
  const no = await triggerDeploy(
    { hookUrl: "https://deploy.example/hook", fetchFn: bad, sleepFn: async () => {} },
    decision,
  );
  assert.equal(no.ok, false);
  assert.equal(calls4xx, 1);
});

test("server end-to-end: signed push triggers deploy, bad signature is 401", async () => {
  let deployCalls = 0;
  const server = createWebhookServer({
    webhookSecret: SECRET,
    deploy: { hookUrl: "https://deploy.example/hook" },
    deployFn: async () => {
      deployCalls++;
      return { ok: true, status: 200, attempts: 1, body: "ok" };
    },
  });
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  try {
    const payload = JSON.stringify({
      ref: "refs/heads/main",
      after: "abc123",
      repository: { full_name: "acme/site" },
      sender: { login: "dev" },
      commits: [{ added: ["src/app.ts"], modified: [], removed: [] }],
    });
    const good = await fetch(`http://127.0.0.1:${port}/webhooks/github`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "push",
        "x-github-delivery": "d-1",
        "x-hub-signature-256": signPayload(SECRET, Buffer.from(payload)),
      },
      body: payload,
    });
    assert.equal(good.status, 202);
    assert.equal(deployCalls, 1);

    const badRes = await fetch(`http://127.0.0.1:${port}/webhooks/github`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-github-event": "push", "x-hub-signature-256": "sha256=00" },
      body: payload,
    });
    assert.equal(badRes.status, 401);
    assert.equal(deployCalls, 1);

    const health = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(health.status, 200);
  } finally {
    server.close();
  }
});
