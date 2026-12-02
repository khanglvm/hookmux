import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cli, runNode, type Sandbox, sandbox, trustInstalled } from "./helpers.ts";

function runHook(sb: Sandbox, host: string, input: string | Buffer, event = "tool.before") {
  return runNode(sb, ["src/hook-main.ts", "--host", host, "--event", event], input);
}

test("only active blocking guards deny unreadable tool input", async () => {
  const sb = sandbox();
  const source = join(sb.dir, "guard");
  mkdirSync(source);
  writeFileSync(
    join(source, "plugin.toml"),
    `schema = 1
id = "fixture-guard"
version = "1.0.0"
description = "Fixture guard"
events = ["tool.before"]
phase = "guard"
when = "false"
[[then]]
effect = "block"
reason = "fixture"`,
  );
  assert.equal((await cli(sb, "add", source)).code, 0);
  assert.equal((await runHook(sb, "codex", "{")).stdout, "");
  trustInstalled(sb, "fixture-guard");

  for (const host of ["claude-code", "codex", "antigravity"]) {
    const toolName = host === "antigravity" ? { toolCall: { name: " " } } : { tool_name: " ", tool_input: {} };
    const badEncoding = Buffer.concat([Buffer.from('{"tool_name":"'), Buffer.from([0xff]), Buffer.from('"}')]);
    for (const input of ["{", "null", "{}", JSON.stringify(toolName), badEncoding]) {
      const result = await runHook(sb, host, input);
      assert.equal(result.code, 0);
      const output = JSON.parse(result.stdout);
      assert.equal(host === "antigravity" ? output.decision : output.hookSpecificOutput.permissionDecision, "deny");
    }
    assert.equal((await runHook(sb, host, "{", "prompt.submit")).stdout, "");
  }
});
