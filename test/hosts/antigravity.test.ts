// Golden tests for the Antigravity adapter: parsing the payloads a live Antigravity
// CLI 1.5.22 run sent (trimmed into test/fixtures/hosts/antigravity), rendering each
// answer shape, and the plugin-folder config editor, all inside temp dirs.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { CANONICAL_EVENTS, type CanonicalEvent } from "../../src/core/types.ts";
import { antigravity } from "../../src/hosts/antigravity.ts";
import { ConfigEditError } from "../../src/hosts/json-config.ts";
import { LAUNCHER, parseOrFail, RESULT_SHAPES, readFixture } from "./helpers.ts";

const HOST = "antigravity";

test("antigravity parses the first PreInvocation of a turn as the prompt", () => {
  const parsed = parseOrFail(antigravity, "prompt.submit", readFixture(HOST, "pre-invocation-first.json"));
  assert.equal(parsed.prompt, "Run the tests and fix what fails");
  assert.equal(parsed.origin, "user");
  assert.equal(parsed.sessionId, "2cc5f0cd-a778-466c-a924-c36f64e7b6aa");
  assert.equal(parsed.cwd, "/work/proj");
  assert.equal(parsed.host.nativeEvent, "PreInvocation");
});

test("antigravity skips the later PreInvocations of a turn, which are agent-loop calls", () => {
  assert.equal(antigravity.parse("prompt.submit", readFixture(HOST, "pre-invocation-later.json"), {}), null);
});

test("antigravity accepts an omitted invocation counter and skips an invalid one", () => {
  const { invocationNum: _counter, ...first } = readFixture(HOST, "pre-invocation-first.json");
  assert.equal(parseOrFail(antigravity, "prompt.submit", first).prompt, first.lastUserInput);
  assert.equal(antigravity.parse("prompt.submit", { ...first, invocationNum: "1" }, {}), null);
});

test("antigravity counts a prompt in a conversation that is not its own root as the agent's", () => {
  const payload = { ...readFixture(HOST, "pre-invocation-first.json"), rootConversationId: "another-root" };
  assert.equal(parseOrFail(antigravity, "prompt.submit", payload).origin, "system");
});

test("antigravity parses session start with the startup source", () => {
  const parsed = parseOrFail(antigravity, "session.start", readFixture(HOST, "session-start.json"));
  assert.equal(parsed.source, "startup");
  assert.equal(parsed.origin, "unknown");
  assert.equal(parsed.prompt, undefined);
});

test("antigravity maps run_command to Bash and copies CommandLine to command", () => {
  const parsed = parseOrFail(antigravity, "tool.before", readFixture(HOST, "pre-tool-use-command.json"));
  assert.equal(parsed.tool?.name, "run_command");
  assert.equal(parsed.tool?.canonicalName, "Bash");
  const input = parsed.tool?.input as Record<string, unknown>;
  assert.equal(input.command, "git status");
  assert.equal(input.CommandLine, "git status");
});

test("antigravity maps its built-in tools and copies Path to file_path", () => {
  const names: Record<string, string> = {
    run_command: "Bash",
    read_file: "Read",
    write_file: "Write",
    edit_file: "Edit",
  };
  for (const [native, canonical] of Object.entries(names)) {
    const payload = {
      ...readFixture(HOST, "pre-tool-use-read.json"),
      toolCall: { name: native, args: { Path: "/w/a.ts", CommandLine: "echo ok" } },
    };
    const parsed = parseOrFail(antigravity, "tool.before", payload);
    assert.equal(parsed.tool?.canonicalName, canonical);
    const input = parsed.tool?.input as Record<string, unknown>;
    if (native === "run_command") assert.equal(input.command, "echo ok");
    else assert.equal(input.file_path, "/w/a.ts");
  }
});

test("antigravity maps read_file to Read and copies Path to file_path", () => {
  const parsed = parseOrFail(antigravity, "tool.before", readFixture(HOST, "pre-tool-use-read.json"));
  assert.equal(parsed.tool?.canonicalName, "Read");
  assert.equal((parsed.tool?.input as Record<string, unknown>).file_path, "/work/proj/README.md");
});

test("antigravity keeps an existing command or file_path and passes unknown tools through", () => {
  const payload = {
    ...readFixture(HOST, "pre-tool-use-command.json"),
    toolCall: {
      name: "browser_click_element",
      args: { command: "kept", CommandLine: "other", file_path: "/a", Path: "/b" },
    },
  };
  const parsed = parseOrFail(antigravity, "tool.before", payload);
  assert.equal(parsed.tool?.canonicalName, "browser_click_element");
  const input = parsed.tool?.input as Record<string, unknown>;
  assert.equal(input.command, "kept");
  assert.equal(input.file_path, "/a");
});

test("antigravity rejects a payload that is not a JSON object", () => {
  for (const bad of [null, "text", [1, 2]]) assert.equal(antigravity.parse("prompt.submit", bad, {}), null);
});

