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
  CredentialSynchronizationError,
  SessionManager,
  type AgentSession,
  type AgentSessionEvent,
  type ModelRuntime,
} from "@earendil-works/pi-coding-agent";
// Solo tipos: esbuild los borra, así que `pi-ai` no entra en el bundle.
import type { Api, AuthEvent, AuthInteraction, AuthPrompt, ImageContent, Model } from "@earendil-works/pi-ai";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { homedir } from "node:os";
// Solo la parte pura de los adjuntos: `src/lib/attachments.ts` trae `canvas` (navegador).
import { splitRefLine } from "../lib/attachmentsRefs";

type SessionMode =
  | { kind: "new" }
  | { kind: "continue" }
  | { kind: "open"; path: string };

let session: AgentSession | null = null;
let unsubscribe: (() => void) | null = null;
let busy = false;
let inFlight = 0;
let shuttingDown = false;

/**
 * Estado de los flujos de autenticación (equivalente a `/login` del CLI).
 *
 * Hay dos identificadores que no se mezclan: `authId` es un inicio de sesión
 * (solo uno activo a la vez) y `promptId` una pregunta dentro de él. Ambos
 * salen del mismo contador monótono.
 */
let authSeq = 0;

type PendingPrompt = {
  authId: number;
  kind: string;
  resolve: (value: string) => void;
  reject: (error: Error) => void;
};

/** Preguntas vivas por `promptId`. */
const pendingPrompts = new Map<number, PendingPrompt>();

type ActiveLogin = {
  authId: number;
  provider: string;
  controller: AbortController;
  /** Respuestas `secret` ya dadas, para redactarlas si aparecen en un error. */
  secrets: string[];
};

let activeLogin: ActiveLogin | null = null;

/**
 * Refresco del catálogo en curso (`refresh_models`). Uno solo a la vez y
 * cancelable al apagar: un `refresh()` colgado dejaría `inFlight > 0` y
 * `maybeExit()` nunca llegaría a salir (D-R4).
 */
let activeRefresh: AbortController | null = null;

/** Tope del refresco (el mismo de D-L13 b) y de la lectura posterior del catálogo. */
const REFRESH_TIMEOUT_MS = 15_000;
const REFRESH_READ_TIMEOUT_MS = 10_000;

/** Bloque `refresh` del evento `models` (D-R2); `list_models` no lo manda. */
type RefreshInfo = {
  /** Proveedores pedidos; vacío = todos los configurados (D-R6). */
  providers: string[];
  /** `Models.refresh()` no rechaza: los errores y la cancelación vienen aquí. */
  errors: { provider: string; message: string }[];
  aborted: boolean;
  elapsedMs: number;
};

function refreshTimeoutMs(raw: unknown): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? raw : REFRESH_TIMEOUT_MS;
  return Math.min(30_000, Math.max(1_000, n));
}

/** Una sola entrada `models` para el catálogo. */
function modelInfoOf(m: Model<Api>): Record<string, unknown> {
  return {
    provider: m.provider,
    id: m.id,
    name: m.name,
    reasoning: m.reasoning,
    input: m.input,
    contextWindow: m.contextWindow,
    maxTokens: m.maxTokens,
    cost: m.cost
      ? {
          input: m.cost.input,
          output: m.cost.output,
          cacheRead: m.cost.cacheRead,
          cacheWrite: m.cost.cacheWrite,
          tiers: m.cost.tiers,
        }
      : undefined,
  };
}

/**
 * Payload del evento `models`, compartido por `list_models` y `refresh_models`
 * (D-R2): el frontend usa el mismo `applyModels()` para los dos.
 */
function modelsEventOf(
  s: AgentSession,
  models: readonly Model<Api>[],
  refresh?: RefreshInfo,
): Record<string, unknown> {
  return {
    type: "models",
    current: s.model ? { provider: s.model.provider, id: s.model.id } : null,
    models: models.map(modelInfoOf),
    ...(refresh ? { refresh } : {}),
  };
}

/** Una sola pasada de cierre: no repetir el volcado ni salir dos veces. */
let exitGate: Promise<void> | null = null;

/**
 * Escrituras de credenciales en vuelo (p. ej. un refresh OAuth que ya gastó el
 * token de un solo uso). Desde 1.5.2 el runtime expone `settleCredentialWrites()`:
 * salir antes de que termine dejaría solo el token gastado en `auth.json`.
 * Con tope de 3 s para no colgar el cierre si la red está lenta.
 */
async function flushCredentials(): Promise<void> {
  const runtime = session?.modelRuntime;
  const settle = runtime?.settleCredentialWrites;
  if (typeof settle !== "function") return;
  try {
    await Promise.race([
      settle.call(runtime),
      new Promise<void>((resolve) => setTimeout(resolve, 3000)),
    ]);
  } catch {
    /* noop: el proceso va a salir igual */
  }
}

