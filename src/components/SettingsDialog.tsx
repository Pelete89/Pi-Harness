import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { Minus, Plus, RotateCcw, X } from "lucide-react";
import { DEFAULT_FONT, FONT_STEPS } from "../lib/prefs";
import type { AuthFlowApi } from "../hooks/useAuthFlow";
import type { SessionResources } from "../types";
import LoginDialog from "./LoginDialog";
import ProvidersPanel from "./ProvidersPanel";
import ResourcesPanel from "./ResourcesPanel";

type Tab = "general" | "providers" | "resources";

interface Props {
  open: boolean;
  onClose: () => void;
  font: number;
  onFont: (percent: number) => void;
  /** Estado de los flujos de login (hook `useAuthFlow`, vive en `App`). */
  auth: AuthFlowApi;
  /** Motivo por el que ahora mismo no se puede iniciar sesión (`null` = sí). */
  authBlockReason: string | null;
  /** Skills cargadas y sus diagnósticos (payload `ready` del sidecar); `null` antes del primer `ready`. */
  resources: SessionResources | null;
  /** Workspace de la sesión (para explicar de dónde salen las skills de proyecto). */
  workspace: string;
}

/**
 * Diálogo de ajustes de la app. Se abre desde el menú `⋮` y se cierra con
 * `Esc` o clic fuera.
 *
 * Pestañas: **General** (tamaño de fuente) y **Proveedores** (`/login`: OAuth y
 * API keys). Con un inicio de sesión abierto, este diálogo no se cierra: el
 * modal de login es de primer nivel y consume `Esc` (§8.4 del plan de login).
 */
