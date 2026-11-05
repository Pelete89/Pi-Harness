# Plan: mejora de la representación del chat

**Estado:** todas las fases (0–7) implementadas
**Ámbito:** `src/components/Chat.tsx`, `src/App.tsx`, `src/types.ts`, `src/index.css`, y en fases posteriores `src/backend/piBridge.ts` y `src-tauri/src/lib.rs`.

## 1. Diagnóstico actual

Basado en la captura de la ventana (`Captura desde 2026-11-05 20-19-07.png`) y en la lectura del código.

| # | Síntoma | Causa en el código |
|---|---------|--------------------|
| D1 | Líneas de ~1900 px de ancho, difíciles de leer. | `Chat.tsx` ocupa todo el ancho disponible; no hay máximo de columna. |
| D2 | Se ven `**negrita**`, `` `código` ``, `## título` y `- listas` sin formatear. | `renderText()` solo procesa bloques ```` ``` ````. El resto va como texto plano con `whitespace-pre-wrap`. |
| D3 | Los roles se distinguen mal. | Solo cambia el color de una etiqueta de 10 px (`[OPERADOR]` gris / `[PI]` ámbar). Mismo fondo y tipografía. |
| D4 | Bloques de código sin lenguaje, sin botón de copiar y sin resaltado. | `renderText()` descarta la primera línea (el lenguaje) y no muestra nada. |
| D5 | Sin marca temporal. | `UiMessage` no tiene fecha; el sidecar tampoco la envía en `transcript`. |
| D6 | El pensamiento del modelo no se ve. | El sidecar emite `thinking_delta` y `App.tsx` lo ignora. |
| D7 | Las herramientas solo aparecen en el panel inferior. | `ToolStatus` se renderiza fuera del flujo del chat. |
| D8 | Al leer historial, el chat te arrastra hacia abajo. | `Chat.tsx`: `useEffect(() => scrollIntoView, [messages])` se dispara en cada token. |
| D9 | El texto de la conversación no se puede seleccionar bien en bloques de código. | Consecuencia de D4 y de la falta de estilos para `pre`/`code` fuera del bloque. |

## 2. Principios

1. **Cada fase es independiente** y deja la app funcional. Se puede parar tras cualquier fase.
2. **Primero lo que no requiere dependencias nuevas** (CSS y estructura). Las dependencias van después y se justifican.
3. **Sin HTML crudo del modelo.** No usar `rehype-raw` ni `dangerouslySetInnerHTML`. El contenido del modelo es no confiable.
4. **Mantener el estilo del proyecto**: UI oscura, `zinc-950` de fondo, acento `amber-400`, etiquetas monoespaciadas, componentes funcionales.
5. **No tocar el protocolo** salvo donde la fase lo requiera explícitamente (fases 5 y 6).

## 3. Fases

### Fase 0 — Preparación (S)

**Objetivo:** tener una referencia para comparar y criterios para aceptar cada cambio.

- Capturar el estado actual de la ventana (ya existe: `Captura desde 2026-11-05 20-19-07.png`). Guardar una copia en `docs/img/chat-antes.png` si se quiere versionar.
- Preparar una **conversación de prueba fija** que cubra todos los casos: párrafos largos, listas anidadas, tabla GFM, negrita/cursiva/código en línea, enlace, encabezados, bloque de código con lenguaje y sin él, texto muy largo sin espacios, y un mensaje de error. Guardarla como texto en `docs/fixtures/chat-casos.md` para pegarla en el prompt y reproducir el mismo render.
  - Hecho: `docs/fixtures/chat-casos.md` (11 secciones, todos los casos).
- Confirmar que `npm run build` y `cargo check` pasan en la rama base.
  - Hecho: `npx tsc --noEmit` y `npm run build` OK.

**Criterio de salida:** existe la conversación de prueba y una captura de referencia.

---

### Fase 1 — Columna de lectura y roles (S, sin dependencias)

**Objetivo:** resolver D1 y D3 solo con estructura y CSS.

**Cambios**

- `Chat.tsx`:
  - Envolver los mensajes en un contenedor centrado con `max-w-[760px] mx-auto px-6`.
  - Cada mensaje pasa a tener un borde izquierdo de 2 px: ámbar (`border-amber-500/70`) para Pi y `border-zinc-700` para el operador.
  - Fondo sutil diferenciado: operador `bg-zinc-900/40`, Pi sin fondo.
  - Etiqueta de rol más legible: texto `text-[11px]`, `tracking-widest`, sin corchetes (`OPERADOR` / `PI`).
  - Separación vertical entre mensajes `space-y-6` en vez de la línea `border-b`.
- `index.css`: no se necesitan clases nuevas si todo es Tailwind.

**Criterios de aceptación**

- Ninguna línea de texto supera ~90 caracteres en la conversación de prueba con la ventana a 1280 px y a 2500 px.
- Se distingue de un vistazo qué mensaje es del operador.
- El estado vacío («SIN MENSAJES») sigue centrado.

**Verificación:** captura de la fixture a 1280 px y a pantalla completa, comparar con la referencia.

**Riesgos:** el `max-w` puede romper la tabla GFM de la fase 3. Dejar margen para `overflow-x-auto` en la fase 3.

**Implementado (2026-11-05)**

- Columna final: `READ_COLUMN` en `src/utils.ts` = `max-w-[720px] xl:max-w-[900px] 2xl:max-w-[1040px]`, aplicada al chat y al compositor (mismo ancho, alineados). El plan proponía 760 px fijos.
  - Medido con Inter 14 px y la ventana a pantalla completa (2540 px): bloque de mensaje 990 px, texto 964 px, línea más ancha 951 px ≈ **138 caracteres**.
  - A 1280 px de ventana la columna es de 900 px; el párrafo de la fixture rompe en líneas de ~120 caracteres. Con 700 px fijos rompía a 87–93 caracteres.
- Mensaje: `border-l-2` (`border-zinc-700` operador / `border-amber-500/70` Pi), `py-2 pl-4 pr-3`; fondo `bg-zinc-900/40` solo en el operador.
- Etiqueta: `font-mono text-[11px] tracking-widest`, sin corchetes, `text-zinc-400` (OPERADOR) y `text-amber-500` (PI); el aviso `streaming…` pasa a `text-[10px] tracking-normal`.
- Lista de mensajes: `flex flex-col gap-6` (sustituye a `border-b`); el estado vacío mantiene su bloque `h-full` centrado fuera de la columna.
- Composición: el compositor (`App.tsx`) usa la misma `READ_COLUMN`, con el borde superior a todo el ancho del panel; así la caja de entrada no desentona con una columna de chat estrecha.
- Verificación: captura de ventana (portal interactivo) de la fixture en los dos roles y comprobación aritmética de anchos sobre la propia captura.

---

### Fase 2 — Auto-scroll inteligente (S, sin dependencias)

**Objetivo:** resolver D8.

**Cambios**

- `Chat.tsx`:
  - Reemplazar el `scrollIntoView` incondicional por un ref al contenedor con scroll.
  - Mantener un estado `pinnedToBottom` que es `true` si el usuario está a menos de ~80 px del final.
  - Actualizar `pinnedToBottom` en el evento `onScroll`.
  - Solo hacer scroll al final si `pinnedToBottom` es `true`.
  - Cuando no está fijado y llega contenido nuevo, mostrar un botón flotante «↓ Nuevos mensajes» que al pulsarlo hace scroll al final.
- Al enviar un prompt propio (`send` en `App.tsx`), forzar `pinnedToBottom = true` para que el usuario vea su mensaje.

**Criterios de aceptación**

- Con una respuesta en streaming, si subes con la rueda, el chat no te devuelve al final.
- El botón aparece solo cuando hay contenido nuevo fuera de la vista.
- Al enviar un mensaje, el chat se desplaza al final.

**Verificación:** prueba manual con una respuesta larga en streaming. Confirmar en el log que el streaming sigue llegando.

**Implementado (2026-11-05)**

- `Chat.tsx`: ref al contenedor con scroll (`scrollRef`), `pinnedRef` (a ≤80 px del final) y `hasNew` (hay contenido fuera de la vista). El `scrollIntoView` incondicional desapareció.
- Contenido nuevo: si está anclado se baja en cada delta con `behavior: "auto"` (instantáneo, sin saltos de animación); si no, se marca `hasNew` y se muestra el botón flotante «↓ NUEVOS MENSAJES» (posicionado sobre el `relative` del contenedor, no dentro del área con scroll).
- El botón baja con `behavior: "smooth"` y, durante esos 600 ms, los eventos de scroll intermedios se ignoran (`ignoreScrollUntil`): si no, el propio `onScroll` de la animación desanclaba y el botón parpadeaba en pleno streaming.
- `App.tsx`: contador `pinRequest` que se incrementa al enviar un prompt (`send`) y en `applyReady` (sesión nueva o cargada); `Chat` lo recibe como prop y salta al final.
- Verificación: banco de pruebas temporal (`DevScroll.tsx`, borrado después) con streaming falso cada 120 ms, subida simulada a 0 px a los 3 s y clic programático en el botón a los 8 s. Resultado en las capturas: tras subir, `scrollTop=0` y `alFinal=false` con el botón visible aunque el streaming seguía; tras pulsarlo, `alFinal=true` y botón oculto, y el chat vuelve a seguir el final.

---

### Fase 3 — Markdown (M, con dependencias)

**Objetivo:** resolver D2 y parte de D9.

**Dependencias propuestas** (verificar compatibilidad con React 18 y Vite 5 al instalar):

- `react-markdown` (versión compatible con React 18).
- `remark-gfm` para tablas, listas de tareas, tachado y autolinks.

No añadir `rehype-raw`. El HTML que escriba el modelo se mostrará como texto escapado.

**Cambios**

- Nuevo `src/components/Markdown.tsx` que encapsula `ReactMarkdown` con `remarkGfm` y un mapa de componentes:
  - `p`, `h1`–`h3`, `ul`/`ol`/`li`, `blockquote`, `a` (abre en el navegador del sistema, `target="_blank" rel="noreferrer"`), `table` dentro de `overflow-x-auto`, `hr`.
  - `code` en línea: chip `bg-zinc-800 px-1 rounded font-mono text-[0.9em]`.
  - `pre`: lo gestiona la fase 4; de momento, contenedor con `overflow-x-auto`.
- `Chat.tsx`: sustituir `renderText()` por `<Markdown text={m.text} />`. Eliminar la lógica de split por ```` ``` ````.
- `index.css`: estilos mínimos para que los márgenes de `p` y `ul` sean consistentes con la tipografía actual (`text-sm leading-relaxed`).

