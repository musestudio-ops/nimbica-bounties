import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Verify a GitHub webhook signature (X-Hub-Signature-256).
 * GitHub signs the raw request body with HMAC-SHA256 using the webhook
 * secret and sends `sha256=<hex>`. Comparison is timing-safe.
 */
export function verifyGitHubSignature(
  secret: string,
  rawBody: Buffer,
  signatureHeader: string | undefined,
): boolean {
  if (!secret || !signatureHeader) return false;
  const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(signatureHeader.trim());
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Compute the signature header value (used in tests and local tooling). */
export function signPayload(secret: string, rawBody: Buffer): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}
