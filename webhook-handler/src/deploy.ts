import type { DeployDecision } from "./filter.js";

export interface DeployConfig {
  /** Deployment build hook URL (e.g. a CI / hosting deploy hook). */
  hookUrl: string;
  /** Optional bearer token sent as Authorization header. */
  hookToken?: string;
  /** Max attempts including the first. Default 3. */
  maxAttempts?: number;
  /** Per-attempt timeout in ms. Default 10_000. */
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}

export interface DeployResult {
  ok: boolean;
  status: number;
  attempts: number;
  body: string;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Trigger a deployment build by POSTing the deploy summary to the hook URL.
 * Retries on network errors and 5xx with exponential backoff (250ms, 500ms, ...).
 * 4xx responses are not retried (they will not heal by resending).
 */
export async function triggerDeploy(
  config: DeployConfig,
  decision: DeployDecision,
  deliveryId?: string,
): Promise<DeployResult> {
  const fetchFn = config.fetchFn ?? fetch;
  const sleepFn = config.sleepFn ?? sleep;
  const maxAttempts = Math.max(1, config.maxAttempts ?? 3);
  const timeoutMs = config.timeoutMs ?? 10_000;

  const payload = JSON.stringify({
    source: "nimbica-github-webhook-handler",
    deliveryId: deliveryId ?? null,
    reason: decision.reason,
    ...decision.summary,
    triggeredAt: new Date().toISOString(),
  });

  let lastStatus = 0;
  let lastBody = "";
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetchFn(config.hookUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(config.hookToken ? { authorization: `Bearer ${config.hookToken}` } : {}),
        },
        body: payload,
        signal: AbortSignal.timeout(timeoutMs),
      });
      lastStatus = res.status;
      lastBody = (await res.text()).slice(0, 500);
      if (res.ok) return { ok: true, status: res.status, attempts: attempt, body: lastBody };
      if (res.status < 500) return { ok: false, status: res.status, attempts: attempt, body: lastBody };
    } catch (err) {
      lastStatus = 0;
      lastBody = err instanceof Error ? err.message : String(err);
    }
    if (attempt < maxAttempts) await sleepFn(250 * 2 ** (attempt - 1));
  }
  return { ok: false, status: lastStatus, attempts: maxAttempts, body: lastBody };
}
