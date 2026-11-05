export interface SessionInfo {
  path: string;
  id: string;
  cwd: string;
  name?: string;
  created: string;
  modified: string;
  messageCount: number;
  firstMessage: string;
}

export type BridgeStatus = "starting" | "idle" | "busy" | "error";

export interface ToolState {
  id: string;
  name: string;
  args: unknown;
  status: "running" | "done" | "error";
  durationMs?: number;
  startedAt: number;
}

export interface UiMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  streaming?: boolean;
}

export interface PiEvent {
  type: string;
  [key: string]: unknown;
}

/** Payload del evento `ready` del sidecar (también respuesta de pi_init cía). */
export type ReadyPayload = {
  sessionId: string;
  sessionFile: string | null;
  model: string | null;
  thinkingLevel?: string;
  tools?: string[];
  transcript?: { role: string; text: string }[];
  [key: string]: unknown;
};
