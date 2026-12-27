import assert from "node:assert/strict";
import { test } from "node:test";
import { measure } from "./measure.ts";

test("独立した測定を続け、登録・公開内容・片方の幅の失敗をすべて残す", async () => {
  const registration = Error("登録");
  const output = Error("公開内容");
  const display = Error("表示");
  const seen = new Set<number>();
  const { ok, results } = await measure({
    register: async () => { throw registration; },
    build: async () => {},
    inspect: async () => { throw output; },
    browse: async ({ width }) => {
      seen.add(width);
      if (seen.size === 1) throw display;
    },
  });
  assert.equal(seen.size, 2);
  assert.equal(ok, false);
  assert.deepEqual(results.register, { status: "failed", error: registration });
  assert.deepEqual(results.inspect, { status: "failed", error: output });
  assert.deepEqual(results.pc, { status: "failed", error: display });
  assert.equal(results.mobile.status, "passed");
});

test("ビルドできなければ古い出力を調べず、依存する項目だけ未実施にする", async () => {
  let calls = 0;
  const check = async () => { calls++; };
  const { ok, results } = await measure({
    register: async () => {},
    build: async () => { throw Error(); },
    inspect: check,
    browse: check,
  });
  assert.equal(calls, 0);
  assert.equal(ok, false);
  assert.equal(results.register.status, "passed");
  assert.equal(results.build.status, "failed");
  assert.equal(results.inspect.status, "skipped");
  assert.equal(results.pc.status, "skipped");
  assert.equal(results.mobile.status, "skipped");
});
