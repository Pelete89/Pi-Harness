/**
 * Adjuntos: la parte **pura** de `src/lib/attachments.ts`.
 *
 * Vive aparte porque el sidecar Node (`src/backend/piBridge.ts`) necesita leer estas
 * líneas al reconstruir el transcript, y `attachments.ts` trae `canvas` y el `invoke`
 * de Tauri (sólo existen en la app). Aquí no hay DOM ni IPC: se bundea en Node y lo
 * verifica `scripts/qa-attachments.mjs`.
 */

import type { UiAttachment } from "../types";

/** Prefijo de la línea de referencia que el modelo lee con su herramienta `read` (D-A1). */
export const REF_LINE_PREFIX = "Archivo adjunto: ";

/** La referencia que se añade al prompt: una línea por fichero. */
export function attachmentRefLine(paths: string[]): string {
  if (!paths.length) return "";
  return `\n\n${paths.map((p) => `${REF_LINE_PREFIX}${p}`).join("\n")}`;
}

/**
 * Separa el cuerpo del texto de sus líneas de referencia. El texto del transcript
 * es el cuerpo + la referencia (eso es lo que recibió el modelo), así que al
 * reabrir una sesión los chips se reconstruyen con esta función.
 */
export function splitRefLine(text: string): { body: string; paths: string[] } {
  const paths: string[] = [];
  const rest: string[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith(REF_LINE_PREFIX)) {
      paths.push(line.slice(REF_LINE_PREFIX.length).trim());
    } else {
      rest.push(line);
    }
  }
  return { body: rest.join("\n").trim(), paths };
}

export function nameFromPath(path: string): string {
  const clean = path.replace(/[/\\]+$/, "");
  const base = clean.split(/[/\\]/).pop();
  return base || path;
}

/** Imagen → inline; todo lo demás → referencia (D-A1). */
export function classify(mime: string): "image" | "file" {
  return mime.startsWith("image/") ? "image" : "file";
}

/** bytes reales de un `data:` URL (el texto base64 está en ASCII). */
export function dataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return dataUrl.length;
  return Math.round(((dataUrl.length - comma - 1) * 3) / 4);
}

/** El base64 puro de un `data:` URL (lo que pide `ImageContent` de Pi). */
export function base64Of(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  return comma < 0 ? dataUrl : dataUrl.slice(comma + 1);
}

/** Tamaño legible en los chips: 4,2 KB / 1,8 MB. */
export function fmtSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

/** D-A8: el payload de opencode exige `text`; si solo hay adjunto se manda este marcador. */
export function markerText(attachments: UiAttachment[]): string {
  const parts: string[] = [];
  const images = attachments.filter((a) => a.kind === "image");
  const files = attachments.filter((a) => a.kind === "file");
  if (images.length) {
    parts.push(images.length === 1 ? "[imagen adjunta]" : `[${images.length} imágenes adjuntas]`);
  }
  for (const file of files) parts.push(`[fichero adjunto: ${file.name || nameFromPath(file.path)}]`);
  return parts.join(" ");
}

/** `data:<mime>;base64,…` o `file://` para el campo `files` del prompt de opencode. */
export function filesToOc(attachments: UiAttachment[]): { uri: string; name?: string }[] {
  return attachments.map((a) =>
    a.kind === "image"
      ? { uri: a.dataUrl, name: a.name }
      : { uri: `file://${a.path}`, name: a.name },
  );
}
