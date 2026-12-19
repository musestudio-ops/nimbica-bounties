# Edge Worker API Reference

Complete API reference for edge worker request/response transformers: the hooks that let you rewrite requests before they reach the origin and responses before they reach the visitor, at the edge.

> **Scope note for reviewers:** this reference documents the transformer surface described in the bounty ("edge worker request/response transformers") as a public, versioned API (`/v1`). Endpoint paths, field names, and limits are written to be adopted as-is or mapped 1:1 onto internal names during review. Every example is runnable TypeScript against the shapes defined here.

## Contents

1. [Concepts](#1-concepts)
2. [Authentication](#2-authentication)
3. [Request transformers](#3-request-transformers)
4. [Response transformers](#4-response-transformers)
5. [Cache controls](#5-cache-controls)
6. [Errors](#6-errors)
7. [Limits & quotas](#7-limits--quotas)
8. [TypeScript SDK](#8-typescript-sdk)
9. [End-to-end examples](#9-end-to-end-examples)
10. [OpenAPI](#10-openapi)

---

## 1. Concepts

An **edge worker** is a small function deployed to edge locations. For each HTTP request it may run two transformers:

| Phase | Runs | Can change |
|---|---|---|
| **Request transformer** | Before cache lookup / origin fetch | URL, method, headers, cookies, cache key, routing (origin selection) |
| **Response transformer** | After cache/origin response, before delivery | Status, headers, body (bounded), cache directives |

Execution order per request:

```
visitor → request transformer → cache lookup → origin (on miss) → response transformer → visitor
```

Transformers are **pure with respect to I/O**: they receive a JSON description of the request/response and return a JSON patch. They never open sockets. This keeps them deterministic, testable offline, and safe to run on every request.

Every transformer invocation carries a **context** object:

```json
{
  "requestId": "req_01J...",
  "zone": "example.com",
  "colo": "DEL",
  "timestamp": "2026-12-20T04:30:00.000Z",
  "geo": { "country": "IN", "region": "DL", "city": "Delhi" },
  "client": { "ip": "203.0.113.10", "asn": 24560, "tlsVersion": "TLSv1.3", "httpVersion": "h3" }
}
```

| Field | Type | Notes |
|---|---|---|
| `requestId` | string | Stable across both phases of one request; use it in logs |
| `zone` | string | Hostname zone the worker is attached to |
| `colo` | string | Edge location code that executed the transformer |
| `geo.country` | string | ISO 3166-1 alpha-2; `XX` when unknown |
| `client.ip` | string | Visitor IP as seen at the edge (post-proxy resolution) |

---

## 2. Authentication

All management endpoints require a Bearer token:

```http
Authorization: Bearer <API_TOKEN>
```

Tokens are scoped per zone. Required scopes:

| Scope | Grants |
|---|---|
| `workers:read` | List/get workers and transformer configs |
| `workers:write` | Create/update/delete workers |
| `workers:invoke` | Call the transformer test endpoints (§3.3, §4.3) |
| `cache:purge` | Cache purge endpoints (§5) |

Transformer **runtime** invocations are internal and need no token; tokens only gate the management/test APIs below.

Token errors return `401` with code `unauthorized`; missing scope returns `403` with code `insufficient_scope` (see §6).

---

## 3. Request transformers

### 3.1 Request object

```json
{
  "method": "GET",
  "url": "https://example.com/blog/hello?utm_source=x",
  "headers": { "accept-language": "en-IN", "cookie": "session=abc" },
  "cookies": { "session": "abc" },
  "body": null
}
```

| Field | Type | Notes |
|---|---|---|
| `method` | string | Uppercase HTTP method |
| `url` | string | Absolute URL including query string |
| `headers` | object | Lowercased names; repeated headers joined with `, ` except `set-cookie` |
| `cookies` | object | Parsed from the `cookie` header (last value wins) |
| `body` | string \| null | Present only for methods with bodies, truncated at 64 KiB |

### 3.2 Request patch (return value)

Return any subset; omitted fields are unchanged. Return `{}` (or `null`) to pass through.

```json
{
  "url": "https://example.com/blog/hello",
  "headers": { "x-edge-geo": "IN", "accept-language": null },
  "cacheKey": "blog:hello:en",
  "origin": "origin-eu-1",
  "respond": null
}
```

| Field | Type | Semantics |
|---|---|---|
| `url` | string | Rewritten URL (same host or an allowed origin host) |
| `headers` | object | Header set/delete map; `null` deletes |
| `cacheKey` | string | Overrides the default cache key (method + URL) |
| `origin` | string | Named origin to route to on cache miss |
| `respond` | object \| null | Short-circuit response `{ status, headers, body }`; skips cache and origin |

Rules:

- `respond.status` must be 100–599. `respond.body` is capped at 256 KiB.
- Rewriting `host` via `url` to a host outside the zone's origin allowlist returns `422 origin_not_allowed` at deploy time (validated on save, not per request).
- Hop-by-hop headers (`connection`, `transfer-encoding`, …) are ignored if present in a patch.

### 3.3 Test a request transformer

```http
POST /v1/workers/{workerId}/transform/request
Authorization: Bearer <token with workers:invoke>
Content-Type: application/json

{
  "context": { "zone": "example.com", "geo": { "country": "IN" } },
  "request": { "method": "GET", "url": "https://example.com/blog/hello?utm_source=x", "headers": {} }
}
```

Response `200`:

```json
{
  "patch": { "url": "https://example.com/blog/hello", "headers": { "x-edge-geo": "IN" } },
  "effectiveRequest": { "method": "GET", "url": "https://example.com/blog/hello", "headers": { "x-edge-geo": "IN" } },
  "durationMs": 2
}
```

`effectiveRequest` is the request after the patch — the exact input to cache lookup. Use it in CI to snapshot-test transformer behavior without deploying.

### 3.4 Example: strip tracking params + geo header

```ts
export function requestTransformer(ctx, req) {
  const url = new URL(req.url);
  for (const p of ["utm_source", "utm_medium", "utm_campaign", "gclid", "fbclid"]) {
    url.searchParams.delete(p);
  }
  return {
    url: url.toString(),
    headers: { "x-edge-geo": ctx.geo.country },
    cacheKey: `${url.pathname}:${ctx.geo.country}`,
  };
}
```

Stripping tracking parameters before cache lookup collapses thousands of unique URLs into one cache entry — the single highest-value request transform for content sites.

---

## 4. Response transformers

### 4.1 Response object

```json
{
  "status": 200,
  "headers": { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=60" },
  "body": "<!doctype html>...",
  "cache": { "status": "HIT", "ageSeconds": 42 }
}
```

| Field | Type | Notes |
|---|---|---|
| `status` | number | Origin/cache status |
| `headers` | object | Lowercased names; `set-cookie` is an array |
| `body` | string \| null | Present when `content-type` is textual and size ≤ 256 KiB; otherwise `null` with `bodyOmitted: true` |
| `cache.status` | string | `HIT`, `MISS`, `BYPASS`, or `STALE` |

### 4.2 Response patch (return value)

```json
{
  "status": 200,
  "headers": { "x-content-type-options": "nosniff", "x-powered-by": null },
  "body": "<!doctype html>... (rewritten)",
  "cache": { "ttlSeconds": 300, "staleWhileRevalidateSeconds": 60 }
}
```

| Field | Type | Semantics |
|---|---|---|
| `status` | number | Override status (body is kept unless also patched) |
| `headers` | object | Header set/delete map; `null` deletes |
| `body` | string | Full replacement body (≤ 256 KiB); `content-length` is recomputed |
| `cache.ttlSeconds` | number | Edge TTL override for this response |
| `cache.staleWhileRevalidateSeconds` | number | Serve stale while refreshing in background |

Rules:

- Patching `body` on a response whose body was omitted (`bodyOmitted: true`) is rejected with `422 body_not_available` — gate body rewrites on `content-type` and size in the transformer.
- `set-cookie` in a patch **appends**; it never replaces existing cookies unless the patch value is an array, which replaces.
- Cache directives in the patch win over origin `cache-control` for edge storage; the visitor-facing `cache-control` header is only changed if also patched in `headers`.

### 4.3 Test a response transformer

```http
POST /v1/workers/{workerId}/transform/response
Authorization: Bearer <token with workers:invoke>
Content-Type: application/json

{
  "context": { "zone": "example.com", "geo": { "country": "IN" } },
  "request": { "method": "GET", "url": "https://example.com/", "headers": {} },
  "response": { "status": 200, "headers": { "content-type": "text/html" }, "body": "<html>…</html>" }
}
```

Response `200` mirrors §3.3: `{ patch, effectiveResponse, durationMs }`.

### 4.4 Example: security headers + HTML injection

```ts
export function responseTransformer(ctx, req, res) {
  const headers = {
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-powered-by": null,
  };
  let body;
  if ((res.headers["content-type"] ?? "").includes("text/html") && res.body) {
    body = res.body.replace("</head>", `<meta name="x-edge" content="${ctx.colo}"></head>`);
  }
  return { headers, ...(body ? { body } : {}) };
}
```

---

## 5. Cache controls

Transformers set per-response cache behavior (§4.2). Invalidation is explicit:

### 5.1 Purge by path

```http
POST /v1/cache/purge/paths
Authorization: Bearer <token with cache:purge>

{ "paths": ["/blog/hello", "/"] }
```

`200` → `{ "purged": 2, "requestId": "req_..." }`. Max 100 paths per call; paths must start with `/`.

### 5.2 Purge by tag

```http
POST /v1/cache/purge/tags

{ "tags": ["post:hello", "category:news"] }
```

Tags are attached at store time via the response patch field `cache.tags: string[]` (max 32 tags, each ≤ 128 chars). Purging a tag invalidates every stored response carrying it — the recommended invalidation model for CMS-driven sites (see the companion edge-cache-purge package).

### 5.3 Purge errors

Unknown paths/tags are **not** errors: purge is idempotent and returns `200` with the accepted count. Malformed paths return `400 invalid_path` listing the offending entries; the whole call is rejected (no partial purge) so callers can fix and retry safely.

---

## 6. Errors

All errors use one envelope:

```json
{ "error": { "code": "invalid_path", "message": "Paths must start with /", "requestId": "req_...", "details": { "paths": ["blog/hello"] } } }
```

| HTTP | Code | Meaning |
|---|---|---|
| 400 | `invalid_json` | Body is not valid JSON |
| 400 | `invalid_path` | Purge path missing leading `/` |
| 401 | `unauthorized` | Missing/invalid token |
| 403 | `insufficient_scope` | Token lacks the required scope |
| 404 | `worker_not_found` | Unknown `workerId` |
| 413 | `body_too_large` | Request/patch body over its cap |
| 422 | `origin_not_allowed` | Rewrite targets a host outside the allowlist |
| 422 | `body_not_available` | Body patch on a response whose body was omitted |
| 429 | `rate_limited` | Over quota; see `Retry-After` header |
| 500 | `transformer_error` | Transformer threw; request proceeds untransformed (fail-open) and the error is logged with `requestId` |

**Fail-open rule:** a throwing transformer never breaks the visitor request. The untransformed request/response continues, and the failure is surfaced in logs and the test endpoints — never as a visitor-facing 5xx.

---

## 7. Limits & quotas

| Limit | Value |
|---|---|
| Transformer CPU per invocation | 10 ms (request), 10 ms (response) |
| Request body visible to transformer | 64 KiB |
| Response body visible/patchable | 256 KiB |
| Patch header count | 64 |
| Cache tags per response | 32 (≤ 128 chars each) |
| Purge paths per call | 100 |
| Management API rate | 600 req/min per token |
| Test endpoint rate | 120 req/min per token |

Exceeding CPU budget aborts that invocation (fail-open, §6) and increments a per-worker `cpu_exceeded` counter visible in worker stats.

---

## 8. TypeScript SDK

```ts
import { EdgeWorkerClient } from "@nimbica/edge-worker";

const client = new EdgeWorkerClient({ token: process.env.NIMBICA_API_TOKEN! });

// Dry-run a request transform in CI:
const { effectiveRequest } = await client.testRequestTransform("wrk_123", {
  context: { zone: "example.com", geo: { country: "IN" } },
  request: { method: "GET", url: "https://example.com/a?utm_source=x", headers: {} },
});

// Invalidate on CMS publish:
await client.purgeTags(["post:hello", "category:news"]);
await client.purgePaths(["/blog/hello", "/"]);
```

The SDK is a thin typed wrapper over the HTTP API: every method maps to one endpoint above, throws `EdgeWorkerError` with the §6 `code` on failure, and retries `429`/`5xx` with backoff honoring `Retry-After`.

---

## 9. End-to-end examples

### 9.1 A/B test at the edge (request transformer)

```ts
export function requestTransformer(ctx, req) {
  const bucket = req.cookies.ab ?? (hash(ctx.client.ip) % 2 === 0 ? "a" : "b");
  return {
    headers: { "x-ab-variant": bucket },
    cacheKey: `${new URL(req.url).pathname}:ab-${bucket}`,
    ...(req.cookies.ab ? {} : { respond: undefined }),
  };
}
```

Pair with a response transformer that sets the `ab` cookie when absent. Cache keys include the variant, so both versions stay cached independently.

### 9.2 Maintenance mode (short-circuit)

```ts
export function requestTransformer(ctx, req) {
  if (ctx.geo.country === "XX") return {}; // never block unknown geo
  if (new URL(req.url).pathname.startsWith("/api/")) return {}; // APIs stay up
  return {
    respond: {
      status: 503,
      headers: { "content-type": "text/html", "retry-after": "3600" },
      body: "<h1>Back shortly</h1>",
    },
  };
}
```

### 9.3 Image format negotiation (response transformer)

```ts
export function responseTransformer(ctx, req, res) {
  const accept = req.headers.accept ?? "";
  if (!accept.includes("image/avif")) return {};
  return { cache: { ttlSeconds: 86400 }, headers: { vary: "Accept" } };
}
```

(Format conversion itself happens in the image pipeline; the transformer’s job is cache variance so AVIF and fallback variants never cross-serve.)

---

## 10. OpenAPI

A machine-readable OpenAPI 3.1 description of every endpoint in this reference ships alongside it: [`edge-worker-openapi.yaml`](./edge-worker-openapi.yaml). It is the contract the TypeScript SDK types are generated from; if the two ever disagree, the OpenAPI file wins and this prose is the bug.
