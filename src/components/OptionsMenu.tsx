import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ClipboardCopy,
  Download,
  FileJson,
  Monitor,
  Moon,
  MoreVertical,
  RefreshCw,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import { applyTheme, getStoredTheme, onSystemThemeChange, setTheme, type Theme } from "../lib/theme";
import { checkNow, getUpdateState, subscribeUpdate } from "../lib/updater";

interface Option {
  key: string;
  label: string;
  icon: ReactNode;
  /** Acción al pulsar. Si no hay acción, la opción aparece como «pronto» y solo cierra el menú. */
  onSelect?: () => void;
  /** Punto ámbar a la derecha (p. ej. hay actualización disponible). */
  dot?: boolean;
}

/** Temas admitidos por el conmutador. */
const THEMES: { key: Theme; label: string }[] = [
  { key: "light", label: "Claro" },
  { key: "dark", label: "Oscuro" },
  { key: "system", label: "Sistema" },
];

interface Props {
  /** Hay conversación que exportar. */
  hasMessages: boolean;
  /** Abre la búsqueda en el chat (N2). */
  onSearch?: () => void;
  onCopyMarkdown: () => void;
  onSaveMarkdown: () => void;
  onSaveJson: () => void;
  /** Abre el diálogo de ajustes (`components/SettingsDialog.tsx`). */
  onSettings: () => void;
}

/** Ancho del menú en px; debe coincidir con la clase `w-52` de la lista. */
const MENU_WIDTH = 208;

/**
 * Botón de tres puntos con el menú de opciones de la app.
 * La lista se posiciona con `fixed` para no quedar recortada por el
 * `overflow` de la barra lateral.
 */
export default function OptionsMenu({
  hasMessages,
  onSearch,
  onCopyMarkdown,
  onSaveMarkdown,
  onSaveJson,
  onSettings,
}: Props) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [theme, setThemeState] = useState<Theme>(getStoredTheme);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // Estado del updater (docs/plan-actualizaciones.md): el punto ámbar avisa de
  // que hay una versión nueva aunque el diálogo se haya cerrado con «Más tarde».
  const updateState = useSyncExternalStore(subscribeUpdate, getUpdateState);

  // Opciones de la app. Sin `onSelect` quedan como «pronto» (N2/N3/N4 pendientes).
  const options: Option[] = [
    { key: "search", label: "Buscar en el chat", icon: <Search size={13} />, onSelect: onSearch },
    {
      key: "export-copy-md",
      label: "Copiar como Markdown",
      icon: <ClipboardCopy size={13} />,
      onSelect: hasMessages ? onCopyMarkdown : undefined,
    },
    {
      key: "export-save-md",
      label: "Guardar Markdown…",
      icon: <Download size={13} />,
      onSelect: hasMessages ? onSaveMarkdown : undefined,
    },
    {
      key: "export-save-json",
      label: "Guardar JSON…",
      icon: <FileJson size={13} />,
      onSelect: hasMessages ? onSaveJson : undefined,
    },
    {
      key: "update",
      label: "Buscar actualizaciones",
      icon: <RefreshCw size={13} />,
      onSelect: checkNow,
      dot: updateState.status === "available",
    },
    { key: "settings", label: "Ajustes", icon: <Settings size={13} />, onSelect: onSettings },
  ];

  // El tema se persiste y se aplica al momento (variables CSS, sin re-render
  // global). Con «sistema» se sigue a `prefers-color-scheme` en vivo.
  const changeTheme = (t: Theme) => {
    setThemeState(t);
    setTheme(t);
  };

  useEffect(
    () =>
      onSystemThemeChange(() => {
        if (theme === "system") applyTheme("system");
      }),
    [theme],
  );

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    // Alinear el borde derecho del menú con el del botón, sin salir de la ventana.
    const left = Math.max(8, Math.min(r.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8));
    setPos({ top: r.bottom + 6, left });
    setOpen(true);
  };

  // Cerrar al pulsar fuera, con Escape o al hacer scroll.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !btnRef.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onScroll = () => setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={toggle}
        title={updateState.status === "available" ? "Opciones · hay una actualización disponible" : "Opciones"}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`relative rounded p-1 outline-none transition hover:bg-zinc-900 hover:text-amber-400 focus-visible:border-amber-600/60 ${
          open ? "bg-zinc-900 text-amber-400" : "text-zinc-500"
        }`}
      >
        <MoreVertical size={16} />
        {/* Punto ámbar en el propio botón mientras haya actualización pendiente
            (recordatorio sin necesidad de abrir el menú). */}
        {updateState.status === "available" && (
          <span
            aria-hidden="true"
            className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-amber-400"
          />
        )}
      </button>

      {open && pos && (
        <div
          ref={menuRef}
          role="menu"
          style={{ top: pos.top, left: pos.left, width: MENU_WIDTH }}
          className="fixed z-[70] rounded border border-zinc-700 bg-zinc-900 py-1 shadow-lg shadow-black/60"
        >
          {options.map((opt) => {
            const pending = !opt.onSelect;
            return (
              <button
                key={opt.key}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  opt.onSelect?.();
                }}
                title={pending ? "Aún no implementado" : undefined}
                className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left font-mono text-xs transition hover:bg-zinc-800 hover:text-amber-400 ${
                  pending ? "text-zinc-500" : "text-zinc-300"
                }`}
              >
                <span className="shrink-0 text-zinc-500">{opt.icon}</span>
                <span className="truncate">{opt.label}</span>
                {opt.dot && (
                  <span
                    aria-label="actualización disponible"
                    className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400"
                  />
                )}
                {pending && (
                  <span className="ml-auto shrink-0 text-[0.625rem] tracking-wider text-zinc-700">
                    PRONTO
                  </span>
                )}
              </button>
            );
          })}

          {/* Tema: conmutador de tres estados (no cierra el menú al elegir). */}
          <div className="mt-1 border-t border-zinc-800 px-2.5 pb-1.5 pt-2">
            <div className="flex items-center gap-2 font-mono text-xs text-zinc-300">
              <span className="shrink-0 text-zinc-500">{themeIcon(theme)}</span>
              <span className="truncate">Tema</span>
            </div>
            <div
              role="radiogroup"
              aria-label="Tema"
              className="mt-1.5 flex rounded border border-zinc-800 bg-zinc-950/60 p-0.5"
            >
              {THEMES.map((t) => {
                const active = t.key === theme;
                return (
                  <button
                    key={t.key}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => changeTheme(t.key)}
                    className={`flex-1 rounded px-1 py-1 font-mono text-[0.6875rem] uppercase tracking-wider transition ${
                      active
                        ? "bg-zinc-800 text-amber-400"
                        : "text-zinc-500 hover:bg-zinc-900 hover:text-zinc-300"
                    }`}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
          </div>

        </div>
      )}
    </>
  );
}

/** Icono del conmutador según el tema activo. */
function themeIcon(theme: Theme): ReactNode {
  switch (theme) {
    case "light":
      return <Sun size={13} />;
    case "system":
      return <Monitor size={13} />;
    default:
      return <Moon size={13} />;
  }
}