test("antigravity uses native built-in arguments and handles invalid tool fields", () => {
  const fixture = readFixture(HOST, "pre-tool-use-command.json");
  const call = (name: unknown, args: unknown) =>
    parseOrFail(antigravity, "tool.before", {
      ...fixture,
      toolCall: { name, args },
    }).tool;
  assert.equal(call(5, {}), undefined);
  assert.equal(call("constructor", "bad args")?.canonicalName, "constructor");
  assert.deepEqual(call("run_command", { CommandLine: "echo actual", command: "other" })?.input, {
    CommandLine: "echo actual",
    command: "echo actual",
  });
  assert.deepEqual(call("write_file", { Path: "/actual", file_path: "/other" })?.input, {
    Path: "/actual",
    file_path: "/actual",
  });
});

test("antigravity hooks no tool.after, because PostToolUse accepts only an empty answer", () => {
  assert.equal(antigravity.nativeEvents["tool.after"], null);
  assert.deepEqual(antigravity.supports["tool.after"], []);
});

function render(event: CanonicalEvent, shape: keyof typeof RESULT_SHAPES): string {
  const fixture =
    event === "session.start"
      ? "session-start.json"
      : event === "prompt.submit"
        ? "pre-invocation-first.json"
        : "pre-tool-use-command.json";
  return antigravity.render(RESULT_SHAPES[shape], parseOrFail(antigravity, event, readFixture(HOST, fixture)));
}

test("antigravity injects context as one systemMessage step on prompts and session start", () => {
  for (const event of ["prompt.submit", "session.start"] as const) {
    const out = JSON.parse(render(event, "context"));
    assert.deepEqual(out, { injectSteps: [{ systemMessage: { systemMessage: "first\n\nsecond" } }] });
  }
});

test("antigravity blocks a prompt by terminating the turn with an error message", () => {
  assert.deepEqual(JSON.parse(render("prompt.submit", "block")), {
    injectSteps: [{ errorMessage: { userMessage: "no secrets" } }],
    terminationBehavior: "terminate",
  });
});

test("antigravity denies a tool call with the reason", () => {
  assert.deepEqual(JSON.parse(render("tool.before", "block")), { decision: "deny", reason: "no secrets" });
});

test("antigravity prints nothing for an empty result, a notice, or context on a tool call", () => {
  for (const event of CANONICAL_EVENTS) {
    assert.equal(render(event, "empty"), "");
    assert.equal(render(event, "notice"), "");
  }
  assert.equal(render("tool.before", "context"), "");
  assert.equal(render("tool.after", "context"), "");
  assert.equal(render("tool.after", "block"), "");
});

test("antigravity sample payloads parse back into their event", () => {
  for (const event of CANONICAL_EVENTS) {
    const parsed = parseOrFail(antigravity, event, antigravity.sample(event, "hello"));
    assert.equal(parsed.name, event);
    if (event === "prompt.submit") assert.equal(parsed.prompt, "hello");
  }
});

// --- config editor -----------------------------------------------------

