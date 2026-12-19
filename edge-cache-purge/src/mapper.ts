export interface PurgeTarget {
  paths: string[];
  tags: string[];
}

type Json = Record<string, unknown>;

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function slugPath(slug: string): string {
  const clean = slug.trim().replace(/^\/+|\/+$/g, "");
  return clean ? `/${clean}` : "";
}

/**
 * Map a CMS publish webhook payload to cache purge targets.
 * Supported shapes (auto-detected):
 * - Generic:   { paths?: string[], tags?: string[], slug?: string }
 * - WordPress: { post: { post_name, post_type, categories?: [{slug}] } }
 *              or flat { slug, type, categories }
 * - Strapi:    { event: "entry.publish", entry: { slug, ... } }
 * Unknown shapes return empty targets (caller should log, not purge-all).
 */
export function cmsPublishToPurge(payload: Json): PurgeTarget {
  const paths = new Set<string>();
  const tags = new Set<string>();

  // Generic explicit targets always win.
  if (Array.isArray(payload.paths)) for (const p of payload.paths) if (typeof p === "string" && p) paths.add(p.startsWith("/") ? p : `/${p}`);
  if (Array.isArray(payload.tags)) for (const t of payload.tags) if (typeof t === "string" && t) tags.add(t);

  // WordPress nested post object.
  const post = (payload.post as Json | undefined) ?? undefined;
  const wpSlug = str(post?.post_name) || str(payload.slug);
  const wpType = str(post?.post_type) || str(payload.type);
  if (wpSlug) {
    paths.add(slugPath(wpSlug));
    if (wpType) {
      paths.add(`/${wpType}/${wpSlug.replace(/^\/+|\/+$/g, "")}`);
      tags.add(`${wpType}:${wpSlug}`);
    }
    paths.add("/"); // listings/home commonly embed the latest post
  }
  const categories = (post?.categories ?? payload.categories) as unknown;
  if (Array.isArray(categories)) {
    for (const c of categories) {
      const slug = typeof c === "string" ? c : str((c as Json | undefined)?.slug);
      if (slug) {
        paths.add(`/category/${slug}`);
        tags.add(`category:${slug}`);
      }
    }
  }

  // Strapi entry publish.
  const entry = payload.entry as Json | undefined;
  if (entry && str(payload.event).includes("publish")) {
    const slug = str(entry.slug);
    if (slug) {
      paths.add(slugPath(slug));
      tags.add(`entry:${slug}`);
      paths.add("/");
    }
  }

  return { paths: [...paths].filter(Boolean), tags: [...tags].filter(Boolean) };
}
