import { test } from "node:test";
import assert from "node:assert/strict";
import { PurgeClient } from "../src/client.js";
import { cmsPublishToPurge } from "../src/mapper.js";
import { handleCmsPublish } from "../src/handler.js";

test("mapper: WordPress publish maps post, type, categories and home", () => {
  const t = cmsPublishToPurge({
    post: { post_name: "hello-world", post_type: "post", categories: [{ slug: "news" }] },
  });
  assert.ok(t.paths.includes("/hello-world"));
  assert.ok(t.paths.includes("/post/hello-world"));
  assert.ok(t.paths.includes("/category/news"));
  assert.ok(t.paths.includes("/"));
  assert.ok(t.tags.includes("post:hello-world"));
  assert.ok(t.tags.includes("category:news"));
});

test("mapper: generic and Strapi shapes; unknown shape maps to nothing", () => {
  assert.deepEqual(cmsPublishToPurge({ paths: ["about"], tags: ["page:about"] }), {
    paths: ["/about"],
    tags: ["page:about"],
  });
  const strapi = cmsPublishToPurge({ event: "entry.publish", entry: { slug: "launch-post" } });
  assert.ok(strapi.paths.includes("/launch-post"));
  assert.deepEqual(cmsPublishToPurge({ hello: "world" }), { paths: [], tags: [] });
});

test("client batches, dedupes and retries 5xx", async () => {
  let calls = 0;
  const seen: string[][] = [];
  const fetchFn = (async (_url: string, init?: RequestInit) => {
    calls++;
    const body = JSON.parse(String(init?.body)) as { paths?: string[]; tags?: string[] };
    seen.push(body.paths ?? body.tags ?? []);
    if (calls === 1) return new Response("err", { status: 503 });
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  const client = new PurgeClient({
    baseUrl: "https://purge.example",
    token: "tok",
    batchSize: 2,
    fetchFn,
    sleepFn: async () => {},
  });
  const r = await client.purge({ paths: ["/a", "/b", "/c", "/a"], tags: ["t1"] });
  assert.equal(r.ok, true);
  assert.equal(r.purgedPaths, 3);
  assert.equal(r.purgedTags, 1);
  assert.equal(r.batches, 3); // 2 path batches + 1 tag batch (retry does not add a batch)
  assert.deepEqual(seen[0], ["/a", "/b"]);
});

test("handler enforces secret and skips unmapped payloads without purge-all", async () => {
  let purged = false;
  const client = new PurgeClient({
    baseUrl: "https://purge.example",
    token: "tok",
    fetchFn: (async () => {
      purged = true;
      return new Response("ok", { status: 200 });
    }) as typeof fetch,
  });
  const bad = await handleCmsPublish({ client, secret: "s3cret" }, { secretHeader: "nope", payload: { slug: "x" } });
  assert.equal(bad.status, 401);
  const unmapped = await handleCmsPublish({ client, secret: "s3cret" }, { secretHeader: "s3cret", payload: { hello: 1 } });
  assert.equal(unmapped.status, 200);
  assert.equal(unmapped.body.purged, false);
  assert.equal(purged, false);
  const good = await handleCmsPublish(
    { client, secret: "s3cret" },
    { secretHeader: "s3cret", payload: { post: { post_name: "hi", post_type: "post" } } },
  );
  assert.equal(good.status, 200);
  assert.equal(purged, true);
});
