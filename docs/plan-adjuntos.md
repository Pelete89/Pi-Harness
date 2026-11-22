# Plan: adjuntar archivos e imágenes (Pi + opencode)

**Fecha:** 2026-11-21
**Estado:** **implementado** (2026-11-22). Queda por verificar en Ubuntu el gate de la Fase 1 (la prueba de 10 minutos del `onDragDropEvent` en WebKitGTK); en macOS no se puede comprobar. Las comprobaciones con modelo real (PI, opencode y el steer con imagen) también quedan pendientes de hacer en la máquina de builds.
**Ámbito:** `src/types/ui.ts`, `src/lib/attachments.ts`, `src/hooks/useDragDropAttachments.ts`, `src/components/AttachmentTray.tsx`, `src/components/Chat.tsx`, `src/App.tsx` (Pi), `src/backend/piBridge.ts`, `src/lib/pi.ts`, `src-tauri/src/lib.rs`, `src/opencode/{App,Composer}.tsx`, `src/opencode/lib/{prompt,adapters}.ts`
**Fuera de alcance:** llama.cpp, MLX, pegar desde portapapeles (Ctrl+V), adjuntar desde la paleta `/` de comandos.

> Permite al usuario adjuntar **imágenes** (se envían inline al modelo) y **cualquier otro fichero**
> (se adjunta como **referencia**: el modelo lo lee con su herramienta `read`). Entradas: botón ✛ con
> **selector nativo** y **arrastrar-y-soltar** sobre la ventana. Aplica a los motores **Pi** y **opencode**.

---

## 1. Contexto verificado (por qué es viable)

### 1.1 Pi (SDK `@earendil-works/pi-coding-agent@1.6.0`)

- `AgentSession.prompt(text, options)` acepta **`options.images?: ImageContent[]`** con
  `{type:"image", data: <base64>, mimeType: "image/png"}` (`dist/core/agent-session.d.ts:179-190`).
- En **steer** y **followUp** también: `prompt()` con `streamingBehavior` encola y el SDK normaliza
  las imágenes encoladas al entregarlas (`_queuedMessagesWithImages`); `steer(text, images?)` y
  `followUp(text, images?)` las admiten directamente.
- `steer`/`followUp` de la Fase 2 del protocolo ya existen como `behavior` en `prompt` del sidecar:
  **no hace falta protocolo nuevo**, solo un campo más.
- El core ya **redimensiona** las imágenes nuevas antes de guardarlas en el historial
  (`inputLimits.images.resize`: 2000×2000 px, 4,5 MiB codificados, JPEG q80 por defecto —
  `docs/models.md:83-102`). «Images are encoded once; changing models does not rewrite historical images».
- **Hueco actual**: `transcriptOf()` (`src/backend/piBridge.ts`) usa `textOf()`, que solo lee bloques
  `text` → los bloques `image` de los mensajes de usuario se **descartan** al reconstruir el hilo.
- **Capacidad del modelo**: `ModelInfo.input: string[]` ya llega en `models` y el sidebar ya pinta el
  icono de imagen (`src/components/Sidebar.tsx:316`).

### 1.2 opencode (binario pineado v2.3.2)

- `POST /api/session/:id/prompt` admite **`files: PromptInput.FileAttachment[]`**:
  `{uri, name?, description?, mention?}` donde `uri` es:
  - `file:///ruta/absoluta` → **lo lee el servidor** (mismo usuario, sin copiar bytes);
  - `data:<mime>;base64,…` → contenido inline; el servidor **re-dimensiona** PNG/JPEG/GIF/WebP/BMP.