const scratch = mkdtempSync(join(tmpdir(), "hookmux-antigravity-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function tempHome(): { env: NodeJS.ProcessEnv; dir: string; pluginDir: string } {
  const home = mkdtempSync(join(scratch, "home-"));
  mkdirSync(join(home, ".gemini", "config"), { recursive: true });
  return { env: { HOME: home }, dir: home, pluginDir: join(home, ".gemini", "config", "plugins", "hookmux") };
}

const ALL = { launcher: LAUNCHER, events: [...CANONICAL_EVENTS], timeoutSec: 7 };
const HOOKED = ["prompt.submit", "session.start", "tool.before", "turn.stop"];

function hookFile(pluginDir: string): Record<string, Record<string, unknown>> {
  return JSON.parse(readFileSync(join(pluginDir, "hooks.json"), "utf8"));
}

test("antigravity config: install writes a marked plugin with one named hook, skipping tool.after", () => {
  const { env, pluginDir } = tempHome();
  const change = antigravity.config.install(ALL, env);
  assert.equal(change.changed, true);
  assert.deepEqual(change.added, HOOKED);
  assert.deepEqual(antigravity.config.installed(LAUNCHER, env), HOOKED);
  const hooks = hookFile(pluginDir);
  assert.deepEqual(Object.keys(hooks), ["hookmux"]);
  assert.deepEqual(Object.keys(hooks.hookmux ?? {}).sort(), ["PreInvocation", "PreToolUse", "SessionStart", "Stop"]);
  assert.deepEqual(hooks.hookmux?.SessionStart, [
    { type: "command", command: `${LAUNCHER} --host antigravity --event session.start`, timeout: 7 },
  ]);
  assert.deepEqual(hooks.hookmux?.PreToolUse, [
    {
      matcher: "*",
      hooks: [{ type: "command", command: `${LAUNCHER} --host antigravity --event tool.before`, timeout: 7 }],
    },
  ]);
  const manifest = JSON.parse(readFileSync(join(pluginDir, "plugin.json"), "utf8"));
  assert.equal(manifest.name, "hookmux");
  assert.match(manifest.description, /^Generated by hookmux/);
});

test("antigravity config: installing again changes nothing, and new events are added as a union", () => {
  const { env, pluginDir } = tempHome();
  antigravity.config.install({ ...ALL, events: ["tool.before"] }, env);
  const before = readFileSync(join(pluginDir, "hooks.json"), "utf8");
  const again = antigravity.config.install({ ...ALL, events: ["tool.before"] }, env);
  assert.equal(again.changed, false);
  assert.equal(readFileSync(join(pluginDir, "hooks.json"), "utf8"), before);
  const more = antigravity.config.install({ ...ALL, events: ["prompt.submit"] }, env);
  assert.deepEqual(more.added, ["prompt.submit"]);
  assert.deepEqual(antigravity.config.installed(LAUNCHER, env), ["prompt.submit", "tool.before"]);
});

test("antigravity config: refuses a plugins/hookmux folder hookmux did not write", () => {
  const { env, pluginDir } = tempHome();
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(join(pluginDir, "plugin.json"), '{"name":"hookmux"}\n');
  assert.throws(() => antigravity.config.install(ALL, env), ConfigEditError);
  assert.deepEqual(antigravity.config.installed(LAUNCHER, env), []);
  assert.equal(antigravity.config.uninstall(LAUNCHER, env).changed, false);
  assert.equal(existsSync(join(pluginDir, "plugin.json")), true);
});

test("antigravity config: uninstall removes the folder only for this launcher", () => {
  const { env, pluginDir } = tempHome();
  antigravity.config.install(ALL, env);
  assert.equal(antigravity.config.uninstall("/other/launcher", env).changed, false);
  assert.equal(existsSync(pluginDir), true);
  const removed = antigravity.config.uninstall(LAUNCHER, env);
  assert.deepEqual(removed.removed, HOOKED);
  assert.equal(existsSync(pluginDir), false);
});

test("antigravity config: doctor's probe with no events writes nothing", () => {
  const { env, pluginDir } = tempHome();
  assert.equal(antigravity.config.install({ ...ALL, events: [] }, env).changed, false);
  assert.equal(existsSync(pluginDir), false);
});

test("antigravity config: detects the client by its global customization folder", () => {
  const { env } = tempHome();
  assert.equal(antigravity.config.detect(env), true);
  assert.equal(antigravity.config.detect({ HOME: scratch }), false);
});

test("antigravity config: a copied manifest cannot claim a folder with foreign hooks", () => {
  const { env, pluginDir } = tempHome();
  antigravity.config.install(ALL, env);
  const hooks = '{"other-hook":{"SessionStart":[]}}';
  writeFileSync(join(pluginDir, "hooks.json"), hooks);
  assert.throws(() => antigravity.config.install(ALL, env), ConfigEditError);
  assert.deepEqual(antigravity.config.installed(LAUNCHER, env), []);
  assert.equal(antigravity.config.uninstall(LAUNCHER, env).changed, false);
  assert.equal(readFileSync(join(pluginDir, "hooks.json"), "utf8"), hooks);
});

test("antigravity config: refuses linked plugin directories and linked manifests", () => {
  const owned = tempHome();
  antigravity.config.install(ALL, owned.env);
  const { env, pluginDir } = tempHome();
  mkdirSync(join(pluginDir, ".."));
  symlinkSync(owned.pluginDir, pluginDir, "dir");
  assert.throws(() => antigravity.config.install(ALL, env), ConfigEditError);
  assert.deepEqual(antigravity.config.installed(LAUNCHER, env), []);
  assert.throws(() => antigravity.config.uninstall(LAUNCHER, env), ConfigEditError);
  assert.deepEqual(antigravity.config.installed(LAUNCHER, owned.env), HOOKED);

  const manifest = join(owned.pluginDir, "plugin.json");
  const external = join(owned.dir, "manifest.json");
  writeFileSync(external, readFileSync(manifest));
  rmSync(manifest);
  symlinkSync(external, manifest);
  assert.throws(() => antigravity.config.install(ALL, owned.env), ConfigEditError);
  assert.equal(antigravity.config.uninstall(LAUNCHER, owned.env).changed, false);
});

test("antigravity config: refuses settings writable by other users", () => {
  const { env, pluginDir } = tempHome();
  antigravity.config.install(ALL, env);
  chmodSync(join(pluginDir, ".."), 0o777);
  assert.throws(() => antigravity.config.install(ALL, env), ConfigEditError);
  assert.deepEqual(antigravity.config.installed(LAUNCHER, env), []);
});
