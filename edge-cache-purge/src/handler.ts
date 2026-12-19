import { timingSafeEqual } from "node:crypto";
import { PurgeClient, type PurgeResult } from "./client.js";
import { cmsPublishToPurge } from "./mapper.js";

export interface PurgeHandlerConfig {
  client: PurgeClient;
  /** Shared secret the CMS must send as `x-purge-secret`. */
  secret: string;
  log?: (line: string) => void;
}

export interface PurgeHandlerResult {
  status: number;
  body: Record<string, unknown>;
}

function secretMatches(expected: string, given: string | undefined): boolean {
  if (!expected || !given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Framework-agnostic CMS publish handler: authenticate -> map -> purge.
 * Use directly in Next.js route handlers, Remix actions, or plain Node.
 */
export async function handleCmsPublish(
  config: PurgeHandlerConfig,
  input: { secretHeader?: string; payload: unknown },
): Promise<PurgeHandlerResult> {
  const log = config.log ?? (() => {});
  if (!secretMatches(config.secret, input.secretHeader)) {
    return { status: 401, body: { ok: false, error: "bad_secret" } };
  }
  if (!input.payload || typeof input.payload !== "object") {
    return { status: 400, body: { ok: false, error: "invalid_payload" } };
  }
  const target = cmsPublishToPurge(input.payload as Record<string, unknown>);
  if (target.paths.length === 0 && target.tags.length === 0) {
    log("publish payload mapped to no purge targets; skipping (no purge-all fallback)");
    return { status: 200, body: { ok: true, purged: false, reason: "no_targets_mapped" } };
  }
  const result: PurgeResult = await config.client.purge(target);
  log(`purge paths=${result.purgedPaths} tags=${result.purgedTags} ok=${result.ok}`);
  return {
    status: result.ok ? 200 : 502,
    body: {
      ok: result.ok,
      purged: true,
      paths: target.paths,
      tags: target.tags,
      purgedPaths: result.purgedPaths,
      purgedTags: result.purgedTags,
      failures: result.failures.map((f) => ({ kind: f.kind, status: f.status, count: f.items.length })),
    },
  };
}
