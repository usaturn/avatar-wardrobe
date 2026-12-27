import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { startServer } from "../../src/admin/index.ts";
import { loadConfig } from "../../src/core/node.ts";
import type { ImportOptions } from "../../src/core/index.ts";

export function pageFor(url: string, name: string) {
  const product = { "@type": "Product", url, name, brand: { name: "架空のショップ" } };
  return new Response('<script type="application/ld+json">' + JSON.stringify(product) + "</script>");
}

export async function fixture(t: TestContext, fetchPage?: ImportOptions["fetch"]) {
  const directory = await mkdtemp(join(tmpdir(), "wardrobe-admin-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await cp("samples", directory, { recursive: true });
  const config = await loadConfig(join(directory, "config.json"));
  const requested: string[] = [];
  const server = await startServer(config, 0, {
    async fetch(url, options) {
      requested.push(url);
      return fetchPage ? fetchPage(url, options) : pageFor(url, "月のリボン");
    },
    async wait() {},
  });
  t.after(() => server.close());
  const { origin } = new URL(server.url);
  async function state() {
    const response = await fetch(origin + "/api/state");
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  }
  return { config, origin, requested, state };
}