export default function SettingsDialog({
  open,
  onClose,
  font,
  onFont,
  auth,
  authBlockReason,
  resources,
  workspace,
}: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<Tab>("general");
  const loginOpen = auth.flow !== null;

  // La versión de la app se ve en el pie (antes no se mostraba en ningún sitio).
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    if (!open || version !== null) return;
    let alive = true;
    void getVersion()
      .then((v) => {
        if (alive) setVersion(v);
      })
      .catch(() => {
        // Sin Tauri (navegador): se deja vacío.
      });
    return () => {
      alive = false;
    };
  }, [open, version]);

  // Al abrir la pestaña de proveedores se lee el estado real (auth.json).
  useEffect(() => {
    if (open && tab === "providers") auth.refresh();
  }, [open, tab, auth.refresh]);

  // Escape cierra (salvo que haya un login abierto: lo consume su diálogo).
  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || loginOpen) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, loginOpen]);

  if (!open) return null;

  const index = FONT_STEPS.indexOf(font);
  const step = (dir: -1 | 1) => {
    const next = FONT_STEPS[Math.min(FONT_STEPS.length - 1, Math.max(0, index + dir))];
    if (next != null) onFont(next);
  };

  const tabClass = (t: Tab) =>
    `-mb-px border-b-2 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-widest transition ${
      tab === t
        ? "border-amber-500 text-amber-400"
        : "border-transparent text-zinc-500 hover:text-zinc-300"
    }`;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm"
      onMouseDown={(e) => {
        // Con un login abierto, el clic en su modal no debe cerrar Ajustes.
        if (loginOpen) return;
        if (!panelRef.current?.contains(e.target as Node)) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Ajustes"
        tabIndex={-1}
        className="flex max-h-[85vh] w-[min(92vw,560px)] flex-col rounded border border-zinc-700 bg-zinc-900 shadow-2xl shadow-black/60 outline-none"
      >
        {/* Cabecera */}
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-2.5">
          <div className="font-mono text-xs tracking-widest text-zinc-400">
            AJUSTES<span className="text-amber-500"> // </span>PI
          </div>
          <button
            onClick={onClose}
            disabled={loginOpen}
            title={loginOpen ? "Hay un inicio de sesión en curso" : "Cerrar (ESC)"}
            className="rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-400 disabled:cursor-not-allowed disabled:text-zinc-700 disabled:hover:bg-transparent"
          >
            <X size={14} />
          </button>
        </div>

        {/* Pestañas */}
        <div role="tablist" aria-label="Secciones de ajustes" className="flex gap-1 border-b border-zinc-800 px-3">
          <button role="tab" aria-selected={tab === "general"} onClick={() => setTab("general")} className={tabClass("general")}>
            General
          </button>
          <button role="tab" aria-selected={tab === "providers"} onClick={() => setTab("providers")} className={tabClass("providers")}>
            Proveedores
          </button>
          <button role="tab" aria-selected={tab === "resources"} onClick={() => setTab("resources")} className={tabClass("resources")}>
            Recursos
          </button>
        </div>

        {tab === "general" ? (
          /* Tamaño de fuente */
          <div className="space-y-3 overflow-y-auto overscroll-contain px-4 py-4">
            <div className="flex items-center justify-between">
              <label className="font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-500">
                Tamaño de fuente
              </label>
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs tabular-nums text-amber-400">{font}%</span>
                {font !== DEFAULT_FONT && (
                  <button
                    onClick={() => onFont(DEFAULT_FONT)}
                    title={`Volver al ${DEFAULT_FONT} %`}
                    className="rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-400"
                  >
                    <RotateCcw size={12} />
                  </button>
                )}
              </div>
            </div>

            {/* Muestra del tamaño elegido */}
            <div className="rounded border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm leading-relaxed text-zinc-300">
              El veloz murciélago hindú comía feliz cardillo y kiwi · 0123456789
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={() => step(-1)}
                disabled={index <= 0}
                title="Reducir"
                className="flex items-center justify-center rounded border border-zinc-800 bg-zinc-950/60 px-2 py-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-amber-400 disabled:cursor-not-allowed disabled:text-zinc-700 disabled:hover:bg-zinc-950/60"
              >
                <Minus size={12} />
              </button>
              <div role="radiogroup" aria-label="Tamaño de fuente" className="flex flex-1 gap-1">
                {FONT_STEPS.map((v) => {
                  const active = v === font;
                  return (
                    <button
                      key={v}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => onFont(v)}
                      className={`flex-1 rounded border px-1 py-1.5 font-mono text-[0.6875rem] tabular-nums transition ${
                        active
                          ? "border-amber-500/60 bg-amber-500/10 text-amber-400"
                          : "border-zinc-800 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-300"
                      }`}
                    >
                      {v}
                    </button>
                  );
                })}
              </div>
              <button
                onClick={() => step(1)}
                disabled={index >= FONT_STEPS.length - 1}
                title="Aumentar"
                className="flex items-center justify-center rounded border border-zinc-800 bg-zinc-950/60 px-2 py-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-amber-400 disabled:cursor-not-allowed disabled:text-zinc-700 disabled:hover:bg-zinc-950/60"
              >
                <Plus size={12} />
              </button>
            </div>

            <p className="font-mono text-[0.6875rem] leading-relaxed text-zinc-600">
              Se guarda al instante y se aplica a toda la app. El tema se cambia en el menú de
              opciones.
            </p>
          </div>
        ) : tab === "providers" ? (
          <ProvidersPanel auth={auth} blockReason={authBlockReason} />
        ) : (
          <ResourcesPanel resources={resources} workspace={workspace} />
        )}

        {/* Pie: versión a la izquierda, aviso de Esc a la derecha */}
        <div className="flex items-center justify-between border-t border-zinc-800 px-4 py-2 font-mono text-[0.625rem] tracking-widest text-zinc-600">
          <span>{version ? `v${version}` : ""}</span>
          <span>ESC PARA CERRAR</span>
        </div>
      </div>

      {/* Login: modal de primer nivel, por encima de Ajustes. */}
      {auth.flow && (
        <LoginDialog
          flow={auth.flow}
          checking={auth.checking}
          checkResult={auth.checkResult}
          keyValidated={auth.keyValidated}
          onAnswer={auth.answer}
          onCheckAndAnswer={auth.checkAndAnswer}
          onCancel={auth.cancel}
          onClose={auth.closeFlow}
          onRetry={() => auth.login(auth.flow!.provider, auth.flow!.authType)}
        />
      )}
    </div>
  );
}
