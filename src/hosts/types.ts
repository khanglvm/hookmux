// The adapter contract. One module per agent client turns its payload into a
// HookEvent, renders a HubResult back in the client's format, and edits the
// client's hook config. Plugins and the engine never see host formats.

import type { FeatureId, FeatureTable } from "../core/features.ts";
import type { CanonicalEvent, EffectKind, HookEvent, HubResult } from "../core/types.ts";

export interface HostAdapter {
  id: string;
  name: string;
  contractVersion: 1;
  /** The client's own event name per canonical event; null when it has none. */
  nativeEvents: Record<CanonicalEvent, string | null>;
  /** Effects the client can perform per canonical event. */
  supports: Record<CanonicalEvent, EffectKind[]>;
  contextChars: number;
  /**
   * What the client really does, per feature and event. Every feature must be stated, so a
   * new adapter cannot skip one; use null where the client's docs and source are silent.
   * A feature that qualifies an effect the client cannot perform on that event is derived
   * as no and left out. Each yes or no carries a source comment.
   */
  features: FeatureTable;
  /**
   * Why a feature is no on this client, shown in `hookmux schema` and, under each event
   * where the adapter states no, in the host docs.
   */
  featureNotes?: Partial<Record<FeatureId, string>>;
  /**
   * Builds the event from stdin. Returns null when the payload is not usable,
   * in which case the hook produces the safe no-op output.
   */
  parse(event: CanonicalEvent, payload: unknown, env: NodeJS.ProcessEnv): HookEvent | null;
  /** The exact stdout for this result. An empty string is always a valid no-op. */
  render(result: HubResult, event: HookEvent): string;
  /**
   * The stdout that makes the client ask the person before this tool call runs, with the
   * tool input replaced by `input`. Absent when the client has no such prompt.
   */
  confirm?(event: HookEvent, ask: { reason: string; input: Record<string, unknown> }): string;
  /** False when this client's prompt hook cannot accept a code reply as approval. */
  relayApproval?: false;
  /** A minimal valid stdin payload for this event, used by `doctor` and tests. */
  sample(event: CanonicalEvent, prompt?: string): Record<string, unknown>;
  config: HostConfigEditor;
  /** Where the authoring skill goes; absent when the client has no skill folder. */
  skills?: { global: string; validate?(): void };
}

export interface HubEntry {
  /** Absolute path of the launcher; hub entries are found by this command's first shell word. */
  launcher: string;
  events: CanonicalEvent[];
  /** Host-side timeout for the hub entry, in seconds. The adapter converts units. */
  timeoutSec: number;
}

export interface ConfigChange {
  file: string;
  changed: boolean;
  backup?: string;
  added: CanonicalEvent[];
  removed: CanonicalEvent[];
  notes: string[];
}

export interface HostConfigEditor {
  /** Config file the hub entries live in. */
  file(env?: NodeJS.ProcessEnv): string;
  /** True when the client looks installed on this machine. */
  detect(env?: NodeJS.ProcessEnv): boolean;
  /** Canonical events that already have a hub entry. */
  installed(launcher: string, env?: NodeJS.ProcessEnv): CanonicalEvent[];
  /** Adds missing hub entries, appending after existing ones. Leaves other entries untouched. */
  install(entry: HubEntry, env?: NodeJS.ProcessEnv): ConfigChange;
  /** Removes hub entries only. */
  uninstall(launcher: string, env?: NodeJS.ProcessEnv): ConfigChange;
  /** Marks this launcher's hub entries trusted, for a host that asks a person to approve each hook. */
  approve?(launcher: string, env?: NodeJS.ProcessEnv): Promise<HubApproval>;
}

export interface HubApproval {
  approved: string[];
  alreadyTrusted: number;
  stillUntrusted: string[];
  /** Events with a hub entry in the config that the host does not list, so they stay unapproved. */
  missing: CanonicalEvent[];
}
