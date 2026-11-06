import { useState } from "react";
import { AlertTriangle, Check, Copy, ShieldAlert } from "lucide-react";
import { copyToClipboard } from "../utils";
import type { SessionResources, SkillDiagnostic, SkillInfo } from "../types";

interface Props {
  /** `null` mientras la sesión no ha emitido `ready`. */
  resources: SessionResources | null;
  /** Directorio de trabajo de la sesión (las skills de proyecto salen de aquí). */
  workspace: string;
}

/** «usuario», «proyecto», «temporal» o `npm:paquete` (skills empaquetadas). */
function originLabel(s: SkillInfo): string {
  if (s.origin === "package") return s.source;
  if (s.scope === "project") return "proyecto";
  if (s.scope === "user") return "usuario";
  return "temporal";
}

const TONE: Record<SkillDiagnostic["type"], string> = {
  warning: "border-amber-500/30 bg-amber-500/5 text-amber-400",
  error: "border-red-500/30 bg-red-500/5 text-red-400",
  collision: "border-amber-500/30 bg-amber-500/5 text-amber-400",
};

function CopyPath({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => {
        void copyToClipboard(path).then((ok) => {
          if (!ok) return;
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1200);
        });
      }}
      title={path}
      className="shrink-0 rounded p-0.5 text-zinc-600 transition hover:bg-zinc-800 hover:text-amber-400"
    >
      {copied ? <Check size={10} /> : <Copy size={10} />}
    </button>
  );
}

/**
 * Pestaña **Recursos** de Ajustes: las skills que el core cargó al crear la
 * sesión (usuario, proyecto, `.agents/skills` y paquetes) y los avisos del
 * cargador.
 *
 * El modelo ve nombre, descripción y ruta en el system prompt y lee `SKILL.md`
 * con la herramienta `read` cuando le aplica; `/skill:nombre` la fuerza. Los
 * recursos se cargan **al abrir la sesión**, así que editar un fichero requiere
 * crear una sesión nueva (o cambiar de workspace y volver).
 */
export default function ResourcesPanel({ resources, workspace }: Props) {
  const skills = resources?.skills ?? [];
  const diagnostics = resources?.diagnostics ?? [];
  const problems = diagnostics.filter((d) => d.type !== "warning").length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-4 py-2">
        <span className="font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-500">
          Skills cargadas
        </span>
        <span className="font-mono text-[0.6875rem] tabular-nums text-zinc-500">
          <span className="text-zinc-300">{skills.length}</span>
          {diagnostics.length > 0 && (
            <span className={problems > 0 ? "text-red-400" : "text-amber-400"}>
              {" "}
              · {diagnostics.length} aviso{diagnostics.length === 1 ? "" : "s"}
            </span>
          )}
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {resources === null ? (
          <div className="px-4 py-6 text-center font-mono text-xs text-zinc-600">
            Leyendo los recursos de la sesión…
          </div>
        ) : skills.length === 0 ? (
          <div className="px-4 py-6 text-center font-mono text-xs leading-relaxed text-zinc-600">
            Esta sesión no tiene skills.
            <br />
            Se buscan en <span className="text-zinc-500">~/.pi/agent/skills</span>,{" "}
            <span className="text-zinc-500">~/.agents/skills</span>,{" "}
            <span className="text-zinc-500">{workspace}/.pi/skills</span>,{" "}
            <span className="text-zinc-500">.agents/skills</span> y los paquetes instalados.
          </div>
        ) : (
          <ul className="divide-y divide-zinc-800/70">
            {skills.map((s) => (
              <li key={s.path} className="px-4 py-2">
                <div className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-200">
                    {s.name}
                  </span>
                  <span className="shrink-0 rounded border border-zinc-800 px-1 py-0.5 font-mono text-[0.5625rem] uppercase tracking-wider text-zinc-500">
                    {originLabel(s)}
                  </span>
                  {s.disableModelInvocation && (
                    <span
                      title="No se anuncia al modelo: solo se puede invocar con /skill:nombre"
                      className="shrink-0 rounded border border-amber-600/40 px-1 py-0.5 font-mono text-[0.5625rem] uppercase tracking-wider text-amber-500"
                    >
                      manual
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{s.description}</p>
                <div className="mt-0.5 flex items-center gap-1">
                  <code
                    className="min-w-0 flex-1 truncate font-mono text-[0.625rem] text-zinc-600"
                    title={s.path}
                  >
                    {s.path}
                  </code>
                  <CopyPath path={s.path} />
                </div>
              </li>
            ))}
          </ul>
        )}

        {diagnostics.length > 0 && (
          <div className="space-y-1.5 border-t border-zinc-800 px-4 py-2.5">
            <div className="flex items-center gap-1.5 font-mono text-[0.625rem] uppercase tracking-widest text-zinc-500">
              <ShieldAlert size={11} /> Diagnósticos del cargador
            </div>
            {diagnostics.map((d, i) => (
              <div
                key={`${i}-${d.message}`}
                className={`rounded border px-2 py-1.5 font-mono text-[0.6875rem] leading-relaxed ${TONE[d.type]}`}
              >
                <div className="flex items-start gap-1.5">
                  <AlertTriangle size={11} className="mt-0.5 shrink-0" />
                  <span className="min-w-0 flex-1 break-words">{d.message}</span>
                </div>
                {d.path && (
                  <div className="mt-0.5 truncate pl-4 text-zinc-600" title={d.path}>
                    {d.path}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="border-t border-zinc-800 px-4 py-1.5 font-mono text-[0.625rem] leading-relaxed text-zinc-600">
        Se cargan al abrir la sesión: si editas un SKILL.md, abre otra sesión. El modelo ve nombre y
        descripción; lee el fichero cuando le aplica, y <span className="text-zinc-500">/skill:nombre</span>{" "}
        lo fuerza. En esta versión los proyectos se consideran de confianza (sin diálogo).
      </div>
    </div>
  );
}
