// Translates Antigravity's lifecycle hook payloads and responses using the
// Antigravity 2.36.0 reference (agy-customizations, docs/hooks.md).
// The live checks and payload fixtures come from Antigravity CLI 1.5.22 on 2026-12-02.

import { joinContext } from "../core/compose.ts";
import { cells, type FeatureTable, featuresFor } from "../core/features.ts";
import { type CanonicalEvent, type EffectKind, type HookEvent, type HubResult, type Origin } from "../core/types.ts";
import { antigravityPluginEditor, antigravitySkills } from "./antigravity-config.ts";
import { asRecord, str } from "./payload.ts";
import type { HostAdapter } from "./types.ts";

const ID = "antigravity";

/**
 * PreInvocation runs before every model call of a turn, not once per prompt; parse keeps
 * only the turn's first call (invocationNum 0, live). PostToolUse answers with `{}` only:
 * any other field fails protojson ("unknown field", live), so hookmux installs nothing there.
 * PostInvocation and Stop have no canonical event.
 */
const NATIVE: Record<CanonicalEvent, string | null> = {
  "prompt.submit": "PreInvocation",
  "session.start": "SessionStart",
  "tool.before": "PreToolUse",
  "tool.after": null,
  "turn.stop": "Stop",
};

/**
 * SessionStart and PreInvocation take injectSteps; PreInvocation also stops the turn with
 * terminationBehavior "terminate" beside an errorMessage step (docs/hooks.md, sections 3 and 4).
 * PreToolUse takes decision and reason and has no context field (section 1).
 * Antigravity rejected string metadata in the live run. Notice output has no
 * verified format, so no event offers notify.
 */
const SUPPORTS: Record<CanonicalEvent, EffectKind[]> = {
  "prompt.submit": ["inject", "block"],
  "session.start": ["inject"],
  "tool.before": ["block"],
  "tool.after": [],
  "turn.stop": ["block"],
};

/** No cap is documented for a systemMessage step; kept at the other hosts' budget. */
const CONTEXT_CHARS = 10_000;

/**
 * Tool names are step types, lowercased (docs/hooks.md, "The Matcher"). These four are the
 * built-in tools the T3 Code runtime offered in the live run; MCP and other tools pass through.
 */
const CANONICAL_TOOLS: Readonly<Record<string, string>> = {
  run_command: "Bash",
  read_file: "Read",
  write_file: "Write",
  edit_file: "Edit",
};

/**
 * Feature facts:
 * - host.version: no field carries a version (common fields, docs/hooks.md; live payloads).
 * - prompt.origin: lastUserInput is all there is; T3 Code and other ACP clients send
 *   agent-written turns the same way, so a prompt cannot be traced to a person.
 * - tool.file-path: write_file and edit_file carry Path (live), which parse copies to file_path.
 * - block.prevents and block.reason-to-agent on tool.before: live, a denied run_command did
 *   not run and the agent quoted the reason.
 * - block.prevents on prompt.submit: live, a terminated turn ended before the model answered;
 *   T3 Code showed the reason and marked the turn failed.
 * - block.reason-to-agent on prompt.submit: an errorMessage is shown "without sending it to
 *   the model" (docs/hooks.md, section 4).
 */
const HOST_FEATURES: FeatureTable = {
  "host.version": cells(false, "prompt.submit", "session.start", "tool.before", "turn.stop"),
  "prompt.origin": cells(false, "prompt.submit"),
  "tool.file-path": cells(true, "tool.before"),
  "inject.markup": cells(null, "prompt.submit", "session.start"),
  "inject.inline": cells(null, "prompt.submit", "session.start"),
  "inject.before-call": {},
  "block.prevents": cells(true, "prompt.submit", "tool.before", "turn.stop"),
  "block.reason-to-agent": { ...cells(false, "prompt.submit"), ...cells(true, "tool.before", "turn.stop") },
  "block.suppress-prompt": cells(null, "prompt.submit"),
};

const FEATURE_NOTES: HostAdapter["featureNotes"] = {
  "block.reason-to-agent": "A blocked prompt's reason is shown to the person only.",
};

const HOST = {
  id: ID,
  name: "Antigravity",
  nativeEvents: NATIVE,
  supports: SUPPORTS,
  contextChars: CONTEXT_CHARS,
  features: HOST_FEATURES,
  featureNotes: FEATURE_NOTES,
};

/** Portable checks must see the argument Antigravity actually passes to a built-in tool. */
function portableInput(name: string, args: unknown): unknown {
  const record = asRecord(args);
  if (!record) return args;
  if (name === "run_command") return { ...record, command: str(record.CommandLine) };
  if (Object.hasOwn(CANONICAL_TOOLS, name)) return { ...record, file_path: str(record.Path) };
  return record;
}

