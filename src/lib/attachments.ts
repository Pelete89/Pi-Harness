/**
 * Base de los adjuntos que necesita la app (Fase 1 de `docs/plan-adjuntos.md`).
 *
 * Los dos motores la usan: Pi manda las imágenes como `ImageContent` base64 y los
 * ficheros como referencia en el texto; opencode los manda como `files` del prompt
 * (`data:` para imágenes, `file://` para lo demás). Lo puro está en
 * `attachmentsRefs.ts` (lo puede importar el sidecar y lo verifica
 * `scripts/qa-attachments.mjs`); aquí vive lo que necesita el webview o el IPC.
 */

import { readAttachment } from "./platform";
import type { AttachmentPayload, UiAttachment } from "../types";
import { classify, dataUrlBytes, fmtSize, nameFromPath } from "./attachmentsRefs";

export {
  REF_LINE_PREFIX,
  attachmentRefLine,
  splitRefLine,
  nameFromPath,
  classify,
  dataUrlBytes,
  base64Of,
  fmtSize,
  markerText,
  filesToOc,
} from "./attachmentsRefs";

/** Tope por adjunto (el `MAX_ATTACHMENT_BYTES` del servidor de opencode, D-A2). */
export const ATTACH_MAX_BYTES = 20 * 1024 * 1024;

/** Lado máximo tras el re-encode en `canvas` (D-A2). */
export const IMAGE_MAX_DIM = 2000;

/** Calidad de JPEG al re-codificar. Pi usa q80 en su propio resize; aquí q82. */
export const JPEG_QUALITY = 0.82;

/** Si el base64 ya está por debajo, no re-codificamos (el umbral de `inputLimits.images.resize` de Pi). */
export const IMAGE_MAX_ENCODED_BYTES = 4.5 * 1024 * 1024;

/** El descriptor del Rust → `UiAttachment` (una imagen sin base64 queda como referencia). */
export function attachmentFromPayload(payload: AttachmentPayload): UiAttachment {
  if (classify(payload.mime) === "image" && payload.dataBase64) {
    return {
      kind: "image",
      name: payload.name,
      mime: payload.mime,
      dataUrl: `data:${payload.mime};base64,${payload.dataBase64}`,
      path: payload.path,
      size: payload.size,
    };
  }
  return { kind: "file", name: payload.name, path: payload.path, size: payload.size };
}

/** Carga el `data:` en un `<img>` para medir y redimensionar. */
function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("el navegador no pudo decodificar la imagen"));
    img.src = dataUrl;
  });
}

/**
 * Re-codifica la imagen en el webview antes de cruzar IPC (D-A2): máx. 2000 px,
 * JPEG q82. Si ya está por debajo de los límites se deja tal cual, así GIF y PNG
 * conservan el canal alfa. Si el navegador no puede decodificarla (o
 * no hay navegador), se pasa el original: el modelo recibe la imagen, sólo es más
 * pesada.
 */
export async function encodeImage(
  dataUrl: string,
  mime: string,
): Promise<{ dataUrl: string; mime: string; resized: boolean }> {
  if (classify(mime) !== "image" || typeof document === "undefined" || typeof Image === "undefined") {
    return { dataUrl, mime, resized: false };
  }
  try {
    const img = await loadImage(dataUrl);
    const maxDim = Math.max(img.width, img.height);
    if (maxDim <= IMAGE_MAX_DIM && dataUrlBytes(dataUrl) <= IMAGE_MAX_ENCODED_BYTES) {
      return { dataUrl, mime, resized: false };
    }
    // JPEG no admite alfa, así que al re-codificar se pierde la transparencia.
    const scale = Math.min(1, IMAGE_MAX_DIM / maxDim);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return { dataUrl, mime, resized: false };
    // JPEG no admite alfa: fondo blanco para no dejar negro lo transparente.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return { dataUrl: canvas.toDataURL("image/jpeg", JPEG_QUALITY), mime: "image/jpeg", resized: true };
  } catch {
    return { dataUrl, mime, resized: false };
  }
}

/**
 * Pipeline del botón ✛ y del drag & drop: rutas → descriptor en Rust → `UiAttachment`
 * con la imagen ya re-codificada. Los errores son los textos que devuelve Rust
 * (tope, no es un fichero…), que la UI muestra en el pie del compositor.
 */
export async function attachmentsFromPaths(paths: string[]): Promise<UiAttachment[]> {
  const out: UiAttachment[] = [];
  for (const path of paths) {
    const payload = await readAttachment(path);
    if (payload.size > ATTACH_MAX_BYTES) {
      throw new Error(
        `${nameFromPath(path)} pasa del límite (${fmtSize(payload.size)}; máx. ${fmtSize(ATTACH_MAX_BYTES)})`,
      );
    }
    const attachment = attachmentFromPayload(payload);
    if (attachment.kind !== "image") {
      out.push(attachment);
      continue;
    }
    const encoded = await encodeImage(attachment.dataUrl, attachment.mime);
    out.push({ ...attachment, dataUrl: encoded.dataUrl, mime: encoded.mime });
  }
  return out;
}
