/**
 * piBridge.ts — Puente Pi ↔ Tauri (sidecar Node)
 *
 * Importa el core nativo del agente (`@earendil-works/pi-coding-agent`),
 * gestiona el ciclo de vida de `AgentSession` y habla un protocolo
 * JSON-lines por stdio con el backend Rust de Tauri:
 *
 *   stdin  (comandos)  : {"cmd":"init"|"prompt"|"abort"|"list_sessions"|...}
 *   stdout (eventos)   : {"type":"ready"|"text_delta"|"tool_start"|"tool_end"|...}
 *
 * stdout está reservado EXCLUSIVAMENTE al protocolo (JSON por línea).
 * Todo lo diagnóstico va a stderr.
 */
import {
  createAgentSession,
  SessionManager,
  type AgentSession,
  type AgentSessionEvent,
} from "@earendil-works/pi-coding-agent";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { homedir } from "node:os";

type SessionMode =
  | { kind: "new" }
  | { kind: "continue" }
  | { kind: "open"; path: string };

let session: AgentSession | null = null;
let unsubscribe: (() => void) | null = null;
let busy = false;
let inFlight = 0;
let shuttingDown = false;

function maybeExit(): void {
  if (shuttingDown && inFlight === 0) process.exit(0);
}

const out = (evt: Record<string, unknown>): void => {
  process.stdout.write(JSON.stringify(evt) + "\n");
};

const log = (...args: unknown[]): void => {
  const text = args
    .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
    .join(" ");
  process.stderr.write(`[pi-bridge] ${text}\n`);
};

function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return resolve(homedir(), p.slice(2));
  return resolve(p);
}

/** Extrae texto plano de un contenido de mensaje del SDK. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c) =>
        c && typeof c === "object" && (c as { type?: string }).type === "text"
          ? String((c as { text?: unknown }).text ?? "")
          : "",
      )
      .join("");
  }
  return "";
}

/** Extrae el pensamiento de un contenido de mensaje del SDK (bloques `thinking`).
 *  Nunca se mezcla con `textOf`: el razonamiento se muestra aparte, plegado. */
function thinkingOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((c) =>
      c && typeof c === "object" && (c as { type?: string }).type === "thinking"
        ? String((c as { thinking?: unknown }).thinking ?? "")
        : "",
    )
    .filter((t) => t.trim().length > 0)
    .join("\n\n");
}

/** Texto plano de un resultado de herramienta (objetos incluidos). */
function resultText(r: unknown): string {
  if (typeof r === "string") return r;
  if (r == null) return "";
  try {
    return JSON.stringify(r, null, 2);
  } catch {
    return String(r);
  }
}

/** Recorta resultados enormes antes de cruzar el puente (un `bash` puede soltar
 *  miles de líneas y bloquear el render del chat). */
const MAX_RESULT_CHARS = 6000;
function truncateResult(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_RESULT_CHARS) return { text, truncated: false };
  return { text: text.slice(0, MAX_RESULT_CHARS), truncated: true };
}

type TranscriptEntry =
  | { kind?: "text"; role: string; text: string; thinking?: string; at?: number }
  | {
      kind: "tool";
      toolId: string;
      name: string;
      args?: unknown;
      isError?: boolean;
      result?: string;
      resultTruncated?: boolean;
      at?: number;
    };

/**
 * Transcripción del estado de la sesión: mensajes de usuario/asistente y, en el
 * orden real de ejecución, las herramientas (resueltas contra sus `toolResult`).
 */
function transcriptOf(s: AgentSession): TranscriptEntry[] {
  type Raw = {
    role?: string;
    content?: unknown;
    timestamp?: unknown;
    toolCallId?: string;
    isError?: boolean;
  };
  const raw = s.state.messages as unknown as Raw[];

  // Los resultados llegan después de la llamada: dos pasadas.
  const results = new Map<string, { text: string; isError: boolean }>();
  for (const m of raw) {
    if (m.role !== "toolResult") continue;
    results.set(String(m.toolCallId ?? ""), {
      text: resultText(m.content).replace(/^\s+|\s+$/g, ""),
      isError: Boolean(m.isError),
    });
  }

  const out: TranscriptEntry[] = [];
  for (const m of raw) {
    // `timestamp` del mensaje = epoch ms (el de la entrada JSONL es ISO).
    const at = typeof m.timestamp === "number" ? m.timestamp : undefined;
    if (m.role === "user") {
      out.push({ role: "user", text: textOf(m.content), at });
      continue;
    }
    if (m.role !== "assistant") continue;

    const text = textOf(m.content);
    const thinking = thinkingOf(m.content);
    if (text.trim().length > 0 || (thinking ?? "").trim().length > 0) {
      out.push({ role: "assistant", text, thinking, at });
    }
    const blocks = Array.isArray(m.content) ? (m.content as { type?: string }[]) : [];
    for (const c of blocks) {
      if (c.type !== "toolCall") continue;
      const call = c as unknown as { id?: string; name?: string; arguments?: unknown };
      const id = String(call.id ?? "");
      const res = results.get(id);
      const body = truncateResult(res?.text ?? "");
      out.push({
        kind: "tool",
        toolId: id,
        name: String(call.name ?? ""),
        args: call.arguments,
        isError: res?.isError ?? false,
        result: body.text || undefined,
        resultTruncated: body.truncated,
        at,
      });
    }
  }
  return out;
}

