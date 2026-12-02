import assert from "node:assert/strict";
import { test } from "node:test";
import { antigravity } from "../../src/hosts/antigravity.ts";
import { claudeCode } from "../../src/hosts/claude-code.ts";
import { codex } from "../../src/hosts/codex.ts";
import { parseOrFail, RESULT_SHAPES } from "./helpers.ts";

for (const adapter of [antigravity, claudeCode, codex]) {
  test(`${adapter.id} can extend a turn once through Stop`, () => {
    const payload = adapter.sample("turn.stop");
    const event = parseOrFail(adapter, "turn.stop", payload);
    const antigravityHost = adapter === antigravity;
    assert.equal(event.host.nativeEvent, "Stop");
    assert.deepEqual(JSON.parse(adapter.render(RESULT_SHAPES.block, event)), {
      decision: antigravityHost ? "continue" : "block",
      reason: "no secrets",
    });
    assert.equal(adapter.render(RESULT_SHAPES.empty, event), "");
    const active = antigravityHost ? { continuationActive: true } : { stop_hook_active: true };
    assert.equal(adapter.parse("turn.stop", { ...payload, ...active }, {}), null);
  });
}

test("Antigravity Stop leaves a cancelled turn stopped", () => {
  assert.equal(antigravity.parse("turn.stop", { terminationReason: "USER_CANCELED" }, {}), null);
});