function maybeExit(): void {
  if (!shuttingDown || inFlight !== 0 || exitGate) return;
  exitGate = (async () => {
    await flushCredentials();
    disposeSession();
    process.exit(0);
  })();
}

const out = (evt: Record<string, unknown>): void => {
  process.stdout.write(JSON.stringify(evt) + "\n");
};

/**
 * Emite un evento-respuesta correlacionado con su comando (P5a de la auditoría):
 * Rust añade `reqId` a cada comando y este helper lo devuelve en el evento que
 * responde (`ready`, `models`, `model_changed`, `thinking_state`, `projects`,
 * `sessions`, `auth_providers`) y en los `error`. Así Rust enruta cada respuesta
 * por su canal y desaparece la regla «un solo comando de cada tipo a la vez» ni
 * el riesgo de que un `error` resuelva el oneshot de otro comando.
 * Los eventos de streaming (deltas, `stats`, `auth_*`) no llevan `reqId`.
 */
function reqOut(reqId: number | undefined, evt: Record<string, unknown>): void {
  out(reqId === undefined ? evt : { ...evt, reqId });
}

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

/**
 * Tope acumulado de base64 de imágenes en el payload `ready` (D-A6). El transcript
 * viaja entero por una línea JSON, así que una sesión con muchas imágenes podría
 * tardar demasiado al abrirse; lo que pasa del presupuesto se marca.
 */
const MAX_TRANSCRIPT_IMAGE_BYTES = 10 * 1024 * 1024;

/** Bloques `image` de un mensaje de usuario (el nombre real no está en el bloque). */
function imagesOf(
  content: unknown,
  budget: { left: number },
): { mimeType: string; data?: string; skipped?: boolean }[] {
  if (!Array.isArray(content)) return [];
  const items: { mimeType: string; data?: string; skipped?: boolean }[] = [];
  for (const c of content as { type?: string; data?: unknown; mimeType?: unknown }[]) {
    if (!c || c.type !== "image") continue;
    const data = String(c.data ?? "");
    const mimeType = String(c.mimeType ?? "image/png");
    if (!data) continue;
    if (data.length > budget.left) {
      items.push({ mimeType, skipped: true });
      continue;
    }
    budget.left -= data.length;
    items.push({ mimeType, data });
  }
  return items;
}

