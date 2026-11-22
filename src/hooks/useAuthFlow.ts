import { useCallback, useEffect, useRef, useState } from "react";
import { onPiEvent, pi } from "../lib/pi";
import type {
  AuthDonePayload,
  AuthEventPayload,
  AuthKeyCheckedPayload,
  AuthPromptPayload,
  AuthProviderInfo,
  AuthType,
} from "../types";

/**
 * Estado de un inicio de sesión (equivalente a `/login` del CLI).
 *
 * Vive aquí y no en `App` por decisión D-L16 (b): es estado transitorio, local
 * al diálogo de Ajustes. `App` solo recibe `onAuthChanged` para recargar
 * modelos y thinking cuando cambian las credenciales.
 */
export interface AuthFlow {
  authId: number;
  provider: string;
  providerName: string;
  authType: AuthType;
  /** `true` si la clave se puede comprobar antes de guardarla (D-L10 b). */
  canCheckKey: boolean;
  /** Pregunta pendiente; `null` entre pasos o cuando el flujo terminó. */
  prompt: AuthPromptPayload | null;
  /** Avisos del flujo (`progress`, `auth_url`, `device_code`, `info`). */
  events: AuthEventPayload[];
  /** Resultado final; `null` mientras el flujo sigue vivo. */
  done: AuthDonePayload | null;
}

export interface AuthFlowApi {
  /** Proveedores con su estado; `null` hasta la primera respuesta. */
  providers: AuthProviderInfo[] | null;
  /** Fallo al leer la lista de proveedores. */
  listError: string | null;
  loading: boolean;
  /** Último rechazo de `auth_login` / `auth_logout` (sin diálogo de por medio). */
  actionError: string | null;
  /** Proveedor cuyo logout está en curso (para deshabilitar su botón). */
  pendingLogout: string | null;
  /** Inicio de sesión en curso o terminado y aún abierto. */
  flow: AuthFlow | null;
  /** `true` mientras el sidecar tiene un login activo (`prompt`/`secret` pendiente). */
  activeLogin: boolean;
  /** Comprobación de la clave en curso (D-L10 b). */
  checking: boolean;
  /** Último resultado de comprobar la clave pendiente (se pinta en el diálogo). */
  checkResult: AuthKeyCheckedPayload | null;
  /** `true` si la clave del flujo actual se comprobó antes de guardarla. */
  keyValidated: boolean;
  refresh: () => void;
  login: (provider: string, authType: AuthType) => void;
  /** Envía la respuesta sin comprobarla (prompts que no son clave, o saltarse la prueba). */
  answer: (promptId: number, value: string) => void;
  /**
   * Comprueba la clave con una petición mínima y, **solo si responde bien**, la
   * envía al flujo para que se guarde. Si falla, la pregunta sigue abierta.
   */
  checkAndAnswer: (promptId: number, value: string) => void;
  cancel: () => void;
  logout: (provider: string) => void;
  /** Cierra el diálogo de login (solo cuando ya terminó). */
  closeFlow: () => void;
  clearActionError: () => void;
}

/** Tope de avisos guardados de un flujo (progress se repite mucho). */
const MAX_EVENTS = 8;

const errorOf = (err: unknown): string => String((err as Error)?.message ?? err);

/** Respuesta que espera el resultado de `auth_key_checked` antes de enviarse. */
interface PendingAnswer {
  authId: number;
  promptId: number;
  value: string;
}

