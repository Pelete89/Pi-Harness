import { useEffect, useRef } from "react";
import type { BridgeStatus, UiMessage } from "../types";

/** Renderizado ligero de texto con bloques de código ``` (sin dependencias). */
function renderText(text: string) {
  const parts = text.split("```");
  return parts.map((part, i) => {
    if (i % 2 === 1) {
      const nl = part.indexOf("\n");
      const code = nl === -1 ? part : part.slice(nl + 1);
      return (
        <pre
          key={i}
          className="my-2 overflow-x-auto rounded border border-zinc-800 bg-zinc-900 p-3 font-mono text-xs leading-relaxed text-zinc-300"
        >
          {code.replace(/\n$/, "")}
        </pre>
      );
    }
    return (
      <span key={i} className="whitespace-pre-wrap">
        {part}
      </span>
    );
  });
}

interface Props {
  messages: UiMessage[];
  busy: boolean;
  status: BridgeStatus;
}

export default function Chat({ messages, busy, status }: Props) {
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages]);

  return (
    <div className="flex-1 overflow-y-auto">
      {messages.length === 0 && (
        <div className="flex h-full flex-col items-center justify-center gap-3 text-zinc-600">
          <span className="font-mono text-5xl text-zinc-800">π</span>
          <span className="font-mono text-xs tracking-[0.3em]">
            {status === "starting" ? "INICIALIZANDO RUNTIME…" : "SIN MENSAJES — ENVIAR PROMPT"}
          </span>
        </div>
      )}

      {messages.map((m) => (
        <div key={m.id} className="border-b border-zinc-900 px-5 py-3">
          <div className="mb-1 flex items-center gap-2 font-mono text-[10px] tracking-widest">
            {m.role === "user" ? (
              <span className="text-zinc-500">[OPERADOR]</span>
            ) : (
              <span className="text-amber-500">[PI]</span>
            )}
            {m.streaming && busy && <span className="text-zinc-600">· streaming…</span>}
          </div>
          <div className="text-sm leading-relaxed text-zinc-200">
            {renderText(m.text)}
            {m.streaming && <span className="cursor-blink" />}
          </div>
        </div>
      ))}
      <div ref={endRef} />
    </div>
  );
}
