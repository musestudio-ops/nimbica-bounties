export interface PurgeClientConfig {
  /** Edge purge API base URL, e.g. https://api.nimbica.com (configurable). */
  baseUrl: string;
  /** API token sent as Bearer auth. */
  token: string;
  /** Max paths/tags per request. Default 50. */
  batchSize?: number;
  /** Max attempts per batch including the first. Default 3. */
  maxAttempts?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}

export interface PurgeResult {
  ok: boolean;
  purgedPaths: number;
  purgedTags: number;
  batches: number;
  failures: Array<{ kind: "paths" | "tags"; items: string[]; status: number; body: string }>;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Client for an edge cache purge API.
 * Endpoints (configurable base URL):
 *   POST {baseUrl}/v1/cache/purge/paths  { paths: string[] }
 *   POST {baseUrl}/v1/cache/purge/tags   { tags: string[] }
 * Batches large invalidations and retries 5xx/network errors with backoff.
 */
export class PurgeClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly batchSize: number;
  private readonly maxAttempts: number;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(config: PurgeClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/$/, "");
    this.token = config.token;
    this.batchSize = Math.max(1, config.batchSize ?? 50);
    this.maxAttempts = Math.max(1, config.maxAttempts ?? 3);
    this.fetchFn = config.fetchFn ?? fetch;
    this.sleepFn = config.sleepFn ?? sleep;
  }

  private async postBatch(kind: "paths" | "tags", items: string[]): Promise<{ status: number; body: string }> {
    let status = 0;
    let body = "";
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      try {
        const res = await this.fetchFn(`${this.baseUrl}/v1/cache/purge/${kind}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${this.token}` },
          body: JSON.stringify({ [kind]: items }),
          signal: AbortSignal.timeout(10_000),
        });
        status = res.status;
        body = (await res.text()).slice(0, 300);
        if (res.ok || res.status < 500) return { status, body };
      } catch (err) {
        status = 0;
        body = err instanceof Error ? err.message : String(err);
      }
      if (attempt < this.maxAttempts) await this.sleepFn(250 * 2 ** (attempt - 1));
    }
    return { status, body };
  }

  async purge(input: { paths?: string[]; tags?: string[] }): Promise<PurgeResult> {
    const paths = [...new Set((input.paths ?? []).filter(Boolean))];
    const tags = [...new Set((input.tags ?? []).filter(Boolean))];
    const failures: PurgeResult["failures"] = [];
    let batches = 0;
    let purgedPaths = 0;
    let purgedTags = 0;

    for (const batch of chunk(paths, this.batchSize)) {
      batches++;
      const r = await this.postBatch("paths", batch);
      if (r.status >= 200 && r.status < 300) purgedPaths += batch.length;
      else failures.push({ kind: "paths", items: batch, status: r.status, body: r.body });
    }
    for (const batch of chunk(tags, this.batchSize)) {
      batches++;
      const r = await this.postBatch("tags", batch);
      if (r.status >= 200 && r.status < 300) purgedTags += batch.length;
      else failures.push({ kind: "tags", items: batch, status: r.status, body: r.body });
    }
    return { ok: failures.length === 0, purgedPaths, purgedTags, batches, failures };
  }
}
