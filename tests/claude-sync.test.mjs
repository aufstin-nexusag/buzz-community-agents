// Self-check for plugins/claude-sync: threads, order and the file cap.
// Run: node --test tests/claude-sync.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { claudeSync, apply } from "../plugins/claude-sync/plugin.js";

const me = "aa".repeat(32);
const agent = "bb".repeat(32);
const id = (n) => String(n).padStart(64, "0");
const msg = (n, pubkey, at, content, root) => ({
  id: id(n), kind: 9, pubkey, created_at: at, content,
  tags: [["h", "chan-1"], ...(root ? [["e", id(root), "", "root"]] : [])],
});

test("only threads I wrote in, each in time order, newest thread last", () => {
  const events = [
    msg(3, agent, 300, "Holding order 1000083: no PO.", 1),
    msg(1, me, 100, "@Order Sync what's holding 1000083?"),
    msg(2, agent, 200, "Not my thread", 9),
    msg(4, me, 400, "Second ask\nwith a second line"),
  ];
  const text = claudeSync.renderSection({
    host: "nexusagtest.communities.buzz.xyz", viewer: me, events, now: 500, zone: "UTC",
    nameOf: () => "Order Sync (cloud)", channelOf: () => "#finance",
  });
  assert.match(text, /2 threads you wrote in/);
  assert.ok(!text.includes("Not my thread"));
  const a = text.indexOf("what's holding"), b = text.indexOf("Holding order"), c = text.indexOf("Second ask");
  assert.ok(a < b && b < c, "thread 1 (root then reply) before thread 2");
  assert.match(text, /You: @Order Sync/);
  assert.match(text, /Order Sync \(cloud\): Holding order/);
  assert.match(text, /\n {2}with a second line/);
});

test("the file keeps the newest communities under the size cap", () => {
  const big = "x".repeat(179900);
  const file = claudeSync.renderFile({ a: { at: 1, text: `OLD ${big}` }, b: { at: 2, text: "NEW" } }, 3);
  assert.ok(file.includes("NEW") && !file.includes("OLD"));
});

test("apply syncs nothing until a community is ready, and returns a cleanup", () => {
  let subscribed = 0;
  const stop = apply({ relay: { snapshot: () => ({ status: "idle" }), subscribe: () => { subscribed++; return () => {}; } }, host: { runCommand: async () => "ok" } });
  assert.equal(subscribed, 1);
  stop();
});