type TranscriptEntry =
  | {
      kind?: "text";
      role: string;
      text: string;
      thinking?: string;
      at?: number;
      images?: { name?: string; mimeType: string; data?: string; skipped?: boolean }[];
      files?: string[];
    }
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
  const imageBudget = { left: MAX_TRANSCRIPT_IMAGE_BYTES };
  for (const m of raw) {
    // `timestamp` del mensaje = epoch ms (el de la entrada JSONL es ISO).
    const at = typeof m.timestamp === "number" ? m.timestamp : undefined;
    if (m.role === "user") {
      const text = textOf(m.content);
      const images = imagesOf(m.content, imageBudget);
      // Las rutas de referencia están dentro del texto (el JSONL no guarda un campo
      // `files`), así que se reconstruyen con el mismo prefijo que usa el frontend.
      const files = splitRefLine(text).paths;
      out.push({
        role: "user",
        text,
        at,
        ...(images.length ? { images } : {}),
        ...(files.length ? { files } : {}),
      });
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

/**
 * Modelo por defecto de cada proveedor (D-L13 i).
 *
 * COPIA de `defaultModelPerProvider` de pi-coding-agent 1.6.0
 * (`dist/core/model-resolver.js:9`): no se reexporta desde el índice del
 * paquete y su `exports` solo permite `.` y `./rpc-entry`, así que no se puede
 * importar. Revisar al subir la versión del SDK.
 */
const DEFAULT_MODEL: Record<string, string> = {
  "amazon-bedrock": "us.anthropic.claude-opus-5-5",
  "ant-ling": "Ring-2.6-1T",
  anthropic: "claude-opus-5-5",
  openai: "gpt-6.2-sol",
  azure: "gpt-6.2-sol",
  "openai-codex": "gpt-6.2-sol",
  radius: "balanced",
  nvidia: "nvidia/nemotron-3.5-super-vl-120b-a12b",
  deepseek: "deepseek-v4-pro",
  google: "gemini-4-argon",
  "google-vertex": "gemini-4-argon",
  "github-copilot": "gpt-6.1-sol",
  openrouter: "moonshotai/kimi-k2.7-code",
  "vercel-ai-gateway": "zai/glm-5.3",
  xai: "grok-4.7",
  groq: "openai/gpt-oss-120b",
  cerebras: "gpt-oss-120b",
  zai: "glm-5.3",
  "zai-coding-cn": "glm-5.3",
  mistral: "devstral-medium-latest",
  minimax: "MiniMax-M3",
  "minimax-cn": "MiniMax-M3",
  moonshotai: "kimi-k2.7-code",
  "moonshotai-cn": "kimi-k2.7-code",
  huggingface: "moonshotai/Kimi-K2.7-Code",
  fireworks: "accounts/fireworks/models/kimi-k3",
  together: "moonshotai/Kimi-K3",
  baseten: "zai-org/GLM-5.3",
  opencode: "kimi-k2.7-code",
  "opencode-go": "kimi-k3.1-pro",
  "kimi-coding": "kimi-for-coding",
  meta: "muse-spark-1.3",
  "cloudflare-workers-ai": "@cf/moonshotai/kimi-k2.7-code",
  "cloudflare-ai-gateway": "workers-ai/@cf/moonshotai/kimi-k2.7-code",
  "qwen-token-plan": "qwen3.8-max",
  "qwen-token-plan-cn": "qwen3.8-max",
  "qwen-token-plan-individual": "qwen3.8-max",
  "qwen-token-plan-individual-cn": "qwen3.8-max",
  xiaomi: "mimo-v2.6-pro",
  "xiaomi-token-plan-cn": "mimo-v2.6-pro",
  "xiaomi-token-plan-ams": "mimo-v2.6-pro",
  "xiaomi-token-plan-sgp": "mimo-v2.6-pro",
};

/** Sustituye los secretos ya introducidos por `•••` en un texto de error. */
const redact = (text: string, secrets: string[]): string =>
  secrets.reduce((t, s) => (s ? t.split(s).join("•••") : t), text);

/**
 * Proveedores cuyo flujo de API key pide **varios** datos (o ninguno): comprobar
 * la clave antes de guardarla daría un falso negativo (p. ej. Cloudflare pide
 * además el account ID). Lista **negra** a propósito: un proveedor nuevo entra
 * por el camino normal y, si falla la comprobación, siempre se puede guardar sin
 * comprobar. Medido con pi-coding-agent 1.5.0 y revisado en 1.5.2 (anexo A del
 * plan de login).
 */
const CANNOT_PREVALIDATE = new Set([
  "amazon-bedrock",
  "google-vertex",
  "cloudflare-workers-ai",
  "cloudflare-ai-gateway",
]);

/**
 * Puente entre `AuthInteraction` del SDK (prompts + eventos) y el protocolo
 * JSON del sidecar. Cada prompt espera a un `auth_answer` de la UI.
 *
 * Un prompt puede cerrarse solo: el propio flujo aborta su `signal` cuando el
 * callback del navegador gana la carrera (`waitForCallbackOrManualInput`), y la
 * cancelación del login aborta todos los que estén vivos.
 */
function authInteraction(login: ActiveLogin): AuthInteraction {
  const { signal } = login.controller;
  return {
    signal,
    prompt(p: AuthPrompt): Promise<string> {
      // `addEventListener("abort")` no dispara si la señal YA estaba abortada.
      if (signal.aborted) return Promise.reject(new Error("Inicio de sesión cancelado"));
      if (p.signal?.aborted) return Promise.reject(new Error("Paso cancelado"));

      const promptId = ++authSeq;
      return new Promise<string>((resolve, reject) => {
        const cleanup = () => {
          p.signal?.removeEventListener("abort", onPromptAbort);
          signal.removeEventListener("abort", onLoginAbort);
        };
        const settle = (fn: () => void) => {
          if (!pendingPrompts.delete(promptId)) return;
          cleanup();
          fn();
        };
        const close = (reason: string) => {
          settle(() => {
            out({ type: "auth_prompt_closed", authId: login.authId, promptId });
            reject(new Error(reason));
          });
        };
        const onPromptAbort = () => close("Paso cancelado");
        const onLoginAbort = () => close("Inicio de sesión cancelado");

        pendingPrompts.set(promptId, {
          authId: login.authId,
          kind: p.type,
          resolve: (value) => settle(() => resolve(value)),
          reject: (error) => settle(() => reject(error)),
        });

        out({
          type: "auth_prompt",
          authId: login.authId,
          promptId,
          provider: login.provider,
          kind: p.type,
          message: p.message,
          placeholder: "placeholder" in p ? p.placeholder : undefined,
          options:
            p.type === "select"
              ? p.options.map((o) => ({ id: o.id, label: o.label, description: o.description }))
              : undefined,
        });

        p.signal?.addEventListener("abort", onPromptAbort, { once: true });
        signal.addEventListener("abort", onLoginAbort, { once: true });
      });
    },
    notify(event: AuthEvent): void {
      out({ type: "auth_event", authId: login.authId, provider: login.provider, event });
    },
  };
}

/**
 * Tras conectar: conserva el modelo actual si sigue disponible y, si no, elige
 * el del proveedor recién conectado (D-L6 b: solo la sesión, nunca los defaults
 * persistidos de la app).
 */
async function chooseModel(
  s: AgentSession,
  runtime: ModelRuntime,
  login: ActiveLogin,
): Promise<void> {
  const current = s.model;
  const usable = runtime.getAvailableSnapshot();
  if (current && usable.some((m) => m.provider === current.provider && m.id === current.id)) {
    return;
  }

  const candidates = usable.filter((m) => m.provider === login.provider);
  const preferred = DEFAULT_MODEL[login.provider];
  const pick = candidates.find((m) => m.id === preferred) ?? candidates[0];
  if (!pick) {
    out({
      type: "auth_event",
      authId: login.authId,
      provider: login.provider,
      event: { type: "info", message: "Sin modelos disponibles para este proveedor." },
    });
    return;
  }
  await s.setModel(pick);
  out({
    type: "model_changed",
    provider: pick.provider,
    id: pick.id,
    thinkingLevel: s.thinkingLevel,
  });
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

async function makeSession(workspace: string, mode: SessionMode, reqId?: number): Promise<void> {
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

  // Recursos cargados por el `DefaultResourceLoader` del SDK (skills de usuario,
  // proyecto, `.agents/skills` y paquetes). Se registran en stderr y viajan en
  // `ready` para la pestaña «Recursos» de Ajustes.
  const loaded = s.resourceLoader.getSkills();
  log(
    `skills: ${loaded.skills.length}${
      loaded.skills.length ? ` — ${loaded.skills.map((k) => `${k.name} (${sourceLabel(k)})`).join(", ")}` : ""
    }`,
  );
  for (const d of loaded.diagnostics) {
    log(`skill ${d.type}: ${d.message}${d.path ? ` · ${d.path}` : ""}`);
  }

  reqOut(reqId, {
    type: "ready",
    sessionId: s.sessionId,
    sessionFile: s.sessionFile ?? null,
    model: s.model ? s.model.id : null,
    thinkingLevel: s.thinkingLevel,
    tools: s.getActiveToolNames(),
    transcript: transcriptOf(s),
    stats: statsOf(s),
    skills: loaded.skills.map((k) => ({
      name: k.name,
      description: k.description,
      path: k.filePath,
      baseDir: k.baseDir,
      scope: k.sourceInfo.scope,
      source: k.sourceInfo.source,
      origin: k.sourceInfo.origin,
      disableModelInvocation: k.disableModelInvocation,
    })),
    skillDiagnostics: loaded.diagnostics.map((d) => ({
      type: d.type,
      message: d.message,
      path: d.path,
    })),
  });
}

/** Etiqueta corta del origen de una skill (paquete, usuario, proyecto…). */
function sourceLabel(skill: { sourceInfo: { scope: string; origin: string; source: string } }): string {
  const info = skill.sourceInfo;
  if (info.origin === "package") return info.source;
  return info.scope === "user" ? "usuario" : info.scope === "project" ? "proyecto" : "temporal";
}

/**
 * Prompt con adjuntos (D-A1 y D-A5). El texto ya lleva la línea de referencia
 * (`Archivo adjunto: …`), que compone el frontend para que el chat y el transcript
 * coincidan; aquí solo se añaden las imágenes inline del `PromptOptions`.
 * En steer/followUp el SDK encola y normaliza las imágenes al entregar.
 */
async function handlePrompt(
  text: string,
  behavior?: "steer" | "followUp",
  images?: { data: string; mimeType: string }[],
  files?: string[],
  reqId?: number,
): Promise<void> {
  if (!session) {
    reqOut(reqId, { type: "error", message: "No active session. Call init first." });
    return;
  }
  // Si ya hay una ejecución en curso, el SDK exige declarar la intención.
  const options: { streamingBehavior?: "steer" | "followUp"; images?: ImageContent[] } = {};
  if (busy) options.streamingBehavior = behavior ?? "followUp";
  if (images?.length) options.images = images.map((i) => ({ type: "image" as const, data: i.data, mimeType: i.mimeType }));
  // Solo cantidades: el base64 nunca se registra.
  log(`prompt: ${text.length} car., ${images?.length ?? 0} imágenes, ${files?.length ?? 0} ficheros`);
  try {
    await session.prompt(text, Object.keys(options).length ? options : undefined);
  } catch (err) {
    reqOut(reqId, { type: "error", message: String((err as Error)?.message ?? err) });
  }
}

/**
 * Ejecución directa de un comando de shell (`! comando`), como en el CLI de Pi.
 * No pasa por el modelo: llama a `session.executeBash`, que además guarda la
 * salida en el transcript (`recordBashResult`) para que entre en el contexto.
 * La UI detecta el prefijo `!` y lo envía por `pi_run_command` en vez de `prompt`.
 */
async function handleRunCommand(text: string, reqId?: number): Promise<void> {
  // Contrato de truncado (P5b de la auditoría, verificado en el SDK 1.6.0):
  // `executeBash` NO expone `maxBytes` (sus options solo son `excludeFromContext`,
  // `id` y `operations`); el core trunca a 50 KB por dentro (`DEFAULT_MAX_BYTES`
  // en `dist/core/tools/truncate.js`, con `fullOutputPath` para el resto). Nada
  // que fijar desde aquí: al subir el core, comprobar esa constante (paso 4 del
  // proceso de actualización de AGENTS.md).
  if (!session) {
    reqOut(reqId, { type: "error", message: "No active session. Call init first." });
    return;
  }
  const command = text.trim();
  if (!command) return;
  try {
    const result = await session.executeBash(command, (chunk) => {
      out({ type: "command_update", command, output: String(chunk ?? "") });
    });
    out({
      type: "command_done",
      command,
      exitCode: typeof result.exitCode === "number" ? result.exitCode : undefined,
      cancelled: Boolean(result.cancelled),
      truncated: Boolean(result.truncated),
      output: typeof result.output === "string" ? result.output : undefined,
    });
  } catch (err) {
    out({
      type: "command_done",
      command,
      exitCode: undefined,
      cancelled: false,
      truncated: false,
      output: String((err as Error)?.message ?? err),
    });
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
  // `reqId` de correlación (P5a): Rust lo añade a cada comando y las respuestas
  // lo devuelven con `reqOut`. Si no viene (drivers viejos), todo funciona como
  // antes: los eventos simplemente no llevan `reqId`.
  const reqId = typeof cmd.reqId === "number" ? cmd.reqId : undefined;
  (async () => {
    try {
      switch (cmd.cmd) {
        case "init":
        case "new_session": {
          // D-L14: con un login activo el runtime y el modelo capturados deben seguir siendo válidos.
          if (activeLogin) throw new Error("Hay un inicio de sesión en curso.");
          disposeSession();
          await makeSession(String(cmd.workspace ?? "~"), { kind: "new" }, reqId);
          break;
        }
        case "open_session": {
          if (activeLogin) throw new Error("Hay un inicio de sesión en curso.");
          disposeSession();
          await makeSession(
            String(cmd.cwd || cmd.workspace || "~"),
            {
              kind: "open",
              path: String(cmd.path),
            },
            reqId,
          );
          break;
        }
        case "prompt":
          if (activeLogin) throw new Error("Hay un inicio de sesión en curso.");
          await handlePrompt(
            String(cmd.text ?? ""),
            cmd.behavior,
            Array.isArray(cmd.images) ? cmd.images : undefined,
            Array.isArray(cmd.files) ? cmd.files : undefined,
            reqId,
          );
          break;
        case "run_command":
          if (activeLogin) throw new Error("Hay un inicio de sesión en curso.");
          await handleRunCommand(String(cmd.text ?? ""), reqId);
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
          reqOut(reqId, {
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
          reqOut(reqId, modelsEventOf(session, available));
          break;
        }
        case "refresh_models": {
          if (!session) throw new Error("No active session.");
          // D-R5: el login en curso ya ocupa la cola de credenciales del proveedor.
          if (activeLogin) throw new Error("Hay un inicio de sesión en curso.");
          // Un solo refresco a la vez (P5a): `activeRefresh` guarda UNA referencia;
          // un segundo refresco la sobrescribiría y el primer controlador quedaría
          // huérfano (`shutdown` no podría abortarlo e `inFlight` no llegaría a 0).
          // La guarda vivía en Rust (`any_pending`); ahora que las respuestas se
          // correlacionan por `reqId`, está aquí, donde vive el estado.
          if (activeRefresh) throw new Error("Ya hay un refresco del catálogo en curso.");
          const runtime = session.modelRuntime;
          const providers = Array.isArray(cmd.providers)
            ? cmd.providers.map((p: unknown) => String(p)).filter((p: string) => p.length > 0)
            : undefined;
          const timeoutMs = refreshTimeoutMs(cmd.timeoutMs);
          // D-R15: el refresco lo pide el usuario, así que se ignora la comprobación
          // de frescura del proveedor (`force`); sin eso devolvería la lista en caché.
          const force = cmd.force !== false;
          const controller = new AbortController();
          activeRefresh = controller;
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
          const startedAt = Date.now();
          let info: RefreshInfo;
          try {
            const refreshed = await runtime.refresh({ providers, force, signal });
            info = {
              providers: providers ?? [],
              errors: [...refreshed.errors.entries()].map(([provider, err]) => ({
                provider,
                message: String((err as Error)?.message ?? err),
              })),
              aborted: refreshed.aborted,
              elapsedMs: Date.now() - startedAt,
            };
          } finally {
            activeRefresh = null;
          }
          // Catálogo leído después del refresco, con su propio tope: si el refresco
          // se cortó, `getAvailable()` devuelve la última lista conocida.
          const available = await runtime.getAvailable(undefined, {
            signal: AbortSignal.timeout(REFRESH_READ_TIMEOUT_MS),
          });
          // Solo conteos: nunca nombres de proveedor con credencial en el log.
          log(
            `refresh_models: modelos=${available.length} errores=${info.errors.length} aborted=${info.aborted} ${info.elapsedMs}ms`,
          );
          reqOut(reqId, modelsEventOf(session, available, info));
          break;
        }
        case "set_model": {
          if (!session) throw new Error("No active session.");
          if (activeLogin) throw new Error("Hay un inicio de sesión en curso.");
          if (busy) throw new Error("No se puede cambiar de modelo mientras el agente está ocupado.");
          const m = session.modelRuntime.getModel(String(cmd.provider), String(cmd.id));
          if (!m) throw new Error(`Modelo no encontrado: ${cmd.provider}/${cmd.id}`);
          await session.setModel(m);
          reqOut(reqId, {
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
            if (activeLogin) throw new Error("Hay un inicio de sesión en curso.");
            if (busy) throw new Error("No se puede cambiar el nivel de thinking mientras el agente está ocupado.");
            session.setThinkingLevel(cmd.level);
          }
          reqOut(reqId, {
            type: "thinking_state",
            level: session.thinkingLevel,
            available: session.getAvailableThinkingLevels(),
          });
          break;
        }
        case "auth_list": {
          // Siempre responde con `auth_providers` (también cuando falla, con
          // `error` dentro del payload): es el evento que consume la UI del panel.
          // Con `reqId` (P5a) un `error` suelto ya no robaría el canal de otro
          // comando, pero el contrato de la UI no cambia.
          if (!session) {
            reqOut(reqId, {
              type: "auth_providers",
              providers: [],
              error: "La sesión todavía no está lista.",
            });
            break;
          }
          const rt = session.modelRuntime;
          try {
            // El estado sale de la instantánea de disponibilidad: sin este pase,
            // `getProviderAuthStatus` puede decir «sin configurar» aunque haya
            // credencial guardada. No usa red y no ejecuta logins.
            try {
              await rt.getAvailable();
            } catch {
              /* seguimos con la instantánea que haya */
            }
            const creds = new Map(
              (await rt.listCredentials()).map((c) => [c.providerId, c.type]),
            );
            reqOut(reqId, {
              type: "auth_providers",
              providers: rt.getProviders().map((p) => ({
                id: p.id,
                name: p.name,
                oauth: p.auth?.oauth
                  ? {
                      name: p.auth.oauth.name,
                      subscription: rt.isUsingSubscription(p.id),
                      loginLabel: p.auth.oauth.loginLabel,
                    }
                  : undefined,
                apiKey: p.auth?.apiKey ? { name: p.auth.apiKey.name } : undefined,
                // Síncrono y sin red: quién tiene credencial y por qué vía.
                status: rt.getProviderAuthStatus(p.id),
                credentialType: creds.get(p.id),
              })),
            });
          } catch (err) {
            reqOut(reqId, {
              type: "auth_providers",
              providers: [],
              error: String((err as Error)?.message ?? err),
            });
          }
          break;
        }
        case "auth_login": {
          const provider = String(cmd.provider ?? "");
          const authType: "oauth" | "api_key" =
            cmd.authType === "oauth" ? "oauth" : "api_key";
          const rejected = (error: string) =>
            out({ type: "auth_rejected", provider, error });

          if (!session) return rejected("La sesión todavía no está lista.");
          if (busy) return rejected("No se puede iniciar sesión mientras el agente está ocupado.");
          if (activeLogin) return rejected("Ya hay un inicio de sesión en curso.");

          // Runtime y ajustes capturados AHORA: el login dura minutos y no se
          // debe volver a leer la variable global después de un `await`.
          const s = session;
          const runtime = s.modelRuntime;
          const settings = s.settingsManager;
          const info = runtime.getProvider(provider);
          const supported =
            authType === "oauth" ? !!info?.auth?.oauth : !!info?.auth?.apiKey?.login;
          if (!info || !supported) return rejected("Este proveedor no admite ese método de acceso.");

          const login: ActiveLogin = {
            authId: ++authSeq,
            provider,
            controller: new AbortController(),
            secrets: [],
          };
          activeLogin = login;
          out({
            type: "auth_started",
            authId: login.authId,
            provider,
            providerName: info.name,
            authType,
            // La UI puede ofrecer «Probar y guardar» en los `secret` del flujo.
            canCheckKey: authType === "api_key" && !CANNOT_PREVALIDATE.has(provider),
          });

          try {
            const cred = await runtime.login(provider, authType, authInteraction(login), {
              // D-L9: el mismo id de dispositivo que el CLI.
              getDeviceId: () => settings.getOrCreateDeviceId(),
              // D-L11: `agentName` omitido a propósito (identidad de Pi por defecto).
            });
            log(`auth: credencial guardada (${provider}, ${cred.type})`);

            // D-L13 b: esperar el catálogo dinámico (máx. 15 s, cancelable).
            const refreshed = await runtime.refresh({
              providers: [provider],
              signal: AbortSignal.any([
                login.controller.signal,
                AbortSignal.timeout(15_000),
              ]),
            });
            log(
              `auth: catálogo refrescado (${provider}, errores=${refreshed.errors.size}, aborted=${refreshed.aborted})`,
            );
            if (login.controller.signal.aborted) throw new Error("Inicio de sesión cancelado");

            await chooseModel(s, runtime, login);
            log(`auth: modelo tras conectar = ${s.model?.provider ?? "-"}/${s.model?.id ?? "-"}`);
            out({
              type: "auth_done",
              authId: login.authId,
              provider,
              ok: true,
              credentialType: cred.type,
              status: runtime.getProviderAuthStatus(provider),
            });
          } catch (err) {
            const message = redact(String((err as Error)?.message ?? err), login.secrets);
            if (login.controller.signal.aborted) {
              out({ type: "auth_done", authId: login.authId, provider, ok: false, cancelled: true });
            } else if (err instanceof CredentialSynchronizationError) {
              // La credencial SÍ quedó guardada: solo falló la sincronización del catálogo.
              out({
                type: "auth_done",
                authId: login.authId,
                provider,
                ok: false,
                saved: true,
                error: message,
              });
            } else {
              out({
                type: "auth_done",
                authId: login.authId,
                provider,
                ok: false,
                error: message,
              });
            }
          } finally {
            activeLogin = null;
            for (const [id, p] of pendingPrompts) {
              if (p.authId === login.authId) pendingPrompts.delete(id);
            }
          }
          break;
        }
        case "auth_answer": {
          // El valor de un secreto no se registra nunca (ni aquí ni en Rust).
          const promptId = Number(cmd.promptId);
          const authId = Number(cmd.authId);
          const p = pendingPrompts.get(promptId);
          if (!p || p.authId !== authId) break;
          // El borrado del mapa lo hace `settle()` dentro de `resolve` (si se
          // borrara aquí, `settle` no encontraría la entrada y no resolvería).
          const value = String(cmd.value ?? "");
          if (p.kind === "secret" && value) activeLogin?.secrets.push(value);
          p.resolve(value);
          break;
        }
        case "auth_cancel": {
          // Solo hay un login activo, así que el `authId` es opcional: si no
          // viene (o viene `null`), se cancela el que haya. Si viene, tiene que
          // casar. (El comando Rust no lo enviaba y la comparación con NaN hacía
          // que cancelar desde la ✕ y con Esc se ignorara.)
          const id = cmd.authId == null ? null : Number(cmd.authId);
          if (activeLogin && (id === null || activeLogin.authId === id)) {
            activeLogin.controller.abort();
          }
          break;
        }
        case "auth_logout": {
          const provider = String(cmd.provider ?? "");
          const rejected = (error: string) =>
            out({ type: "auth_rejected", provider, error });

          if (!session) return rejected("La sesión todavía no está lista.");
          if (busy) return rejected("No se puede desconectar mientras el agente está ocupado.");
          if (activeLogin) return rejected("Hay un inicio de sesión en curso.");

          const s = session;
          // D-L12 c: sin cambios silenciosos de modelo; hay que cambiar antes.
          if (s.model?.provider === provider) {
            const name = s.modelRuntime.getProvider(provider)?.name ?? provider;
            return rejected(`Cambia de modelo antes de desconectar ${name}.`);
          }
          try {
            await s.modelRuntime.logout(provider);
            out({
              type: "auth_logged_out",
              provider,
              status: s.modelRuntime.getProviderAuthStatus(provider),
            });
          } catch (err) {
            rejected(String((err as Error)?.message ?? err));
          }
          break;
        }
        case "auth_check_key": {
          // D-L10 (b) revisado: la clave se comprueba **antes de guardarla**. Es una
          // petición mínima (1 token) que lleva la clave como `apiKey` de ESA
          // petición (override): el runtime no toca `auth.json` ni la cola de
          // credenciales del login, que está esperando este mismo prompt. Si la
          // comprobación falla, no se guarda nada.
          const provider = String(cmd.provider ?? "");
          const authId = Number(cmd.authId ?? 0);
          const promptId = Number(cmd.promptId ?? 0);
          const key = String(cmd.key ?? "");
          const done = (ok: boolean, error?: string, extra: Record<string, unknown> = {}) =>
            out({ type: "auth_key_checked", authId, promptId, provider, ok, error, ...extra });

          if (!session) return done(false, "La sesión todavía no está lista.");
          const login = activeLogin;
          if (!login || login.authId !== authId) {
            return done(false, "No hay un inicio de sesión en curso.");
          }
          if (login.provider !== provider) {
            return done(false, "El proveedor no coincide con el inicio de sesión.");
          }
          // La pregunta tiene que seguir abierta: si el flujo la cerró, no se
          // comprueba nada (el resultado ya no se podría usar).
          const prompt = pendingPrompts.get(promptId);
          if (!prompt || prompt.authId !== login.authId) {
            return done(false, "La pregunta ya no está abierta.");
          }
          if (CANNOT_PREVALIDATE.has(provider)) {
            return done(false, "Este proveedor pide más datos; la clave se guarda sin comprobar.");
          }
          // Se recuerda para redactarla si el proveedor la repite en un error.
          if (key && !login.secrets.includes(key)) login.secrets.push(key);

          const s = session;
          const rt = s.modelRuntime;
          try {
            // Catálogo en caché: no depende de credenciales ni hace red.
            const models = rt.getModels(provider);
            const pick = models.find((m) => m.id === DEFAULT_MODEL[provider]) ?? models[0];
            if (!pick) return done(false, "No hay modelos en caché para este proveedor.");

            const signal = AbortSignal.timeout(30_000);
            const start = Date.now();
            log(`auth_check_key: petición mínima a ${pick.provider}/${pick.id}`);
            try {
              // `completeSimple` NO rechaza en errores del proveedor: los devuelve
              // como `AssistantMessage` con `stopReason: "error"`. Hay que mirar el
              // resultado, o una clave inválida (401) pasaría por buena.
              // `maxTokens: 1` y `stopReason: "length"` = éxito (respuesta recortada).
              const reply = await rt.completeSimple(
                pick,
                { messages: [{ role: "user", content: "ping", timestamp: Date.now() }] },
                // `sessionId`: algunos proveedores (opencode-go) enrutan por sesión
                // (`x-opencode-session`) y rechazan la petición sin la cabecera.
                { maxTokens: 1, signal, apiKey: key, sessionId: s.sessionId },
              );
              const extra = { model: pick.id, latencyMs: Date.now() - start };
              if (reply.stopReason === "error") {
                done(false, redact(reply.errorMessage || "El proveedor rechazó la clave.", login.secrets), extra);
              } else if (reply.stopReason === "aborted") {
                done(
                  false,
                  signal.aborted ? "La comprobación agotó el tiempo (30 s)." : "Comprobación cancelada.",
                  extra,
                );
              } else {
                done(true, undefined, extra);
              }
            } catch (err) {
              const message = signal.aborted
                ? "La comprobación agotó el tiempo (30 s)."
                : String((err as Error)?.message ?? err);
              done(false, redact(message, login.secrets), {
                model: pick.id,
                latencyMs: Date.now() - start,
              });
            }
          } catch (err) {
            done(false, redact(String((err as Error)?.message ?? err), login.secrets));
          }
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
          reqOut(reqId, { type: "projects", home: homedir(), projects });
          break;
        }
        case "shutdown":
          shuttingDown = true;
          // Un login colgado impediría que `maybeExit()` llegue a inFlight === 0.
          activeLogin?.controller.abort();
          // Igual con un refresco de catálogo en curso (D-R4).
          activeRefresh?.abort();
          maybeExit();
          break;
        default:
          reqOut(reqId, { type: "error", message: `comando desconocido: ${String(cmd.cmd)}` });
      }
    } catch (err) {
      reqOut(reqId, { type: "error", message: String((err as Error)?.message ?? err) });
    } finally {
      inFlight--;
      maybeExit();
    }
  })();
});

rl.on("close", () => {
  log("stdin cerrado, apagando (graceful)");
  shuttingDown = true;
  // Cancela el login activo para que `maybeExit()` no espere a `inFlight`.
  activeLogin?.controller.abort();
  activeRefresh?.abort();
  maybeExit();
});

log("pi-bridge listo (esperando comandos en stdin)");