**Criterios de aceptación**

- La conversación de prueba se renderiza sin `**`, `` ` ``, `#` ni `- ` visibles.
- Una etiqueta `<script>` o `<img onerror>` escrita por el modelo aparece como texto, no se ejecuta.
- Las tablas anchas hacen scroll horizontal dentro del mensaje, no desbordan la columna.
- Los enlaces no navegan dentro de la ventana de la app.

**Verificación:** captura de la fixture; prueba de escape con un mensaje que contenga HTML; `npm run build` y revisión del tamaño del bundle (`dist/assets/*.js`) antes y después.

**Riesgos**

- Aumento del bundle (esperado unos cientos de KB; medir).
- Enlaces: en Tauri, `target="_blank"` puede abrir una ventana nueva de la webview. Hay que interceptar el clic y usar `@tauri-apps/plugin-opener` o un comando Rust. Ver decisión D-2.
- Durante el streaming, el Markdown se re-parsea en cada token. Medir rendimiento con respuestas largas; si hace falta, parsear solo al terminar el mensaje y mostrar texto plano mientras transcurre.

**Implementado (2026-11-05)**

- Dependencias: `react-markdown@10` + `remark-gfm@4` (compatibles con React 18 y Vite 5). Sin `rehype-raw`: el HTML del modelo se muestra como texto (verificado con `<script>alert()</script>` y `<img onerror>` en la fixture).
- `src/components/Markdown.tsx`: mapa de componentes con el estilo de la app (h1–h4 en mono, `p` con márgenes, listas con marcador `zinc-600`, listas de tareas con checkbox de solo lectura, cita con borde, `hr`, chips de código en línea, `pre` con scroll, tablas dentro de `overflow-x-auto` con `min-w-[6rem]` por celda para que las anchas hagan scroll en vez de aplastarse, y enlaces ámbar subrayados). Exportado con `memo`.
- `Chat.tsx`: `renderText()` y el split por ```` ``` ```` eliminados; ahora `<Markdown text={m.text} />`.
- **D-2 (enlaces)**: comando Rust propio `pi_open_url` (`src-tauri/src/lib.rs`) que valida el esquema (`http`, `https`, `mailto`) y lanza `xdg-open`. El clic hace `preventDefault()`: la webview no navega nunca. Wrapper en `src/lib/pi.ts` (`pi.openUrl`).
- **D-5 (streaming)**: medido con `renderToStaticMarkup` en Node → 1,6 ms por render con 286 caracteres, 3,3 ms con 1144, 8,1 ms con 3432 y 17,9 ms con 8580. A 60 tokens/s un mensaje de 3,4 KB costaba ~480 ms de CPU por segundo. Mitigación elegida (mejor que el texto plano hasta el final): **acumular deltas y volcar al estado cada 100 ms** (`STREAM_FLUSH_MS` en `App.tsx`), con volcado inmediato en `message_end`, `agent_settled` y al cambiar de sesión. El formato se ve en vivo y el coste de parseo baja ~6x. `thinking_delta` de la fase 6 debe reutilizar el mismo mecanismo.
- Bundle: `dist/assets/index-*.js` pasa de 166,43 kB a 335,17 kB (gzip 53,32 → 104,17 kB).
- Verificación: capturas de la fixture (énfasis, listas anidadas, tachado, chips, cita, tabla, HTML escapado) y de un transcript real (chips, tabla, negritas), más un banco temporal con streaming simulado a 10 volcados/s para confirmar que el Markdown se renderiza también a mitad de stream.

---

### Fase 4 — Bloques de código (M, dependencia opcional)

**Objetivo:** resolver D4 y completar D9.

**Cambios**

- `Markdown.tsx`: componente `pre`/`code` para bloques con lenguaje (`className="language-xxx"` lo genera `react-markdown`):
  - Cabecera con el nombre del lenguaje (monoespaciada, `text-[10px]`) y botón «Copiar» que cambia a «Copiado» durante 1.5 s.
  - Cuerpo con `overflow-x-auto`, `text-xs`, `leading-relaxed`, fondo `zinc-900`, borde `zinc-800`.
- Resaltado de sintaxis, opcional:
  - Opción A: `shiki` con tema oscuro. Mejor calidad, bundle más grande, carga asíncrona recomendable.
  - Opción B: `highlight.js` solo con los lenguajes habituales (ts, js, rust, bash, json, python). Bundle menor.
  - Decisión D-3.

**Criterios de aceptación**

- Un bloque sin lenguaje muestra cabecera «texto» o similar, no nada.
- «Copiar» deja en el portapapeles el contenido exacto, sin la cabecera.
- Bloques de 200 columnas hacen scroll horizontal y no rompen la columna.

**Verificación:** pegar en la fixture un bloque de cada tipo y comprobar copiar con un pegado de prueba.

**Riesgos:** el portapapeles en WebKitGTK puede requerir `navigator.clipboard` con permisos; si falla, usar el fallback de `document.execCommand("copy")` y documentarlo.

**Implementado (2026-11-05)**

- `src/components/CodeBlock.tsx` (nuevo): cabecera `font-mono text-[10px] uppercase tracking-widest` con el lenguaje (o «texto») y botón de copiar con tres estados: `copiar` → `✓ copiado` (1,5 s) → reposo, y `✗ no se pudo` si el portapapeles lo rechaza. Cuerpo `<pre>` con `overflow-x-auto`, `text-xs leading-relaxed`, `zinc-900` y borde `zinc-800`.
- `Markdown.tsx`: el componente `pre` lee el nodo hast hijo (el `code`) para sacar `language-…` y el texto plano, y delega en `CodeBlock`. Si no hay `code` hijo, cae al `pre` plano. El `code` del mapa queda solo para el código en línea.
- **D-3 resuelta**: `highlight.js@11` con **11 lenguajes** registrados a mano (ts, js, json, bash, rust, python, css, xml, yaml, markdown, diff) más un mapa de alias (`tsx→typescript`, `sh→bash`, `yml→yaml`, `html→xml`…). Los bloques con lenguaje desconocido se pintan como texto con su etiqueta. Colores de token en `index.css` (`.hljs-*`) con la paleta zinc/ámbar de la app, sin importar un tema de hljs. Coste: **+68 kB** (335,20 → 403,43 kB; gzip 104,18 → 125,74).
- `utils.ts`: `copyToClipboard()` usa `navigator.clipboard.writeText` y, si no existe o lanza, cae a `textarea` + `document.execCommand("copy")`. En WebKitGTK **hace falta gesto de usuario**: un `.click()` programático no copia (lo comprobamos), el clic real sí.
- El HTML que se inyecta con `dangerouslySetInnerHTML` es el que genera highlight.js a partir del código **ya escapado**; no es HTML del modelo y no reabre el camino de `rehype-raw`.
- Verificación: banco temporal con bloques tsx, sin lenguaje, de 200 columnas y con lenguaje inexistente; el copiado se comprobó pegando el bloque TSX real (coincide byte a byte, sin cabecera).

---

### Fase 5 — Marca de tiempo (S–M, toca el protocolo)

**Objetivo:** resolver D5.

**Cambios**

- `src/types.ts`: añadir `at?: number` (epoch ms) a `UiMessage`.
- `App.tsx`: asignar `at: Date.now()` a los mensajes creados en vivo (`send`, `text_delta`).
- `src/backend/piBridge.ts`: en `transcriptOf`, incluir la marca de tiempo del mensaje original (`m.timestamp` de la entrada de sesión, si existe). Verificar el campo en `docs/session-format.md` del core antes de implementar.
- `src/types.ts` (`ReadyPayload.transcript`): añadir `at?: number`.
- `Chat.tsx`: mostrar la hora (`HH:mm`) en la cabecera del mensaje, alineada a la derecha, con `title` completo al pasar el ratón.

**Criterios de aceptación**

- Los mensajes cargados de una sesión antigua muestran la hora original, no la de carga.
- Los mensajes nuevos muestran la hora de envío o de primer token.
- Si una entrada no trae fecha, no se muestra nada (no inventar).

**Verificación:** abrir una sesión antigua del sidebar y comparar la hora con el campo `timestamp` del JSONL (`~/.pi/agent/sessions/...`).

**Riesgos:** formato de `timestamp` del JSONL (ISO string); zona horaria local.

**Implementado (2026-11-05)**

- Ojo con los dos formatos: la entrada JSONL lleva `timestamp` ISO, pero el **mensaje** dentro de ella lleva `timestamp` en **epoch ms** (`docs/message-types.md`). El sidecar usa el del mensaje.
- `piBridge.ts`: `transcriptOf` devuelve `at` (`message.timestamp`) y `message_end` lo incluye; verificado contra el JSONL: el `at` del sidecar coincide ms a ms con el `timestamp` guardado (201/201 mensajes con `at` en una sesión real).
- `types.ts`: `UiMessage.at` y `ReadyPayload.transcript[].at`.
- `App.tsx`: `at: Date.now()` en el prompt propio y en el primer delta del asistente; `message_end` fija el `at` definitivo del SDK; `applyReady` copia el del transcript.
- `utils.ts`: `hhmm()` y `fullDate()`; `Chat.tsx` pinta la hora a la derecha de la cabecera (`ml-auto`, mono 10 px, zinc-600) con `title` de fecha completa. Si `at` falta, no se pinta nada.
- Verificación: `renderToStaticMarkup` del `Chat` → aparece `23:07` para el mensaje con fecha y **cero** marcas para el que no la tiene; captura de ventana con el transcript real mostrando 23:07 / 23:08.

---

### Fase 6 — Pensamiento colapsable (M, toca el protocolo)

**Objetivo:** resolver D6.

**Cambios**

- `piBridge.ts`:
  - En `bindEvents`, `thinking_delta` ya se emite; confirmar que el delta llega (`assistantMessageEvent.type === "thinking_delta"`).
  - En `transcriptOf`, incluir bloques `thinking` del contenido del mensaje si existen en la sesión guardada (confirmar tipo en `docs/message-types.md`).
- `types.ts`: añadir `thinking?: string` a `UiMessage`.
- `App.tsx`: manejar `thinking_delta` acumulando en el último mensaje del asistente en streaming, igual que `text_delta`.
- `Chat.tsx`: bloque plegado por defecto sobre la respuesta, con etiqueta «Razonamiento» y número de caracteres. Abierto automáticamente mientras hay streaming de pensamiento y no hay texto aún.

**Criterios de aceptación**

- Con un modelo que razona, el bloque aparece durante el streaming y se pliega al terminar.
- Un modelo sin razonamiento no muestra el bloque.
- El texto de la respuesta no se mezcla con el pensamiento.

**Verificación:** usar un modelo con `reasoning: true` (la lista de modelos muestra cuáles). Comparar con el log `[bridge] <- {"type":"thinking_delta"...}`.

**Riesgos:** algunos modelos emiten el pensamiento como texto normal con etiquetas. Confirmar el caso concreto antes de implementar.

**Implementado (2026-11-05)**

- `piBridge.ts`: nuevo `thinkingOf(content)` que extrae los bloques `{type:"thinking"}` (verificado en `docs/message-types.md` del core y en las sesiones reales); `transcriptOf` devuelve `{role,text,thinking?}` y conserva mensajes que sólo tienen razonamiento (turnos de sólo `toolCall`, por ejemplo). `message_end` incluye también `thinking`, y `bindEvents` ya reemitía `thinking_delta`.
- `types.ts`: `UiMessage.thinking?: string` y `ReadyPayload.transcript[].thinking?`.
- `App.tsx`: `pushDelta` pasa a recibir el flujo (`"text"` | `"thinking"`) con dos buffers y un único temporizador de 100 ms; `flushStream` vuelca ambos en el mismo mensaje. `message_end` fija el pensamiento definitivo y `applyReady` limpia los dos buffers.
- `Chat.tsx` + `components/Thinking.tsx` (nuevo): fila plegable «RAZONAMIENTO · N car.» con chevron, encima de la respuesta. Se abre sola mientras el modelo piensa y no hay texto (`active`), se pliega cuando empieza la respuesta o termina el turno, y respeta el toggle manual (`touched`). Dentro, mono `text-xs`, `max-h-72` con scroll y cursor de streaming.
- El texto de la respuesta y el pensamiento nunca se mezclan: `textOf` sólo lee bloques `text` y `thinkingOf` sólo `thinking`.
- Verificación: transcript real con 8 mensajes de razonamiento (7807, 1947, 1585… caracteres) plegados; banco temporal con un bloque terminado (plegado) y otro en vivo (`pensando…`, abierto). El banco del sidecar con `node pi-bridge/piBridge.mjs` falló por un **429 [overloaded]** del proveedor (queda documentado en la sesión como `stopReason: "error"`), no por el código.

---

### Fase 7 — Herramientas en línea (L, cambia el modelo de datos)

**Objetivo:** resolver D7.

**Cambios**

- `types.ts`: `UiMessage` pasa a ser una unión: `{ kind: "text", ... }` o `{ kind: "tool", toolId, name, args, status, result, durationMs }`.
- `App.tsx`: al recibir `tool_start`, insertar una entrada `kind: "tool"` en `messages` en el orden de llegada. `tool_end` actualiza esa entrada. El estado `tools` puede mantenerse para el panel si se conserva.
- `Chat.tsx`: tarjeta plegable: cabecera con icono de estado, nombre de herramienta, resumen de argumentos (`toolSummary`), y al desplegar, argumentos completos y resultado truncado a N líneas.
- `ToolStatus.tsx`: decidir si se elimina o se deja solo como indicador de ejecución en curso (decisión D-4).
- Sidecar: el resultado de `tool_end` ya llega en `result`; verificar su tamaño antes de enviarlo entero (truncar en el sidecar si es grande).

**Criterios de aceptación**

- Las herramientas aparecen en el chat en el orden en que se ejecutaron, intercaladas con el texto.
- Una herramienta con error se marca en rojo.
- Un resultado de 10 000 líneas no bloquea el render (truncado y expandible).

**Verificación:** prompt que ejecute `bash` y `read` varias veces; comprobar el orden en el chat y el log.

**Riesgos:** cambio de modelo de datos que afecta a `applyReady` y a la carga de transcripts (las herramientas de una sesión antigua no están en `transcript` actual, que solo incluye user/assistant). Habría que extender `transcriptOf` para incluir `toolResult`. Es el cambio de mayor alcance; conviene hacerlo al final.

**Implementado (2026-11-05)**

- `types.ts`: `UiMessage` es ahora una unión `UiTextMessage | UiToolMessage` (con `kind`). `UiToolMessage` lleva `toolId` (el `toolCallId`), `name`, `args`, `status`, `result`, `resultTruncated`, `durationMs` y `at`. Nuevo tipo `TranscriptEntry` (texto o herramienta) para el payload `ready`.
- Sidecar: `transcriptOf` hace **dos pasadas** (primero recoge los `toolResult` por `toolCallId`, luego recorre los mensajes y emite las llamadas `toolCall` en su sitio) y `resultText()` serializa resultados que no son string. Los resultados se recortan a **6000 caracteres** (`truncateResult`) tanto en el transcript como en `tool_end`, con la marca `resultTruncated` para que la UI lo avise.
- `App.tsx`: `tool_start` inserta una tarjeta `kind:"tool"` en `messages` en el orden de llegada; `tool_end` la actualiza por `toolId` (estado, duración, resultado). Como ahora hay tarjetas entre medias, el mensaje del asistente en streaming se localiza por **id** (`streamMsgId`) y no por posición: `flushStream` ya no asume que el último elemento sea el mensaje en curso, y `message_end` cierra ese id concreto.
- `components/ToolCard.tsx` (nuevo): cabecera con icono de estado (`Loader2` girando / ✓ / ✗), nombre en mono, `toolSummary` de los args, duración, hora y chevron; al desplegar, argumentos JSON y resultado (máximo 40 líneas y `max-h-56` con scroll) con aviso «resultado recortado». Las tarjetas con error van en rojo.
- **D-4 resuelta**: `ToolStatus.tsx` queda sólo como indicador de **lo que se está ejecutando** (se oculta sin herramientas activas); el historial vive en el hilo.
- Verificación: sesión real con **294 herramientas** reconstruidas en orden (bash/read, resultados de 102 a 6000 caracteres, los grandes marcados como recortados) y captura del transcript con tarjetas intercaladas entre los mensajes; banco temporal con tarjeta hecha, con error, con resultado recortado y en ejecución.

---

## 4. Decisiones pendientes

| ID | Decisión | Opciones | Recomendación | Resuelto |
|----|----------|----------|---------------|----------|
| D-1 | Renderizador Markdown | `react-markdown` + `remark-gfm` / parser propio | `react-markdown`: más seguro y mantenido que un parser propio. | **Sí (fase 3)**: `react-markdown@10` + `remark-gfm@4`, sin `rehype-raw`. |
| D-2 | Enlaces en Tauri | `@tauri-apps/plugin-opener` / comando Rust propio | Plugin oficial, si no se quiere añadir Rust propio. | **Sí (fase 3)**: comando propio `pi_open_url` con `xdg-open` y validación de esquema (menos dependencias que el plugin). |
| D-3 | Resaltado de código | `shiki` / `highlight.js` / ninguno | `highlight.js` con lenguajes acotados, por tamaño. | **Sí (fase 4)**: `highlight.js` con 11 lenguajes y alias, colores propios en `index.css`. |
| D-4 | Panel de herramientas tras la fase 7 | eliminar / dejar solo indicador en curso | Dejar indicador en curso; el historial pasa al chat. | **Sí (fase 7)**: el panel sólo muestra herramientas en ejecución y se oculta si no hay ninguna. |
| D-5 | Renderizado durante streaming | re-parsear en cada token / texto plano hasta el final | Medir en fase 3; si va lento, texto plano durante el streaming. | **Sí (fase 3)**: ni una cosa ni la otra — se mantiene el Markdown en vivo pero se vuelca al estado cada 100 ms (`STREAM_FLUSH_MS`). |

## 5. Orden recomendado y esfuerzo

1. Fase 0 — preparación (S) — **hecha** (fixture `docs/fixtures/chat-casos.md`)
2. Fase 1 — columna y roles (S) — **hecha**
3. Fase 2 — auto-scroll (S) — **hecha**
4. Fase 3 — Markdown (M) — **hecha**
5. Fase 4 — código (M) — **hecha**
6. Fase 5 — timestamps (S–M) — **hecha**
7. Fase 6 — pensamiento (M) — **hecha**
8. Fase 7 — herramientas en línea (L) — **hecha**

Las fases 1 y 2 se pueden hacer en la misma sesión. La 3 y la 4 juntas tienen sentido porque comparten `Markdown.tsx`.

## 5.b Estado de lo implementado

| Fase | Archivos tocados | Verificación |
|---|---|---|
| 0 | `docs/fixtures/chat-casos.md` | — |
| 1 | `Chat.tsx`, `utils.ts` (`READ_COLUMN`), `App.tsx` (compositor alineado) | capturas de ventana + medidas de ancho sobre la captura |
| 2 | `Chat.tsx`, `App.tsx` (`pinRequest`) | banco temporal con streaming simulado y scroll/clic programáticos |
| 3 | `Markdown.tsx` (nuevo), `Chat.tsx`, `App.tsx` (throttle), `lib/pi.ts`, `src-tauri/src/lib.rs` (`pi_open_url`), `package.json` | fixture con HTML escapado + transcript real + benchmark de parseo y tamaño de bundle |
| 4 | `CodeBlock.tsx` (nuevo), `Markdown.tsx`, `index.css`, `utils.ts`, `package.json` | banco con 4 tipos de bloque + pegado del bloque copiado |
| 5 | `piBridge.ts` (sidecar), `App.tsx`, `types.ts`, `utils.ts`, `Chat.tsx` | `at` del sidecar vs JSONL + captura de horas |
| 7 | `ToolCard.tsx` (nuevo), `Chat.tsx`, `App.tsx`, `types.ts`, `ToolStatus.tsx`, `piBridge.ts` (sidecar) | sesión real con 294 herramientas + banco con los 4 estados |
| 6 | `Thinking.tsx` (nuevo), `Chat.tsx`, `App.tsx`, `types.ts`, `piBridge.ts` (sidecar) | transcript real con razonamiento + banco plegado/en vivo |

## 6. Verificación transversal

Para cada fase:

- `npx tsc --noEmit` y `npm run build` pasan.
- `cargo check` pasa si la fase toca Rust.
- Si toca el sidecar: `npm run build-sidecar` y prueba directa con `node pi-bridge/piBridge.mjs` (protocolo JSON por stdin/stdout).
- La app se reinicia (el sidecar no se recarga en caliente, ver `AGENTS.md`).
- Captura de la conversación de prueba con el portal (modo zona) y comparación con la referencia.
- Se borran las capturas de prueba de `~/Imágenes/` al terminar.

## 7. Fuera de alcance

- Edición o reenvío de mensajes anteriores.
- Exportar la conversación.
- Búsqueda dentro del chat.
- Temas claros (la UI es solo oscura).