/**
 * Suscripción a los eventos internos del core de Pi y su re-mapeo al
 * protocolo del puente:
 *
 *   message_update (text_delta)     -> text_delta
 *   message_update (thinking_delta) -> thinking_delta
 *   tool_execution_start            -> tool_start
 *   tool_execution_end              -> tool_end
 *   agent_start / agent_settled     -> status busy/idle
 */
function bindEvents(s: AgentSession): void {
  if (unsubscribe) unsubscribe();
  unsubscribe = s.subscribe((event: AgentSessionEvent) => {
    const e = event as unknown as Record<string, any>;
    switch (e.type) {
      case "agent_start":
        busy = true;
        out({ type: "status", state: "busy" });
        break;
      case "agent_settled":
        busy = false;
        out({ type: "status", state: "idle" });
        out({ type: "agent_settled", aborted: !!e.aborted });
        // El core ya cerró el turno: refrescar contexto/gasto acumulado.
        if (session) out({ type: "stats", ...statsOf(session) });
        break;
      case "message_start":
        out({ type: "message_start", role: e.message?.role });
        break;
      case "message_update": {
        const a = e.assistantMessageEvent;
        if (a?.type === "text_delta") out({ type: "text_delta", delta: a.delta });
        else if (a?.type === "thinking_delta") out({ type: "thinking_delta", delta: a.delta });
        break;
      }
      case "message_end":
        out({
          type: "message_end",
          role: e.message?.role,
          text: textOf((e.message as { content?: unknown })?.content),
          thinking: thinkingOf((e.message as { content?: unknown })?.content),
          at: (e.message as { timestamp?: unknown })?.timestamp,
        });
        // Tras cada respuesta del modelo cambian los tokens y el contexto usado.
        if (e.message?.role === "assistant" && session) {
          out({ type: "stats", ...statsOf(session) });
        }
        break;
      case "tool_execution_start":
        out({ type: "tool_start", id: e.toolCallId, name: e.toolName, args: e.args });
        break;
      case "tool_execution_update":
        out({ type: "tool_update", id: e.toolCallId, name: e.toolName, partialResult: e.partialResult });
        break;
      case "tool_execution_end":
        const body = truncateResult(resultText(e.result));
        out({
          type: "tool_end",
          id: e.toolCallId,
          name: e.toolName,
          isError: !!e.isError,
          durationMs: e.durationMs,
          result: body.text,
          resultTruncated: body.truncated,
        });
        break;
      default:
        break;
    }
  });
}

/**
 * Estadísticas de la sesión tal como las enseña el CLI de Pi: consumo de
 * contexto, tokens (con caché) y gasto acumulado. `getSessionStats()` las
 * calcula el propio core; aquí solo se copian a JSON plano.
 */
function statsOf(s: AgentSession): Record<string, unknown> {
  const st = s.getSessionStats();
  return {
    sessionFile: st.sessionFile ?? null,
    sessionId: st.sessionId,
    userMessages: st.userMessages,
    assistantMessages: st.assistantMessages,
    toolCalls: st.toolCalls,
    toolResults: st.toolResults,
    totalMessages: st.totalMessages,
    tokens: st.tokens,
    cost: st.cost,
    contextUsage: st.contextUsage ?? null,
  };
}

function disposeSession(): void {
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  if (session) {
    try {
      session.dispose();
    } catch {
      /* noop */
    }
    session = null;
  }
  busy = false;
}

async function makeSession(workspace: string, mode: SessionMode): Promise<void> {
  const ws = expandHome(workspace);
  const sessionManager =
    mode.kind === "open"
      ? SessionManager.open(mode.path)
      : mode.kind === "continue"
        ? SessionManager.continueRecent(ws)
        : SessionManager.create(ws);

  const { session: s, modelFallbackMessage } = await createAgentSession({
    cwd: ws,
    sessionManager,
  });
  if (modelFallbackMessage) out({ type: "warn", message: modelFallbackMessage });
  session = s;
  bindEvents(s);
  out({
    type: "ready",
    sessionId: s.sessionId,
    sessionFile: s.sessionFile ?? null,
    model: s.model ? s.model.id : null,
    thinkingLevel: s.thinkingLevel,
    tools: s.getActiveToolNames(),
    transcript: transcriptOf(s),
    stats: statsOf(s),
  });
}