- Tope del servidor: **`MAX_ATTACHMENT_BYTES = 20 MiB`** por adjunto (`packages/core/src/session/prompt.ts`).
  Los bugs de base64 grande (`Prompt.Base64`, issue #45558) están **corregidos desde 2.2.0** (llevamos 2.3.2).
- **Hueco actual**: `OcPromptInput.files?: unknown[]` existe pero nunca se rellena
  (`src/opencode/lib/prompt.ts:29`); el adaptador `case "user"` solo emite mensaje si
  `text.length > 0` → un usuario con solo adjuntos **no se pintaría** (`src/opencode/lib/adapters.ts:290-296`).
- **Capacidad del modelo**: `OcModel.capabilities.input?: string[]` (`src/opencode/lib/models.ts:36`).

### 1.3 Rust / Tauri

- Existen `pi_pick_folder` y `pi_save_text` (`src-tauri/src/lib.rs`), pero **ni selector de ficheros
  ni lectura de bytes**: el webview no puede leer rutas arbitrarias (la API `File` solo funciona con
  ficheros elegidos por el usuario en el propio webview) → **hace falta comando Rust**.
- `csp: null` en `tauri.conf.json` → las miniaturas como `data:` URL no chocan con la CSP.
- `tauri-plugin-dialog` 2.8 ya está inicializado (`.plugin(tauri_plugin_dialog::init())`).
- `dragDropEnabled` no está fijado en `tauri.conf.json` → **true por defecto** (ver Fase 5).

### 1.4 UI

- `UiTextMessage` no tiene campo de adjuntos (`src/types/ui.ts`).
- `Chat.tsx` pinta `Markdown` de `m.text` y ya usa `data-msg-id` (búsqueda/salto N2) → los adjuntos
  no deben romper ese marcado.
- El compositor de Pi vive **inline en `src/App.tsx`** (textarea, sin botón de envío);
  el de opencode es `src/opencode/Composer.tsx` con `onSend(text)`.

---

## 2. Decisiones

| # | Decisión |
|---|---|
| **D-A1** | **Imágenes → inline**: Pi las manda como `ImageContent` base64; opencode como `data:` URI (el servidor las re-dimensiona). **Cualquier otro fichero → referencia**: el chip muestra nombre/ruta y el prompt lleva la ruta para que el modelo lo lea con `read` (en opencode, además se manda `file://` para que el servidor lo materialice si el proveedor soporta adjuntos no-imagen). |
| **D-A2** | **Tope 20 MiB por adjunto** (el `MAX_ATTACHMENT_BYTES` de opencode; en Pi es un tope de IPC equivalente). Además, las imágenes se **re-codifican en el webview con `canvas`** (máx. 2000 px, JPEG q82) antes de cruzar IPC: el base64 no dispara líneas JSON gigantes en el stdin del sidecar y de regalo cumple el resize que haría Pi. |
| **D-A3** | **Bloqueo por capacidad**: si el modelo activo no tiene `"image"` en `input`/`capabilities.input`, el adjuntar imágenes queda **deshabilitado con aviso** en el pie del compositor; los ficheros por referencia se permiten siempre (son solo texto/ruta). |
| **D-A4** | Las rutas vienen del **diálogo nativo** o del **drag & drop del SO** (confianza en el usuario/SO, igual que `pi_pick_folder`): **no se confinan al workspace**. La lectura es un comando Rust con tope y detección de mime. En Rust **solo se loguean longitudes**, nunca bytes ni base64 (misma regla que `auth_answer`). |
| **D-A5** | **Steer/cola con adjuntos**: en Pi se pasan `images` en `PromptOptions` (el SDK ya encola y normaliza); en opencode, `files` junto a `delivery`. No hay protocolo nuevo en ninguno de los dos. |
| **D-A6** | **Transcript**: `transcriptOf` extrae los bloques `image` de los mensajes de usuario para que al reabrir la sesión se vean las miniaturas. Con **tope acumulado (~10 MiB)** en el payload de `ready`; si se excede, marcador `[imagen no cargada]` en su lugar. |
| **D-A7** | **Fuera de v1**: arrastre de texto/URLs, pegar (Ctrl+V), llama.cpp/MLX, adjuntos en la paleta `/`. |
| **D-A8** | **Enviar solo adjunto sin texto**: en Pi se permite (imagen sola, texto vacío). En opencode el payload exige `text` → se envía un **texto marcador** (`[imagen adjunta]` / `[fichero adjunto: nombre]`), validado contra un servidor real durante la implementación. |
| **D-A9** | El **drag & drop usa la vía nativa de Tauri** (`tauri://drag-drop` con rutas → mismo pipeline Rust que el botón). **No** se cablea además `onDrop` de HTML5 (no dispara con `dragDropEnabled: true`). Fallback declarado en §6. |

---

## 3. Fases

### Fase 1 — Tipos, Rust y base compartida

1. **`src/types/ui.ts`**: nuevo tipo y campo en el mensaje de usuario:

   ```ts
   /** Adjunto de un mensaje de usuario (D-A1). */
   export type UiAttachment =
     | { kind: "image"; name: string; mime: string; dataUrl: string }   // data:<mime>;base64,…
     | { kind: "file"; name: string; path: string; size: number };      // solo referencia

   // en UiTextMessage:
   attachments?: UiAttachment[];
   ```

2. **`src-tauri/src/lib.rs`** — dos comandos nuevos (registro en `invoke_handler`):

   - **`pi_pick_files(filters?: string[]) -> Result<Vec<String>, String>`**
     `app.dialog().file().add_filter(…).pick_files()` con oneshot + timeout (600 s, mismo patrón que
     `pi_pick_folder`). Filtros por defecto: `Imágenes` (`png jpg jpeg webp gif bmp`) y `Todos`.
   - **`pi_read_attachment(path: String) -> Result<Attachment, String>`** con
     `struct Attachment { name, mime, size, data_base64: Option<String>, text: Option<String> }`:
     - tamaño > 20 MiB → `Err("adjunto demasiado grande (máx. 20 MiB)")`;
     - detección de mime por extensión + magic bytes (`\x89PNG`, `\xFF\xD8\xFF`, `GIF8`, `RIFF…WEBP`,
       `%PDF`, ZIP…);
     - **imagen** → `data_base64` (se re-codifica después en el webview, D-A2);
     - **texto** (UTF-8 válido, sin NULs) → `text` (por si se quiere inline en el futuro; en v1 solo
       se usará `name/path/size`);
     - **binario no-imagen** (p. ej. `.zip`) → se devuelve solo el descriptor: se adjunta como
       referencia (D-A1), sin bytes;
     - **logs**: solo `eprintln!("[bridge] attachment: {name} {size} bytes")`, nunca contenido.

3. **`src/lib/pi.ts`**: wrappers `pickFiles()`, `readAttachment(path)` y `prompt()` ampliado
   (`images`, `files` opcionales).

4. **`src/lib/attachments.ts`** (nuevo, compartido por los dos motores):
   - `classify(path, mime)` → `image` | `file`;
   - `encodeImage(file: File | Uint8Array, mime): Promise<string>` — re-encode con `canvas`
     (máx. 2000 px, JPEG q82; si el navegador no lo decodifica, pasar el original) → `data:` URL;
   - `ATTACH_MAX_BYTES = 20 * 1024 * 1024`;
   - `attachmentRefLine(paths: string[]): string` — p. ej. `\n\nArchivo adjunto: /abs/ruta.ts`
     (la referencia que se añade al texto del prompt en Pi);
   - `filesToOc(attachments)` → `[{uri: "file:///…" | "data:…", name}]` para opencode.

5. **`src/components/AttachmentTray.tsx`** (nuevo): fila de chips **encima del textarea** (dentro del
   mismo recuadro, como en los composidores modernos): miniaturas `h-14 w-14 object-cover` con ✕, y
   ficheros como chip con icono `Paperclip` + nombre + tamaño abreviado; ✕ individual y «quitar todo».
   Props planas: `items: UiAttachment[]`, `onRemove(index)`, `onClear()`.

6. **Prueba de 10 minutos en Ubuntu** (Gate de la Fase 5, se hace aquí para no descubrirlo tarde):
   arrastrar un fichero a `tauri dev` y comprobar si `getCurrentWindow().onDragDropEvent` dispara
   (`tauri://drag-drop`). Si no dispara → se aplica el fallback de §6 ya en esta fase.

### Fase 2 — Motor Pi

7. **Protocolo Rust** (`pi_send_prompt`): añadir `images: Option<Vec<ImageInline>>`
   (`{data, mimeType}`) y `files: Option<Vec<String>>` al JSON de `prompt`. Log solo de cantidades
   (`prompt enviado (N chars, M imágenes, K ficheros)`).

8. **Sidecar** (`src/backend/piBridge.ts`):
   - `handlePrompt(text, behavior, images?, files?)`:
     ```ts
     const body = files?.length ? text + attachmentRefLine(files) : text;
     await session.prompt(body, { images, streamingBehavior, … });
     ```
   - `TranscriptEntry` de usuario gana `images?: {data, mimeType}[]` y `files?: string[]`;
   - `transcriptOf()`: en `role === "user"`, extraer los bloques `image` de `m.content` (con el tope
     acumulado de **D-A6**; al excederlo, empujar el marcador `[imagen no cargada]` en `files`).
   - El `ready` ya transporta la transcripción entera: vigilar que el tamaño siga siendo razonable
     (D-A6 existe por esto).

9. **UI Pi** (`src/App.tsx`):
   - estado `attachments: UiAttachment[]` junto a `input`;
   - botón **✕** (icono `Paperclip`/`Plus`) a la izquierda del `PanelRight` dentro del recuadro del
     textarea → `pi.pickFiles()` → por cada ruta `pi.readAttachment()` → re-encode si es imagen →
     `setAttachments(…)`; errores → `setError(...)` con el texto de Rust;
   - `send()`: pasar `images` (dataUrl → `{data, mimeType}`) y `files` (rutas) a `pi.prompt`;
     el mensaje local lleva `attachments`; **permitir envío con texto vacío solo si hay imagen**
     (D-A8); los adjuntos **no** aplican al comando directo `!` (se ignoran con aviso o se limpian);
   - limpiar `attachments` al enviar, al cambiar de sesión (`applyReady`) y al cambiar de workspace;
   - gate **D-A3**: `model.input?.includes("image")` → si no, el botón queda `disabled` con
     `title="El modelo actual no admite imágenes"` y el pie muestra el aviso.

10. **Chat** (`src/components/Chat.tsx`): en la burbuja de usuario, **antes del texto**, pintar
    `attachments`: miniaturas en fila (`flex-wrap gap-2`, `max-h-28 rounded border border-zinc-700`,
    clic → abrir en el visor de archivos si es del workspace, o ignorar) y chips de fichero con
    `title` = ruta completa. Sin tocar el resto del marcado (`data-msg-id` intacto).

### Fase 3 — Motor opencode

11. **`src/opencode/lib/prompt.ts`**: tipar el campo:
    ```ts
    files?: { uri: string; name?: string; description?: string }[];
    ```
    (dejar de usar `unknown[]`).

12. **`src/opencode/App.tsx`**: en el `sendPrompt(...)` de `send()` añadir
    `files: filesToOc(attachments)`; con D-A8, `text: text || "[imagen adjunta]"`.
    Gate D-A3 con `model.capabilities.input`.

13. **`src/opencode/Composer.tsx`**: botón ✛ + `AttachmentTray` (mismos handlers que Pi);
    ampliar `onSend(text, attachments)`; el tray **no** interfiere con la paleta `/` ni con `!`.

14. **`src/opencode/lib/adapters.ts`**: en `case "user"`:
    - emitir mensaje si `text.length > 0 || attachments.length > 0` (hoy se queda en silencio sin texto);
    - traducir `payload.files` → `UiAttachment` (si `uri` empieza por `data:` → miniatura; si
      `file://` → chip de referencia; solo se pinta, no se reenvía).

### Fase 4 — Drag & drop (Fase 5 del diseño original)

15. **`src/hooks/useDragDropAttachments.ts`** (nuevo, compartido por los dos shells — `src/opencode/`
    puede importar `src/hooks/` y `src/lib/`; la regla de aislamiento solo prohíbe `src/App.tsx`,
    `src/lib/pi.ts` y `src/types/pi.ts`):
    - `getCurrentWindow().onDragDropEvent(...)` dentro de un `useEffect` con **cleanup del
      `unlisten`** (montar una vez por shell, nunca por render);
    - `enter`/`over` → `setDragging(true)`; `leave`/`drop` → `false`;
    - `drop` → para cada `path` de `paths`, el **mismo pipeline del botón** (read → classify →
      re-encode → añadir al tray);
    - guardas: `paths.length === 0` (arrastres de texto/URL llegan sin rutas) → nada; modal de login
      abierto (`auth.flow`) o Ajustes abierto → no mostrar overlay;
    - la cola de adjuntos es la del shell: el hook recibe `onPaths(paths: string[])`.
16. **Overlay**: portal propio, `fixed inset-0 z-[100] pointer-events-none`, borde discontinuo
    `border-2 border-dashed border-amber-500/70`, fondo `bg-zinc-950/60`, texto mono
    «SUELTA AQUÍ ARCHIVOS O IMÁGENES». Pantalla completa (los eventos llegan al window aunque el
    arrastre pase sobre sidebar/chat; la posición física no hace falta convertirla).
17. **Montaje**: `useDragDropAttachments` en `src/App.tsx` (Pi) y `src/opencode/App.tsx`, apuntando al
    mismo handler del botón ✛.

### Fase 5 — Límites, export y docs

18. Gate D-A3 ya mencionado; aviso de límite (20 MiB) en el pie del compositor cuando falle la lectura.
19. **Export** (`src/lib/export.ts`): en Markdown, los adjuntos de texto salen como línea
    `Adjunto: /ruta`; las imágenes como nota `Imagen adjunta: nombre` (**nunca base64 en el export**).
    En JSON se incluyen los `attachments` tal cual (son datos ya en el mensaje).
20. **Docs**: actualizar `AGENTS.md` (bloque de estado + trampas) y `README.md` al terminar; este
    documento pasa a «implementado» con las decisiones que cambien.

---

## 4. Archivos tocados (resumen)

| Archivo | Cambio |
|---|---|
| `src/types/ui.ts` | `UiAttachment`, `UiTextMessage.attachments` |
| `src-tauri/src/lib.rs` | `pi_pick_files`, `pi_read_attachment`, `pi_send_prompt` ampliado |
| `src/lib/pi.ts` | wrappers + `prompt(images, files)` |
| `src/lib/attachments.ts` | **nuevo**: classify, encodeImage, límites, refs, `filesToOc` |
| `src/hooks/useDragDropAttachments.ts` | **nuevo**: evento nativo + overlay |
| `src/components/AttachmentTray.tsx` | **nuevo**: chips de adjuntos |
| `src/components/Chat.tsx` | pintar adjuntos en burbuja de usuario |
| `src/App.tsx` | botón ✛, estado, `send()`, gate, hook DnD (Pi) |
| `src/backend/piBridge.ts` | `handlePrompt` con images/files, `transcriptOf` con bloques image |
| `src/opencode/Composer.tsx` | botón ✛ + tray, `onSend(text, attachments)` |
| `src/opencode/App.tsx` | `files` en `sendPrompt`, gate, hook DnD |
| `src/opencode/lib/prompt.ts` | tipar `files` |
| `src/opencode/lib/adapters.ts` | `payload.files` → `UiAttachment` |
| `src/lib/export.ts` | adjuntos en MD/JSON |
| `tauri.conf.json` | solo si hace falta fijar `dragDropEnabled` (ver §6) |

---

## 5. Trampas conocidas (no reintroducir)

- **Nunca** loguear base64 ni contenido de ficheros en Rust/sidecar: solo longitudes (misma regla que
  `auth_answer` y su `redact()`).
- `prompt` del sidecar es **JSON-lines por stdin**: el base64 viaja dentro de una línea JSON; el
  re-encode en `canvas` (D-A2) lo mantiene manejable. No mandar imágenes en crudo de 8 MiB.
- Adapter de opencode `case "user"`: un mensaje **solo con adjuntos y sin texto** no puede quedarse en
  silencio (D-A8).
- El `ready` con la transcripción puede engordar con imágenes → respetar el tope de **D-A6**
  (10 MiB acumulados; si no, `[imagen no cargada]`).
- `Chat.tsx` usa `data-msg-id` para la búsqueda (N2) y el auto-scroll anclado: los adjuntos se pintan
  **dentro** del mismo nodo de mensaje, sin ids nuevos ni cambios en el orden.
- Los adjuntos se limpian en los mismos puntos que `input`: al enviar, al cambiar de sesión
  (`applyReady`) y al cambiar de workspace (sino, quedarían del proyecto anterior).
- El `! comando` directo no admite adjuntos (no pasan por el modelo): no mezclarlos.
- Steer con adjuntos: verificar con el SDK que las imágenes encoladas llegan al entregar (D-A5) —
  el mecanismo `_queuedMessagesWithImages` existe, pero hay que **probarlo**, no asumirlo.
- `onDragDropEvent` requiere **unmount limpio**: olvidar el `unlisten` acumera suscripciones y el
  overlay parpadea en cada evento.

---

## 6. Riesgos y fallbacks

| Riesgo | Impacto | Mitigación |
|---|---|---|
| **WebKitGTK no dispara `tauri://drag-drop`** (ha habido versiones de wry donde el drag nativo no llegaba) | DnD roto en Ubuntu | **Fallback**: `dragDropEnabled: false` + `onDrop` HTML5 con `dataTransfer.files` (WebKitGTK sí entrega los `File`), leídos con `FileReader` en el webview — de regalo se elimina Rust de esa vía. Se decide con la prueba de la Fase 1. |
| Permisos de eventos en `capabilities/default.json` | `onDragDropEvent` falla en consola | `core:default` incluye `core:event:default`; si aparece error de permiso, añadir `core:event:allow-listen` explícito. |
| Modelo sin modalidad `image` | El proveedor rechaza el turno | D-A3: bloqueo preventivo en la UI (ya hay `input`/`capabilities.input`). |
| Imagen > 20 MiB o no decodificable | Error tardío / IPC pesado | Tope en Rust + `canvas` con fallback al original; error claro en el pie. |
| opencode rechaza `text: ""` | 400 en el prompt | D-A8: texto marcador; validar con servidor real (QA §7). |
| Tamaño del `ready` con muchas imágenes | Carga inicial lenta | Tope D-A6 con marcador. |
| Modal (Login/Ajustes) abierto durante el arrastre | Confusión / adjunto a ciegas | No mostrar overlay mientras hay modal (el Login es de primer nivel `z-[90]`; el overlay iría en `z-[100]`, mejor no montarlo). |

---

## 7. Verificación

1. **Mecánica**: `npx tsc --noEmit` · `npm run build` · `cd src-tauri && cargo check` → limpios.
2. **Pi** (con modelo con `image`, p. ej. cualquiera de los listados en el sidebar):
   - ✛ → selector → adjuntar PNG → el mensaje lo pinta y el modelo lo describe;
   - adjuntar `.ts` → el modelo lo lee con `read` (comprobar la línea `Archivo adjunto: …` en el prompt);
   - **reabrir la sesión** → las miniaturas siguen en el hilo (transcript, D-A6);
   - enviar en **steer** con imagen durante una ejecución → la imagen llega al entregar (D-A5);
   - modelo sin `image` → botón bloqueado con aviso;
   - comando `!` → sin adjuntos.
3. **opencode** (contra un `opencode serve` desechable, patrón de `npm run qa-opencode`):
   - body de `POST /prompt` con `files: [{uri:"file://…"}]` y con `data:image/png;base64,…`;
   - mensaje de usuario **solo con adjuntos** pintado al recargar (`payload.files`);
   - `delivery: "steer"` con adjuntos;
   - `text: ""` → confirmar comportamiento y ajustar D-A8 si hace falta.
4. **Drag & drop** (las dos máquinas): arrastrar imagen + `.ts` desde el explorador → chips → envío;
   arrastrar texto seleccionado → nada; modal abierto → sin overlay; cambiar de sesión → tray vacío.
5. **Límites**: adjuntar >20 MiB → rechazo con aviso, sin congelar IPC ni la UI.
6. **Export**: MD/JSON con adjuntos → sin base64 en el MD.
7. **QA de funciones puras**: `npm run qa-attachments` (`scripts/qa-attachments.mjs`) → **10 PASS · 0 FAIL**
   (classify, fmtSize, dataUrlBytes/base64Of, attachmentRefLine/splitRefLine, nameFromPath, markerText,
   filesToOc, `attachmentsFromOc` y `toUiMessages` con mensaje solo-adjunto).

---

## 8. Lo que cambió al implementar

- **Rust en un módulo propio**: `src-tauri/src/attachments.rs` (patrón de `files.rs`: `spawn_blocking`,
  errores esperables, 5 tests; `cargo test --lib` = **145**). `lib.rs` solo añade `mod attachments;` y
  registra `pi_pick_files` / `pi_read_attachment`. El base64 está escrito a mano (no se añade el crate).
- **El filtro del diálogo**: en GTK un filtro sin patrones no muestra nada, así que `pi_pick_files`
  **ignora** los filtros vacíos y por defecto abre sin filtros (muestra todo). `pick_files` de
  `tauri-plugin-dialog` 2.8.4 confirmado; oneshot + timeout de 600 s como `pi_pick_folder`.
- **`kind` en Rust** = `image` | `text` | `file` según el mime detectado (magic bytes → extensión);
  `text` solo si UTF-8 válido sin NUL y ≤ 1 MiB (`MAX_TEXT_RETURN`); solo `image` devuelve `dataBase64`.
- **La línea de referencia la compone el frontend**, no el sidecar: por eso se separó la parte pura en
  `src/lib/attachmentsRefs.ts` (`REF_LINE_PREFIX`, `attachmentRefLine`, `splitRefLine`, `nameFromPath`,
  `classify`, `dataUrlBytes`, `base64Of`, `fmtSize`, `markerText`, `filesToOc`). Así el texto enviado al
  modelo y el transcript al reabrir coinciden. `src/lib/attachments.ts` conserva lo que necesita el
  webview o el IPC (`encodeImage`, `attachmentFromPayload`, `attachmentsFromPaths`) y reexporta lo puro.
- **D-A6, forma de la marca**: el marcador no va en `files`, sino como `skipped: true` en la entrada de
  imagen del transcript (`TranscriptImage`); `Chat.tsx` pinta `[imagen no cargada]`. `files` del
  transcript se reconstruye con `splitRefLine` sobre el texto.
- **El mensaje de usuario guarda el cuerpo completo** (con la referencia), y `Chat.tsx` pinta el cuerpo
  sin esas líneas cuando el mensaje tiene adjuntos (`shownText`), para no mostrar la ruta dos veces.
  La búsqueda (`src/lib/search.ts`) sí incluye nombres y rutas.
- **Wrappers compartidos** `pickFiles` / `readAttachment` en `src/lib/platform.ts` (`src/opencode/`
  no puede importar `src/lib/pi.ts`).
- **Compositor de opencode**: el recuadro ahora tiene la bandeja dentro y el botón ✛ en la esquina
  superior derecha, junto al de la ficha; el pie acepta `hint` para el aviso permanente de D-A3.
- **`adapters.ts` importa `../../lib/attachmentsRefs.ts` con extensión `.ts`**: hace falta para que
  `node --experimental-strip-types` (`npm run qa-attachments`) resuelva el módulo; Vite y tsc lo aceptan
  (`allowImportingTsExtensions`).
- **D-A8 validado solo en la función** (marcador `[imagen adjunta]` / `[fichero adjunto: nombre]`);
  falta la prueba contra un `opencode serve` real.

---

## 8. Esfuerzo estimado

| Fase | Estimación |
|---|---|
| 1 (tipos + Rust + base) | 1–1,5 días |
| 2 (Pi: protocolo + sidecar + UI) | 1–1,5 días |
| 3 (opencode) | 0,5 días |
| 4 (drag & drop) | 0,5–1 día (asumiendo que el drag nativo funciona; +0,5 si hace falta el fallback) |
| 5 (límites, export, docs, QA) | 0,5 días |
| **Total** | **4–5 días** |