/**
 * A conversation that is not its own root is one Antigravity started for its agent
 * (rootConversationId, live payloads), so its prompts come from the agent, not a person.
 */
function originOf(p: Record<string, unknown>): Origin {
  const id = str(p.conversationId);
  const root = str(p.rootConversationId);
  if (id !== undefined && root !== undefined && root !== "" && root !== id) return "system";
  return "user";
}

/**
 * The client's name for the event. tool.after has no hub entry here, but Antigravity's
 * own name for it is still used where a parsed or sample event needs one.
 */
function nativeName(event: CanonicalEvent): string {
  return NATIVE[event] ?? "PostToolUse";
}

/** ProtoJSON can omit the default zero. Only the first invocation runs prompt checks. */
function isFirstInvocation(p: Record<string, unknown>): boolean {
  return p.invocationNum === undefined || p.invocationNum === 0;
}

function parseAntigravity(event: CanonicalEvent, payload: unknown): HookEvent | null {
  const p = asRecord(payload);
  if (!p) return null;
  if (event === "turn.stop" && (p.continuationActive === true || p.terminationReason === "USER_CANCELED")) return null;
  if (event === "prompt.submit" && !isFirstInvocation(p)) return null;
  const parsed: HookEvent = {
    name: event,
    host: {
      id: ID,
      name: HOST.name,
      version: null,
      adapterContract: 1,
      nativeEvent: str(p.hookEventName) ?? nativeName(event),
      canonicalEvent: event,
      supports: SUPPORTS[event],
      features: featuresFor(HOST, event),
      limits: { contextChars: CONTEXT_CHARS },
    },
    sessionId: str(p.conversationId) ?? "",
    cwd: str(p.cwd) || process.cwd(),
    origin: event === "prompt.submit" ? originOf(p) : "unknown",
    raw: payload,
  };
  if (event === "prompt.submit") {
    const prompt = str(p.lastUserInput);
    if (prompt !== undefined) parsed.prompt = prompt;
  }
  if (event === "session.start") parsed.source = "startup";
  const call = asRecord(p.toolCall);
  const name = str(call?.name);
  if (name !== undefined && event.startsWith("tool.")) {
    const canonicalName = Object.hasOwn(CANONICAL_TOOLS, name) ? (CANONICAL_TOOLS[name] ?? name) : name;
    parsed.tool = { name, canonicalName, input: portableInput(name, call?.args) };
  }
  return parsed;
}

function injectSteps(text: string): Record<string, unknown> {
  return { injectSteps: [{ systemMessage: { systemMessage: text } }] };
}

function renderAntigravity(result: HubResult, event: HookEvent): string {
  const supports = SUPPORTS[event.name];
  const context = joinContext(result);
  if (result.block && supports.includes("block")) {
    const reason = result.block.reason;
    if (event.name === "tool.before") return JSON.stringify({ decision: "deny", reason });
    if (event.name === "turn.stop") return JSON.stringify({ decision: "continue", reason });
    return JSON.stringify({
      injectSteps: [{ errorMessage: { userMessage: reason } }],
      terminationBehavior: "terminate",
    });
  }
  if (context && supports.includes("inject")) return JSON.stringify(injectSteps(context));
  return "";
}

function sampleFor(event: CanonicalEvent, prompt: string): Record<string, unknown> {
  const base = {
    conversationId: "hookmux-doctor",
    rootConversationId: "hookmux-doctor",
    workspacePaths: [process.cwd()],
    cwd: process.cwd(),
    modelName: "auto",
    lastUserInput: prompt,
    hookEventName: nativeName(event),
  };
  if (event === "prompt.submit") return { ...base, invocationNum: 0, initialNumSteps: 1 };
  if (event === "session.start") return base;
  if (event === "turn.stop") return { ...base, continuationActive: false, terminationReason: "NO_TOOL_CALL" };
  return {
    ...base,
    stepIdx: 1,
    toolCall: { id: "hookmux-doctor-call", name: "run_command", args: { CommandLine: "echo ok" } },
  };
}

export const antigravity: HostAdapter = {
  ...HOST,
  contractVersion: 1,
  parse: (event, payload) => parseAntigravity(event, payload),
  render: renderAntigravity,
  // ACP can deliver automated turns as root prompts, with the same fields as a person's reply.
  relayApproval: false,
  sample: (event, prompt = "hookmux doctor check") => sampleFor(event, prompt),
  config: antigravityPluginEditor({ hostId: ID, nativeEvents: NATIVE }),
  // Antigravity discovers skills under its global customization root (agy-customizations SKILL.md).
  skills: antigravitySkills(process.env),
};