export function useAuthFlow(onAuthChanged: () => void): AuthFlowApi {
  const [providers, setProviders] = useState<AuthProviderInfo[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingLogout, setPendingLogout] = useState<string | null>(null);
  const [flow, setFlow] = useState<AuthFlow | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<AuthKeyCheckedPayload | null>(null);
  const [keyValidated, setKeyValidated] = useState(false);

  /** Respuesta retenida hasta que responda la comprobación de la clave. */
  const pendingAnswer = useRef<PendingAnswer | null>(null);

  /** Callback en ref: no reinicia la suscripción a eventos en cada render. */
  const changed = useRef(onAuthChanged);
  changed.current = onAuthChanged;

  /** Limpia el estado transitorio de la comprobación de clave. */
  const resetCheck = useCallback(() => {
    pendingAnswer.current = null;
    setChecking(false);
    setCheckResult(null);
  }, []);

  const refresh = useCallback(() => {
    setLoading(true);
    pi.authList()
      .then((r) => {
        setProviders(r.providers ?? []);
        setListError(r.error ?? null);
      })
      .catch((err) => setListError(errorOf(err)))
      .finally(() => setLoading(false));
  }, []);

  /** El flujo cambió de estado: recarga la lista (estado real, no deducido). */
  const reloadAfterChange = useCallback(() => {
    refresh();
    changed.current();
  }, [refresh]);

  // Un solo listener: los eventos llegan por el bus de Tauri (`pi://event`).
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;

    onPiEvent((e) => {
      if (disposed) return;
      switch (e.type) {
        case "auth_started":
          resetCheck();
          setKeyValidated(false);
          setActionError(null);
          setFlow({
            authId: Number(e.authId),
            provider: String(e.provider ?? ""),
            providerName: String(e.providerName ?? e.provider ?? ""),
            authType: e.authType === "oauth" ? "oauth" : "api_key",
            canCheckKey: Boolean(e.canCheckKey),
            prompt: null,
            events: [],
            done: null,
          });
          break;

        case "auth_prompt": {
          const prompt = e as unknown as AuthPromptPayload;
          // Pregunta nueva: cualquier comprobación anterior ya no aplica.
          resetCheck();
          setFlow((f) => (f && f.authId === prompt.authId && !f.done ? { ...f, prompt } : f));
          break;
        }

        case "auth_prompt_closed":
          resetCheck();
          setFlow((f) =>
            f && f.authId === Number(e.authId) && f.prompt?.promptId === Number(e.promptId)
              ? { ...f, prompt: null }
              : f,
          );
          break;

        case "auth_event": {
          const event = e.event as AuthEventPayload | undefined;
          if (!event) break;
          setFlow((f) =>
            f && f.authId === Number(e.authId) && !f.done
              ? { ...f, events: [...f.events, event].slice(-MAX_EVENTS) }
              : f,
          );
          break;
        }

        case "auth_key_checked": {
          const result = e as unknown as AuthKeyCheckedPayload;
          setCheckResult(result);
          setChecking(false);
          const pending = pendingAnswer.current;
          if (!pending || pending.authId !== result.authId || pending.promptId !== result.promptId) {
            break;
          }
          pendingAnswer.current = null;
          if (!result.ok) break; // la pregunta sigue abierta para corregir la clave
          setKeyValidated(true);
          setFlow((f) =>
            f && f.authId === result.authId && f.prompt?.promptId === result.promptId
              ? { ...f, prompt: null }
              : f,
          );
          void pi
            .authAnswer(result.authId, result.promptId, pending.value)
            .catch((err) => setActionError(errorOf(err)));
          break;
        }

        case "auth_done": {
          const done = e as unknown as AuthDonePayload;
          resetCheck();
          // Un cierre voluntario no deja nada abierto ni muestra un error.
          if (done.cancelled) setFlow(null);
          else setFlow((f) => (f && f.authId === done.authId ? { ...f, prompt: null, done } : f));
          if (done.ok || done.saved) reloadAfterChange();
          else refresh();
          break;
        }

        case "auth_rejected":
          setPendingLogout(null);
          setActionError(String(e.error ?? "No se pudo completar la operación."));
          refresh();
          break;

        case "auth_logged_out":
          setPendingLogout(null);
          reloadAfterChange();
          break;

        case "bridge_exited":
          // El sidecar no sobrevive a un `pi_init`: el flujo se perdió.
          resetCheck();
          setFlow((f) =>
            f && !f.done
              ? {
                  ...f,
                  prompt: null,
                  done: {
                    authId: f.authId,
                    provider: f.provider,
                    ok: false,
                    error: "El motor se reinició; vuelve a intentarlo.",
                  },
                }
              : f,
          );
          setPendingLogout(null);
          break;

        default:
          break;
      }
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refresh, reloadAfterChange, resetCheck]);

  // Cerrar la ventana con un login activo: avisa al sidecar antes de salir.
  const flowRef = useRef<AuthFlow | null>(null);
  flowRef.current = flow;
  useEffect(() => {
    const onUnload = () => {
      const f = flowRef.current;
      if (f && !f.done) void pi.authCancel(f.authId).catch(() => undefined);
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  const login = useCallback((provider: string, authType: AuthType) => {
    setActionError(null);
    pi.authLogin(provider, authType).catch((err) => setActionError(errorOf(err)));
  }, []);

  const answer = useCallback((promptId: number, value: string) => {
    const f = flowRef.current;
    if (!f || f.prompt?.promptId !== promptId) return;
    // Cierra la pregunta de inmediato; el flujo abre la siguiente si toca.
    setFlow((cur) => (cur && cur.prompt?.promptId === promptId ? { ...cur, prompt: null } : cur));
    void pi.authAnswer(f.authId, promptId, value).catch((err) => setActionError(errorOf(err)));
  }, []);

  const checkAndAnswer = useCallback((promptId: number, value: string) => {
    const f = flowRef.current;
    if (!f || f.prompt?.promptId !== promptId) return;
    const key = value.trim();
    if (!key) return;
    pendingAnswer.current = { authId: f.authId, promptId, value: key };
    setChecking(true);
    setCheckResult(null);
    pi.authCheckKey(f.authId, promptId, f.provider, key).catch((err) => {
      pendingAnswer.current = null;
      setChecking(false);
      setCheckResult({
        authId: f.authId,
        promptId,
        provider: f.provider,
        ok: false,
        error: errorOf(err),
      });
    });
  }, []);

  const cancel = useCallback(() => {
    const f = flowRef.current;
    if (!f || f.done) return;
    resetCheck();
    void pi.authCancel(f.authId).catch((err) => setActionError(errorOf(err)));
  }, [resetCheck]);

  const logout = useCallback((provider: string) => {
    setActionError(null);
    setPendingLogout(provider);
    pi.authLogout(provider).catch((err) => {
      setPendingLogout(null);
      setActionError(errorOf(err));
    });
  }, []);

  const closeFlow = useCallback(() => {
    resetCheck();
    setKeyValidated(false);
    setFlow(null);
  }, [resetCheck]);

  const clearActionError = useCallback(() => setActionError(null), []);

  return {
    providers,
    listError,
    loading,
    actionError,
    pendingLogout,
    flow,
    /** El sidecar solo tiene login activo mientras el flujo no terminó (D-R5). */
    activeLogin: flow !== null && flow.done === null,
    checking,
    checkResult,
    keyValidated,
    refresh,
    login,
    answer,
    checkAndAnswer,
    cancel,
    logout,
    closeFlow,
    clearActionError,
  };
}
