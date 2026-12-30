/** The coding agents an adapter can stand for (D12). */
export type AgentAdapterId = 'claude-code' | 'codex' | 'gemini';

/** `permission` = `PermissionRequest`; `question` = `PreToolUse` for `AskUserQuestion` or an MCP `Elicitation` form. */
export type PendingKind = 'permission' | 'question';

export interface PendingRequest {
  readonly id: string;
  readonly sessionId: string;
  readonly kind: PendingKind;
  /** Identity of the request content (tool name + input); equal fingerprints are duplicates. */
  readonly fingerprint: string;
  /** The hook input as received. */
  readonly payload: Readonly<Record<string, unknown>>;
  /** Unix epoch milliseconds. */
  readonly createdAt: number;
  /** Unix epoch milliseconds: `createdAt + T − 10 s`. */
  readonly deadline: number;
  /** The agent whose hook is held; absent means `claude-code` (M2-01). */
  readonly agent?: AgentAdapterId;
}
