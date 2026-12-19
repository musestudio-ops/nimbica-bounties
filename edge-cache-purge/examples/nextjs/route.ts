/**
 * Next.js App Router example: app/api/revalidate/route.ts
 *
 * On CMS publish: purge the edge cache AND revalidate Next.js paths/tags,
 * so stale static routes disappear from both layers in one call.
 *
 * Env: PURGE_API_URL, PURGE_API_TOKEN, CMS_PURGE_SECRET
 */
import { revalidatePath, revalidateTag } from "next/cache";
import { NextResponse } from "next/server";
import { PurgeClient, handleCmsPublish, cmsPublishToPurge } from "../../src/index.js";

export async function POST(req: Request) {
  const payload = await req.json().catch(() => null);
  const client = new PurgeClient({
    baseUrl: process.env.PURGE_API_URL ?? "https://api.nimbica.com",
    token: process.env.PURGE_API_TOKEN ?? "",
  });
  const result = await handleCmsPublish(
    { client, secret: process.env.CMS_PURGE_SECRET ?? "" },
    { secretHeader: req.headers.get("x-purge-secret") ?? undefined, payload },
  );

  if (result.status === 200 && result.body.purged === true) {
    const target = cmsPublishToPurge(payload as Record<string, unknown>);
    for (const p of target.paths) revalidatePath(p);
    for (const t of target.tags) revalidateTag(t);
  }
  return NextResponse.json(result.body, { status: result.status });
}
