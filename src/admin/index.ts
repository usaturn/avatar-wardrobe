import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import type { AdminServer, Config, StartAdmin } from "../core/index.ts";
import { DataError } from "../data/index.ts";
import { getState, RequestError, save, type BoothIO } from "./actions.ts";

const limit = 64 * 1024 * 1024;
const assets = new Map([
  ["/", { file: "index.html", type: "text/html" }],
  ["/admin.css", { file: "admin.css", type: "text/css" }],
  ["/client.js", { file: "client.js", type: "text/javascript" }],
]);
const policy = "default-src 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self'; " +
  "connect-src 'self'; img-src 'self' blob:; base-uri 'none'; form-action 'none'";

async function readForm(req: IncomingMessage) {
  const type = req.headers["content-type"];
  if (!type || !/^multipart\/form-data\s*;/i.test(type)) throw new RequestError(415, "フォームを送信してください。");
  function checkSize(size: number) {
    if (size > limit) throw new RequestError(413, "写真を含む送信サイズを64 MiB以内にしてください。");
  }
  checkSize(Number(req.headers["content-length"]));
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    checkSize(size);
    chunks.push(chunk);
  }
  try {
    return await new Response(Buffer.concat(chunks), { headers: { "Content-Type": type } }).formData();
  } catch {
    throw new RequestError(400, "フォームを読み取れません。");
  }
}

export async function startServer(config: Config, port: number, io: BoothIO): Promise<AdminServer> {
  let saving = false;
  const pending = new Set<Socket>();
  const server = createServer(async (req, res) => {
    pending.delete(req.socket);
    res.setHeader("Content-Security-Policy", policy);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    function json(status: number, value: unknown) {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(value));
    }
    try {
      const { host, origin } = req.headers;
      const address = "127.0.0.1:" + req.socket.localPort;
      if (host !== address && host !== "localhost:" + req.socket.localPort) {
        throw new RequestError(403, "管理画面の URL を確認してください。");
      }
      if (req.method === "GET") {
        if (req.url === "/api/state") return json(200, await getState(config));
        const asset = assets.get(req.url ?? "");
        if (asset) {
          const bytes = await readFile(new URL(asset.file, import.meta.url));
          res.writeHead(200, { "Content-Type": asset.type + "; charset=utf-8" });
          res.end(bytes);
          return;
        }
      }
      if (req.method !== "POST" || req.url !== "/api/save") throw new RequestError(404, "ページがありません。");
      if (origin !== "http://" + host || req.headers["x-wardrobe"] !== "save") {
        throw new RequestError(403, "管理画面から保存してください。");
      }
      if (saving) throw new RequestError(409, "ほかの保存処理が進行中です。");
      saving = true;
      try {
        const { status, body } = await save(config, await readForm(req), io);
        json(status, body);
      } finally {
        saving = false;
      }
    } catch (error) {
      if (error instanceof RequestError) json(error.status, { ok: false, message: error.message });
      else if (error instanceof DataError) json(422, { ok: false, diagnostics: error.diagnostics });
      else json(500, { ok: false, message: "処理中にエラーが発生しました。" });
    }
  });
  // Node の close() は Chromium が先に開いてまだ要求を送っていない接続を待ち続ける。
  server.on("connection", socket => {
    pending.add(socket);
    socket.once("close", () => pending.delete(socket));
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("待受ポートを確認できません。");
  return {
    url: "http://127.0.0.1:" + address.port,
    close: () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      for (const socket of pending) socket.destroy();
    }),
  };
}

export const startAdmin: StartAdmin = (config, port) => {
  // 連続して別のフォームを送信した場合も、前の取得から間隔を空ける。
  let next = 0;
  return startServer(config, port, {
    wait,
    async fetch(url, options) {
      const remaining = next - performance.now();
      if (remaining > 0) await wait(Math.ceil(remaining));
      next = performance.now() + 1000;
      return fetch(url, options);
    },
  });
};
