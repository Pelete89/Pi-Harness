/**
 * Ajustes del shell de opencode con dos pestañas: **General** (tamaño de fuente y
 * el ajuste «solo gratis» de V6) y **Proveedores** (`ProvidersPanel`, fase V6).
 * El **tema** vive en el menú `⋮` (conmutador compartido con Pi) para no tener dos
 * controles del mismo valor; la fuente se guarda con `lib/prefs.ts`, compartida.
 */

import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { Plug, Server, Type, X } from "lucide-react";
import type { OcClient } from "./lib/api";
import { FONT_STEPS } from "../lib/prefs";
import McpPanel from "./McpPanel";
import ProvidersPanel from "./ProvidersPanel";

type Tab = "general" | "providers" | "mcp";

interface Props {
  open: boolean;
  onClose: () => void;
  font: number;
  onFont: (percent: number) => void;
  client: OcClient | null;
  directory: string | null;
  freeOnly: boolean;
  onFreeOnly: (value: boolean) => void;
  /** Tras conectar/desconectar un proveedor: recargar modelos. */
  onProvidersChanged: () => void;
}

export default function SettingsDialog({
  open,
  onClose,
  font,
  onFont,
  client,
  directory,
  freeOnly,
  onFreeOnly,
  onProvidersChanged,
}: Props) {
  const [tab, setTab] = useState<Tab>("general");

  // La versión de la app se ve al final del diálogo (antes no se mostraba).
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

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const index = FONT_STEPS.indexOf(font);
  const step = (dir: -1 | 1) => {
    const next = FONT_STEPS[Math.min(FONT_STEPS.length - 1, Math.max(0, index + dir))];
    if (next != null) onFont(next);
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm"
      onMouseDown={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Ajustes"
        onMouseDown={(e) => e.stopPropagation()}
        className={`rounded border border-zinc-700 bg-zinc-900 shadow-2xl shadow-black/70 ${
          tab === "general" ? "w-[min(94vw,480px)]" : "w-[min(96vw,620px)]"
        }`}
      >
        <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2.5">
          <div className="min-w-0">
            <div className="truncate font-mono text-xs tracking-widest text-zinc-300">
              AJUSTES<span className="text-amber-500"> // </span>OPENCODE
            </div>
            <div className="mt-0.5 font-mono text-[0.625rem] uppercase tracking-widest text-zinc-600">
              {tab === "general"
                ? "general (el tema está en el menú ⋮)"
                : tab === "providers"
                  ? "proveedores y credenciales"
                  : "servidores MCP"}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Cerrar"
            className="ml-auto rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X size={14} />
          </button>
        </div>

        <div className="flex gap-1 border-b border-zinc-800 px-4 pt-2">
          {(
            [
              { id: "general" as const, label: "general", icon: <Type size={11} /> },
              { id: "providers" as const, label: "proveedores", icon: <Plug size={11} /> },
              { id: "mcp" as const, label: "mcp", icon: <Server size={11} /> },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`-mb-px flex items-center gap-1.5 rounded-t border-b-2 px-2.5 py-1.5 font-mono text-[0.625rem] uppercase tracking-widest transition ${
                tab === item.id
                  ? "border-amber-500 text-amber-300"
                  : "border-transparent text-zinc-500 hover:text-zinc-300"
              }`}
            >
              {item.icon} {item.label}
            </button>
          ))}
        </div>

        <div className="space-y-5 px-4 py-4">
          {tab === "mcp" && <McpPanel client={client} directory={directory} />}

          {tab === "providers" && (
            <ProvidersPanel
              client={client}
              directory={directory}
              onChanged={onProvidersChanged}
            />
          )}

          {tab === "general" && (
          <section>
            <div className="mb-1.5 flex items-center gap-2 font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-500">
              <Type size={12} /> tamaño de fuente
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => step(-1)}
                disabled={index <= 0}
                className="rounded border border-zinc-800 px-2.5 py-1 font-mono text-xs text-zinc-300 transition hover:border-zinc-700 disabled:opacity-40"
              >
                −
              </button>
              <div className="min-w-16 text-center font-mono text-xs text-zinc-200">{font} %</div>
              <button
                type="button"
                onClick={() => step(1)}
                disabled={index >= FONT_STEPS.length - 1}
                className="rounded border border-zinc-800 px-2.5 py-1 font-mono text-xs text-zinc-300 transition hover:border-zinc-700 disabled:opacity-40"
              >
                +
              </button>
              <div className="ml-2 flex gap-1">
                {FONT_STEPS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => onFont(option)}
                    className={`rounded px-1.5 py-0.5 font-mono text-[0.625rem] transition ${
                      option === font
                        ? "bg-zinc-800 text-amber-400"
                        : "text-zinc-600 hover:bg-zinc-800 hover:text-zinc-300"
                    }`}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </div>
          </section>
          )}

          {tab === "general" && (
            <section>
              <label className="flex items-start gap-2 font-mono text-[0.75rem] text-zinc-300">
                <input
                  type="checkbox"
                  checked={freeOnly}
                  onChange={(event) => onFreeOnly(event.target.checked)}
                  className="mt-0.5 accent-amber-500"
                />
                <span>
                  solo mostrar modelos gratis
                  <span className="mt-0.5 block font-mono text-[0.625rem] text-zinc-600">
                    apagado: con una credencial conectada también aparecen los de pago.
                  </span>
                </span>
              </label>
            </section>
          )}
        </div>

        {/* Pie: versión de la app */}
        <div className="border-t border-zinc-800 px-4 py-2 text-right font-mono text-[0.625rem] tracking-widest text-zinc-600">
          {version ? `v${version}` : ""}
        </div>
      </div>
    </div>
  );
}