async function handlePrompt(text: string, behavior?: "steer" | "followUp"): Promise<void> {
  if (!session) {
    out({ type: "error", message: "No active session. Call init first." });
    return;
  }
  // Si ya hay una ejecución en curso, el SDK exige declarar la intención.
  const options = busy ? { streamingBehavior: (behavior ?? "followUp") as "steer" | "followUp" } : undefined;
  try {
    await session.prompt(text, options);
  } catch (err) {
    out({ type: "error", message: String((err as Error)?.message ?? err) });
  }
}

const rl = createInterface({ input: process.stdin });

rl.on("line", (line: string) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let cmd: Record<string, any>;
  try {
    cmd = JSON.parse(trimmed);
  } catch {
    log("línea no-JSON ignorada");
    return;
  }

  inFlight++;
  (async () => {
    try {
      switch (cmd.cmd) {
        case "init":
        case "new_session": {
          disposeSession();
          await makeSession(String(cmd.workspace ?? "~"), { kind: "new" });
          break;
        }
        case "open_session": {
          disposeSession();
          await makeSession(String(cmd.cwd || cmd.workspace || "~"), {
            kind: "open",
            path: String(cmd.path),
          });
          break;
        }
        case "prompt":
          await handlePrompt(String(cmd.text ?? ""), cmd.behavior);
          break;
        case "abort":
          if (session) {
            await session.abort();
            out({ type: "stats", ...statsOf(session) });
          }
          break;
        case "get_stats":
          if (!session) throw new Error("No active session.");
          out({ type: "stats", ...statsOf(session) });
          break;
        case "list_sessions": {
          const sessions = await SessionManager.list(expandHome(String(cmd.workspace ?? "~")));
          out({
            type: "sessions",
            sessions: sessions.map((s) => ({
              path: s.path,
              id: s.id,
              cwd: s.cwd,
              name: s.name,
              created: s.created instanceof Date ? s.created.toISOString() : String(s.created),
              modified: s.modified instanceof Date ? s.modified.toISOString() : String(s.modified),
              messageCount: s.messageCount,
              firstMessage: s.firstMessage,
            })),
          });
          break;
        }
        case "list_models": {
          if (!session) throw new Error("No active session.");
          const available = await session.modelRuntime.getAvailable();
          out({
            type: "models",
            current: session.model
              ? { provider: session.model.provider, id: session.model.id }
              : null,
            models: available.map((m) => ({
              provider: m.provider,
              id: m.id,
              name: m.name,
              reasoning: m.reasoning,
              input: m.input,
              contextWindow: m.contextWindow,
              maxTokens: m.maxTokens,
              cost: m.cost ? { input: m.cost.input, output: m.cost.output } : undefined,
            })),
          });
          break;
        }
        case "set_model": {
          if (!session) throw new Error("No active session.");
          if (busy) throw new Error("No se puede cambiar de modelo mientras el agente está ocupado.");
          const m = session.modelRuntime.getModel(String(cmd.provider), String(cmd.id));
          if (!m) throw new Error(`Modelo no encontrado: ${cmd.provider}/${cmd.id}`);
          await session.setModel(m);
          out({
            type: "model_changed",
            provider: m.provider,
            id: m.id,
            thinkingLevel: session.thinkingLevel,
          });
          break;
        }
        case "get_thinking":
        case "set_thinking": {
          if (!session) throw new Error("No active session.");
          if (cmd.cmd === "set_thinking") {
            if (busy) throw new Error("No se puede cambiar el nivel de thinking mientras el agente está ocupado.");
            session.setThinkingLevel(cmd.level);
          }
          out({
            type: "thinking_state",
            level: session.thinkingLevel,
            available: session.getAvailableThinkingLevels(),
          });
          break;
        }
        case "list_projects": {
          // Proyectos = cwd distintos de todas las sesiones guardadas, más recientes primero.
          const all = await SessionManager.listAll();
          const byCwd = new Map<string, { cwd: string; sessionCount: number; modified: string }>();
          for (const s of all) {
            if (!s.cwd) continue;
            const mod = s.modified instanceof Date ? s.modified.toISOString() : String(s.modified);
            const cur = byCwd.get(s.cwd);
            if (!cur) byCwd.set(s.cwd, { cwd: s.cwd, sessionCount: 1, modified: mod });
            else {
              cur.sessionCount++;
              if (mod > cur.modified) cur.modified = mod;
            }
          }
          const projects = [...byCwd.values()].sort((a, b) => b.modified.localeCompare(a.modified));
          out({ type: "projects", home: homedir(), projects });
          break;
        }
        case "shutdown":
          shuttingDown = true;
          disposeSession();
          maybeExit();
          break;
        default:
          out({ type: "error", message: `comando desconocido: ${String(cmd.cmd)}` });
      }
    } catch (err) {
      out({ type: "error", message: String((err as Error)?.message ?? err) });
    } finally {
      inFlight--;
      maybeExit();
    }
  })();
});

rl.on("close", () => {
  log("stdin cerrado, apagando (graceful)");
  shuttingDown = true;
  disposeSession();
  maybeExit();
});

log("pi-bridge listo (esperando comandos en stdin)");
