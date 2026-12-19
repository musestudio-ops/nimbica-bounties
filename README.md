# Nimbica Developer Bounties — Muse Studio submissions

Three submissions for the [Nimbica Developer Bounties Program](https://www.nimbica.com/developer-bounties-program), built to the published bounty specs. MIT licensed, zero runtime dependencies, full test coverage.

| Bounty | Reward (as published) | Submission |
|---|---|---|
| **b5** — Build Webhook Event Handler for GitHub Actions | $650 USD | [`webhook-handler/`](./webhook-handler/) |
| **b1** — Build Next.js / Remix Edge Cache Purge Integration | $1,200 USD | [`edge-cache-purge/`](./edge-cache-purge/) |
| **b4** — Write Comprehensive Edge Worker API Reference | $350 USD | [`docs/`](./docs/) |

## b5 · GitHub webhook handler (`webhook-handler/`)

A customizable webhook integration that triggers deployment builds on GitHub repository pushes:

- **HMAC-SHA256 verification** (`X-Hub-Signature-256`, timing-safe compare) on the raw body
- **Deploy decision rules**: `push` (branch allowlist, docs-only skip), `workflow_run` (completed + success), `pull_request` (merged only), `ping` handling
- **Deploy trigger**: POSTs a structured summary to any deploy hook (CI/hosting), retries 5xx/network errors with exponential backoff, never retries 4xx
- **HTTP service**: `POST /webhooks/github`, `GET /health`; 202 triggered / 200 skipped / 401 bad signature / 502 hook failure
- GitHub Actions pairing example: [`webhook-handler/examples/github-actions-deploy.yml`](./webhook-handler/examples/github-actions-deploy.yml)

```bash
npm install
npm test
GITHUB_WEBHOOK_SECRET=... DEPLOY_HOOK_URL=https://... npm run start:webhook
```

Config via env: `GITHUB_WEBHOOK_SECRET`, `DEPLOY_HOOK_URL`, `DEPLOY_HOOK_TOKEN`, `DEPLOY_EVENTS`, `DEPLOY_BRANCHES`, `DEPLOY_WORKFLOW_SUCCESS_ONLY`, `PORT`.

## b1 · Edge cache purge integration (`edge-cache-purge/`)

Automated edge cache purge on CMS publish events, for Next.js / Remix sites:

- **`PurgeClient`**: batched path/tag purges against a configurable purge API (`/v1/cache/purge/paths|tags`), dedupe, 5xx retry with backoff, per-batch failure reporting
- **CMS mapper**: WordPress, Strapi, and generic publish payloads → purge paths + tags (post, type archive, categories, home)
- **Publish handler**: shared-secret auth (timing-safe), map → purge; unmapped payloads skip safely (never purge-all by accident)
- **Next.js example**: [`edge-cache-purge/examples/nextjs/route.ts`](./edge-cache-purge/examples/nextjs/route.ts) purges the edge *and* calls `revalidatePath`/`revalidateTag` in one request; the handler core is framework-agnostic, so Remix actions wrap it the same way

## b4 · Edge Worker API Reference (`docs/`)

- [`docs/edge-worker-api-reference.md`](./docs/edge-worker-api-reference.md) — complete reference for edge worker request/response transformers: concepts, auth scopes, request/response objects and patches, cache controls, error envelope, limits, TypeScript SDK, and worked examples (tracking-param stripping, security headers, A/B testing, maintenance mode)
- [`docs/edge-worker-openapi.yaml`](./docs/edge-worker-openapi.yaml) — OpenAPI 3.1 contract for every endpoint in the reference

## Verify

```bash
npm install
npm test        # 9 tests: signatures, deploy rules, retries, server e2e, mapper, purge client, handler auth
npm run typecheck
```

## Notes for reviewers

- The purge API base URL and webhook endpoints are configurable; defaults follow the reference in `docs/`. Point `PURGE_API_URL` / client `baseUrl` at the production API during review.
- No secrets are committed; all credentials come from environment variables.
- AI assistance disclosure: this code was produced by Muse Studio with AI assistance and verified by the test suites above; happy to walk through any design decision.
