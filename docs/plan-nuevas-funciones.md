# Plan: cuatro funciones que quedaron fuera del plan de render

**Estado:** N1 (exportar), N2 (búsqueda) y N4 (tema) **implementadas**; N3 (editar/reenviar) pendiente. Ver §8.
**Fecha:** 2026-11-05
**Origen:** sección 7 de `docs/plan-chat-render.md` (fases 0–7 ya implementadas).
**Ámbito previsto:** `src/components/` (Chat, Sidebar, Markdown, ToolCard), `src/App.tsx`, `src/lib/`, `src/backend/piBridge.ts`, `src-tauri/src/lib.rs`, `src/index.css`, `tailwind.config.js` y `src/types.ts`.

---

## 1. Diagnóstico

El plan de render dejó fuera, a propósito, cuatro funciones que no son «representación del chat» sino producto nuevo. Hoy el código está en un punto que las hace viables, y conviene dejarlas planificadas antes de que el modelo de datos siga creciendo.

| # | Función | Por qué quedó fuera | Estado del código que la habilita |
|---|---------|---------------------|-----------------------------------|
| N1 | **Exportar la conversación** | No es render | `UiMessage` es unión texto/herramienta con `thinking`, `at`, `result` y `durationMs`; ya existe `copyToClipboard()` y un patrón de diálogo GTK (`pi_pick_folder`) para guardar en disco |
| N2 | **Búsqueda dentro del chat** | No es render | Los mensajes viven en un array plano en `App.tsx`; el peor hilo real hoy son **656 mensajes / 8,1 MB de JSONL** y se renderizan **todos** (solo el Markdown está memoizado) |
| N3 | **Editar y reenviar mensajes** | No es render y toca el modelo de sesión | El core expone `session.sessionManager` con `branch()`, `appendContextEdit()`, `getTree()`, `getLeafId()` y `session.refreshContext()`; la sesión ya es un árbol (`id`/`parentId`) y guarda ramas abandonadas |
| N4 | **Tema claro** | No es render y es diseño | La UI es dark-only: **~180 ocurrencias de `zinc-*`/`amber-*` repartidas en 10 archivos** (`Sidebar` 31, `Markdown` 19, `ToolCard` 16, `Chat` 10, `Thinking` 8, `ToolStatus` 7, `index.css` 6, `Dropdown` 6, `CodeBlock` 5, `App` 5) |

### Restricciones que condicionan el diseño

1. **La sesión de Pi es la fuente de verdad**, no la UI. Cualquier función que cambie el historial (N3) tiene que cambiar la sesión y luego **resincronizar** la UI, no al revés.
2. **El sidecar es la única puerta al core**. Toda capacidad nueva del SDK (ramas, ediciones de contexto) se expone como comando del protocolo, no se inventa en el frontend.
3. **Rendimiento ya medido**: re-parsear Markdown cuesta 8–18 ms por mensaje grande; el streaming ya se amortigua a 100 ms. N2 y N4 no deben introducir re-renders por tecla ni por token.
4. **La webview no navega ni escribe ficheros por su cuenta**: los diálogos nativos y el disco pasan por comandos Rust (patrón ya usado con `pi_pick_folder`).

---

## 2. Principios

1. **Cada novedad es independiente** y deja la app usable; se puede parar tras cualquiera.
2. **Sin tocar el protocolo si no hace falta**: N1 y N4 son 100 % de UI/serialización; N2 es de UI; solo **N3 amplía el protocolo** (y por eso va al final).
3. **Nada de estado duplicado**: si un dato está en la sesión, se lee de la sesión.
4. **Mantener el estilo**: UI oscura industrial, componentes funcionales, estado en `App.tsx`, comentarios y textos en español.
5. **Medir antes de optimizar**: si la búsqueda va fluida con 656 mensajes, no se virtualiza.

---

## 3. Fases

### Fase N1 — Exportar la conversación (S–M, sin tocar el protocolo)

**Objetivo:** sacar el hilo actual de la app en un formato fiel y reutilizable.

**UX propuesta**

- Botón `EXPORTAR` en el pie del sidebar (junto a modelo/thinking) o un `⋯` en la cabecera del chat.
- Menú simple con dos acciones: **Copiar como Markdown** y **Guardar como…** (Markdown o JSON).
- Aviso breve tras la acción (`COPIADO` 1,5 s, reutilizando el patrón de `CodeBlock`).
- Deshabilitado si no hay mensajes.

**Cambios**

- `src/lib/export.ts` (nuevo):
  - `exportMarkdown(messages: UiMessage[], meta: { model, sessionId, cwd, exportedAt }): string`
    - Cabecera del documento (`# PI // HARNESS`, modelo, proyecto, fecha).
    - Mensajes de texto: `## OPERADOR` / `## PI` + hora, cuerpo tal cual.
    - Razonamiento: bloque `<details><summary>Razonamiento (N car.)</summary>` con el texto (no contaminar el cuerpo).
    - Herramientas: `### 🔧 bash — ✓ 3,1 s` + ` ```bash ` con los argumentos y ` ``` ` con el resultado; si `resultTruncated`, nota explícita.
    - Separadores `---` entre mensajes.
  - `exportJson(messages, meta): string` → `JSON.stringify({meta, messages}, null, 2)`.
- `src-tauri/src/lib.rs`: comando `pi_save_text(suggested: String, contents: String) -> Result<Option<String>, String>` con `gtk::FileChooserDialog::with_buttons(…, FileChooserAction::Save, …)`, `set_current_name()`, `run()` en `run_on_main_thread` y respuesta por `oneshot` (mismo patrón que `pi_pick_folder`, ya probado). Validación: extensión sugerida según el formato, sin sobreescribir sin confirmación (`set_do_overwrite_confirmation(true)`).
- `src/lib/pi.ts`: `saveText(suggested, contents)`.
- `src/App.tsx`: `exportConversation(kind)` que toma `messages` + `model` + `workspace` y llama a la serialización; errores al `setError` de siempre.

**Criterios de aceptación**

- El Markdown exportado se renderiza en cualquier visor sin `**` ni vallas rotas, conservando tablas y bloques de código.
- El JSON contiene todos los mensajes con `kind`, `at`, `thinking`, `result`, `durationMs` y `resultTruncated`.
- Exportar no cambia nada del estado de la sesión ni del hilo en pantalla.
- Con herramientas recortadas, el export lo dice (no finge un resultado completo).

**Verificación:** exportar el hilo largo (656 mensajes) y comparar 3 mensajes a mano; abrir el `.md` en un visor; `npm run build` + `cargo check`.

**Riesgos:** nombre de fichero con caracteres raros (sanear `suggested` a `[a-z0-9-_.]`); contenidos gigantes (8 MB → el comando viaja por IPC; si molesta, escribir desde Rust con la ruta y un fichero temporal en lugar de mandar la cadena completa — ver D-6).

---

### Fase N2 — Búsqueda en el chat (M)

**Objetivo:** encontrar algo en hilos largos sin recorrerlos a mano.

**UX propuesta**

- `Ctrl+F` (y botón lupa en la cabecera del chat) abre una barra flotante sobre el chat, estilo navegador: campo, `n/m` coincidencias, `↑`/`↓`, `Esc` para cerrar.
- Al escribir: filtro incremental con **resaltado de coincidencias en el texto del mensaje** y salto automático a la primera.
- Botón «solo mensajes» vs «todo» (incluye herramientas: nombre, resumen y resultado).

**Cambios**

- `src/components/SearchBar.tsx` (nuevo): campo + contador + navegación + cerrar; `Esc` con `keydown` global registrado mientras está abierta.
- `src/lib/search.ts` (nuevo):
  - `normalizeText(s)` → minúsculas sin diacríticos (`normalize("NFD").replace(/\p{Diacritic}/gu, "")`).
  - `buildIndex(messages): { id, haystack }[]` en `useMemo` sobre `messages`.
  - `findMatches(index, query): string[]` (ids en orden).
- `src/components/Chat.tsx`:
  - `data-msg-id={m.id}` en el contenedor de cada mensaje (necesario para el salto).
  - `useImperativeHandle`/props `focusId` → `scrollIntoView({block:"center"})` y flash (clase temporal `ring-1 ring-amber-500/60`).
  - Resaltado: **opción A (recomendada, ya)**: pasar `highlight={query}` a `Markdown.tsx` y que este inyecte `mark` mediante un plugin de rehype propio (transformación hast, sin `rehype-raw`); **opción B**: no resaltar dentro del Markdown y limitarse a saltar + flash (más barato). Ver D-8.
- `src/App.tsx`: estado `search: { open, query, matches, index }` (o dentro de `Chat` si no lo necesita el resto). Recomendación: dentro de `Chat` para no re-renderizar el sidebar por tecla.

**Criterios de aceptación**

- Buscar una palabra del medio del hilo largo: contador correcto, `↓` va al siguiente y el mensaje queda visible y marcado.
- Búsqueda insensible a mayúsculas y acentos (`nino` encuentra `niño`).
- Con la barra abierta, escribir no dispara scroll al final (no pelea con el auto-scroll anclado).
- Sin coincidencias: estado vacío claro, sin saltos.
- El hilo se mantiene fluido al teclear (medir; si no, D-9).

**Verificación:** en el hilo de 656 mensajes, buscar algo repetido (`bash`), algo de un solo mensaje y algo inexistente; medir el tiempo de tecleo con las DevTools o `performance.now()` temporal.

**Riesgos:** resaltar dentro de Markdown puede romper nodos (código en bloque, tablas) → limitar el `mark` a nodos `text` que no estén dentro de `code`/`pre`; y el coste de re-render si se resalta en todos los mensajes a la vez (mitigación: memoizar por mensaje y solo recalcular el que cambia).

---

### Fase N3 — Editar y reenviar mensajes (L, toca el protocolo y el modelo de sesión)

**Objetivo:** corregir un prompt y rehacer el turno desde ahí, sin inventar historial.

> **Prerrequisito técnico (parte de esta fase):** hoy `transcriptOf()` se construye desde `session.state.messages`. Para editar hay que trabajar con **entradas** del árbol (`sessionManager.getBranch()` / `getEntries()`), que son las que tienen `id`. Conviene refactorizar `transcriptOf` para que recorra la **rama activa** del manager y adjunte `entryId` a cada entrada; así el transcript coincide siempre con lo que el modelo verá.

**UX propuesta**

- Icono ✎ en cada mensaje del operador (solo con el agente **idle**; oculto en mensajes cargados de una sesión de solo lectura… hoy todas son editables, ver D-10).
- Al pulsar: el mensaje se convierte en un editor (textarea con el texto) con `Cancelar` / `Editar y reenviar`.
- Confirmación explícita si hay mensajes posteriores: «Se descartarán N mensajes posteriores de la vista. La rama anterior queda guardada en el fichero de sesión».
- Tras reenviar: la UI se sustituye por la rama nueva y el agente responde.

**Cambios**

- `src/backend/piBridge.ts`:
  - `transcriptOf` sobre la rama activa + `entryId` en las entradas de texto.
  - Comandos nuevos:
    - `edit_resend{ entryId, text }` → valida que la entrada sea `user`; `sessionManager.branch(entry.parentId ?? null)`; `session.refreshContext()`; `session.prompt(text)`; emitir evento `transcript{sessionId, transcript[]}` para que la UI resincronice.
    - `resend{ entryId }` → lo mismo sin cambiar el texto (útil para reintentar tras un error del proveedor, como los 429 ya vistos).
    - `rewind{ entryId }` (opcional, mismo mecanismo sin `prompt`).
  - Guardas: rechazar si `session.isStreaming`; rechazar ids inexistentes o de rol no `user`; devolver `error` del protocolo con mensaje claro.
- `src/types.ts`: `TranscriptEntry` de texto con `entryId?: string`; `UiTextMessage.entryId?: string`; evento `transcript` en `PiEvent`.
- `App.tsx`: manejar `transcript` (reemplaza `messages`, igual que `applyReady` pero sin reiniciar sesión); estado `editingId`; acciones `editAndResend(entryId, text)` y `resend(entryId)`.
- `Chat.tsx` + `EditingMessage.tsx` (o inline): botón ✎, editor y confirmación.
- `Sidebar`/`App`: no hace falta nada más; la sesión no se recarga (misma sesión, distinta hoja).

**Criterios de aceptación**

- Editar el tercer mensaje de un hilo: la vista queda con los dos primeros + el editado + la nueva respuesta; el JSONL conserva la rama anterior (`parentId` intacto) y `getLeafId()` apunta al último mensaje nuevo.
- Al reabrir esa misma sesión desde el sidebar, se ve la rama nueva (la hoja), no la vieja.
- Con el agente ocupado, el botón está deshabilitado y el comando rechaza la petición.
- Un `entryId` inválido devuelve error sin romper la UI.
- Reenviar tras un 429 vuelve a intentar el mismo turno.

**Verificación:** hilo de prueba de 4 mensajes; editar el segundo; comparar con `~/.pi/agent/sessions/.../*.jsonl` (entradas nuevas con `parentId` correcto y la rama vieja presente); reabrir la sesión; `cargo check` si se toca Rust (no debería).

**Riesgos**

- **Desincronización** entre `state.messages` y la rama: mitigado con `branch()` + `refreshContext()` + reemisión del transcript; verificar con un test manual tras cada operación.
- **Compaction**: si la sesión tiene entradas `compaction`/`branch_summary`, cortar por un `entryId` anterior a ellas puede invalidar el resumen → deshabilitar la edición cuando la rama tenga compactions previas al punto elegido (o avisar).
- **Coste**: reenviar significa otra llamada al modelo; el aviso debe dejarlo claro.
- **UI optimista**: no adelantar el cambio visual antes de la confirmación del sidecar.

---

### Fase N4 — Tema claro (M–L, mecánica pero transversal)

**Objetivo:** poder alternar entre el tema oscuro actual y uno claro, sin tocar la lógica.

**UX propuesta**

- Interruptor en el pie del sidebar: `◐ TEMA: OSCURO / CLARO`, persistido en `localStorage` (`pi.theme`), con `prefers-color-scheme` como valor inicial.
- `data-theme="light|dark"` en `<html>`; el cambio es instantáneo (variables CSS).

**Cambios**

- `src/index.css`: paleta en **variables CSS** (`--bg`, `--panel`, `--panel-2`, `--border`, `--fg`, `--fg-muted`, `--fg-dim`, `--accent`, `--accent-dim`, `--danger`, `--ok`) definidas en `:root[data-theme="light"]` y `:root[data-theme="dark"]`; `color-scheme` por tema; tokens de hljs (`.hljs-*`) también por variable.
- `tailwind.config.js`: colores semánticos (`bg`, `panel`, `border`, `fg`, `fgMuted`, `accent`, `danger`, `ok`) apuntando a `var(--…)`; se mantienen las escalas `zinc`/`amber` solo para casos puntuales.
- Sustitución mecánica por componente, en este orden (de más a menos superficie): `Sidebar` (31), `Markdown` (19), `ToolCard` (16), `Chat` (10), `Thinking` (8), `ToolStatus` (7), `Dropdown` (6), `CodeBlock` (5), `App` (5), `index.css` (6).
- `src/lib/theme.ts` (nuevo): `getTheme()`, `setTheme()`, `applyTheme()` (escribe el atributo en `document.documentElement` antes del primer render para evitar flash).
- Sidebar: switch; `App` lo monta.
- `src-tauri/tauri.conf.json`: `"theme": "Dark"` hoy fija la decoración de la ventana; valorar quitarlo o `Light`/`Dark` dinámico (Tauri permite `window.setTheme()`), a decidir en D-11.

**Criterios de aceptación**

- No queda ninguna clase `zinc-*`/`amber-*` fuera de `tailwind.config.js` (verificable con `grep`).
- Ambos temas: contraste AA en texto normal, tablas, chips de código, resaltado de sintaxis, tarjetas de herramientas, bloque de razonamiento y estados (`running`/error).
- El tema elegido persiste tras reiniciar la app y no hay flash del tema contrario al arrancar.
- Las capturas de verificación se hacen de la ventana en ambos temas.

**Verificación:** captura del hilo con código, tabla, razonamiento y herramientas en claro y en oscuro; `grep` de colores crudos; `npm run build`.

**Riesgos:** es mecánico pero amplio (≈180 puntos) y fácil de dejar a medias; el resaltado de hljs y el `ring`/`hover` son los que más se olvidan. Mitigación: hacerlo por componente y comprobar con captura al terminar cada uno.

---

## 4. Decisiones pendientes

| ID | Decisión | Opciones | Recomendación |
|----|----------|----------|---------------|
| D-6 | Transporte del export al escribir fichero | (a) mandar la cadena por `invoke` a `pi_save_text`; (b) pasar sólo la ruta y escribir en Rust desde un temporal | (a) es simple y suficiente hasta ~10 MB; (b) si el hilo crece mucho |
| D-7 | Qué incluye el export | (a) sólo conversación; (b) + razonamiento; (c) + herramientas | (c) por defecto con el razonamiento plegado en `<details>`; JSON siempre completo |
| D-8 | Resaltado de coincidencias | (a) plugin rehype propio con `mark`; (b) sólo salto + flash del mensaje | (a) si no rompe `code`/`pre`; si sí, (b) primero y (a) después |
| D-9 | Virtualización del chat | (a) nada; (b) windowing propio; (c) `@tanstack/react-virtual` | (a) hasta medir; (c) si hay que hacerlo en serio |
| D-10 | Alcance de la edición | (a) editar + reenviar; (b) + solo reenviar; (c) + rebobinar sin enviar | (a) y (b) en la misma fase; (c) si se pide |
| D-11 | Implementación del tema | (a) variables CSS + colores semánticos en Tailwind; (b) estrategia `class` de Tailwind con `dark:` | (a): menos repetición y una sola fuente de color |
| D-12 | Persistencia de preferencias | `localStorage` (como `pi.workspace`) / settings de Tauri / ambas | `localStorage` por simplicidad y coherencia |

---

## 5. Orden recomendado y esfuerzo

| Orden | Fase | Esfuerzo | Dependencias | Por qué en este orden |
|---|---|---|---|---|
| 1 | **N1 Exportar** | S–M | ninguna (usa `copyToClipboard` y el patrón de diálogo GTK) | Añade valor inmediato y no toca estado ni protocolo |
| 2 | **N2 Búsqueda** | M | ninguna; D-9 decide si hace falta virtualizar | Con hilos de 656 mensajes es la que más se nota; añade UI que el tema tendrá que contemplar |
| 3 | **N4 Tema claro** | M–L | después de N2 (toca los componentes que N2 añade) | Trabajo mecánico pero transversal: mejor con la UI estable |
| 4 | **N3 Editar/reenviar** | L | refactor de `transcriptOf` + protocolo | Es el único que cambia el modelo de sesión y el único con riesgo de desincronizar; al final |

Si se quiere subir valor rápido sin tocar el core: **N1 primero**. Si lo urgente es navegar hilos largos: **N2**. N3 no debería empezarse sin tiempo para verificar a mano el árbol de sesión.

---

## 6. Verificación transversal

Para cada fase:

- `npx tsc --noEmit` y `npm run build`.
- `cargo check` si toca Rust; `npm run build-sidecar` y reiniciar la app si toca el sidecar (el proceso en marcha no recarga).
- Capturas **de ventana** por portal (ver `AGENTS.md`), borrando las de prueba al terminar.
- Casos manuales fijos, reutilizables como guion de prueba:
  1. Hilo largo (656 mensajes) para exportar y buscar.
  2. Hilo corto (4 mensajes) para editar y reenviar.
  3. Respuesta con tabla, bloque de código, razonamiento y varias herramientas (para el tema claro).
- Comparar con el JSONL de `~/.pi/agent/sessions/…` cuando la fase toque la sesión (N3).

---

## 7. Fuera de alcance (incluso después de estas cuatro)

- Reordenar o fusionar ramas, interfaz de árbol de sesión (el core ya guarda el árbol, pero la UI sigue mostrando una línea).
- Exportar a PDF, DOCX o HTML con estilos.
- Búsqueda global en todas las sesiones (solo el hilo abierto).
- Temas de terceros, tipografías configurables, tamaño de fuente ajustable.
- Sincronización, telemetría, multi-ventana.

---

## 8. Estado de implementación (2026-11-05)

### N1 — Exportar: hecha

- `src/lib/export.ts` (`exportMarkdown`, `exportJson`, `suggestedFileName`).
- Rust: comando `pi_save_text(suggested, contents)` con el diálogo `save_file` del plugin y escritura en Rust (D-6 = opción a); nombre saneado a `[A-Za-z0-9-_.]`.
- `src/lib/pi.ts`: `saveText()`.
- Menú de opciones (`components/OptionsMenu.tsx`, montado desde `App.tsx` y pasado a `Sidebar` por `headerAction`): `Copiar como Markdown`, `Guardar Markdown…`, `Guardar JSON…`, deshabilitados sin mensajes. Aviso de 2,5 s en la barra del compositor.
- Se exporta todo el hilo en memoria (incluye herramientas y razonamiento plegado en `<details>`); no toca la sesión.

### N2 — Búsqueda: hecha (D-8 = opción a, acotada)

- `src/lib/search.ts`: normalización sin diacríticos, `haystackOf`, `findMatches`, `countOccurrences`.
- `components/SearchBar.tsx`: barra flotante con contador `n/m`, `↑`/`↓`, `Esc`; `Enter` = siguiente, `Shift+Enter` = anterior.
- `Chat.tsx`: estado de búsqueda local (teclear no re-renderiza `App`), atajo global `Ctrl+F`/`⌘F`, `data-msg-id` por mensaje, salto centrado + destello `ring-amber-500/60`.
- Resaltado: `src/lib/highlight.ts` (`findRanges`/`splitParts`) normaliza sin diacríticos **con mapa de índices al original**, así `nino` marca `niño` sin deformar el texto. Dos consumidores: `components/Highlighted.tsx` (razonamiento y tarjetas de herramienta, que además se despliegan solos al llevar coincidencia) y el plugin rehype de `Markdown.tsx` (que no entra en `code`/`pre`). Color y anillo del `<mark>` en `MARK_CLASS`, compartido.
- El salto centra el primer `<mark>` del mensaje; si no hay marca visible (coincidencia dentro de un bloque de código) centra el mensaje.

### N4 — Tema claro: hecha (D-13 = remapear la paleta, no renombrar clases)

- `src/index.css`: variables `--zinc-*`, `--amber-*`, `--red-*`, `--emerald-*`, `--violet/sky/blue-300` en tripetas `r g b`, con dos juegos: `:root`/`[data-theme="dark"]` y `[data-theme="light"]` (la escala `zinc` se **invierte**: `950` = fondo, `100` = texto; los acentos bajan de luminosidad). `color-scheme` por tema y scrollbars con las variables.
- `tailwind.config.js`: la paleta apunta a `rgb(var(--x) / <alpha-value>)`, así siguen funcionando los modificadores de opacidad (`bg-zinc-900/40`, `border-amber-500/40`). **No se renombró ninguna clase**: los ~180 usos de `zinc-*`/`amber-*` cambian de color solos. Se añaden al config los tonos `red`, `emerald`, `violet-300`, `sky-300` y `blue-300` que usa el resaltado de código.
- `src/lib/theme.ts`: `getStoredTheme`/`resolveTheme`/`applyTheme`/`setTheme`/`onSystemThemeChange`; clave `pi-harness:theme` (por defecto `system`). `applyTheme` escribe `data-theme` y sincroniza la decoración de la ventana (`getCurrentWindow().setTheme()`).
- `src/main.tsx`: aplica el tema **antes** del primer render (sin destello).
- Capacidades: `core:window:allow-set-theme`; `tauri.conf.json`: `"theme": null` (lo manda la app, no el config).
- Desviación consciente: no se cumple el criterio «ninguna clase `zinc-*` fuera de `tailwind.config.js`»; a cambio el cambio es de un solo punto y reversible.

### Pendiente

- **N3 editar/reenviar**: sin empezar.
- ~~«Ajustes» como marcador `PRONTO`~~ — **corregido 2026-11-22**: Ajustes **está implementado** (`components/SettingsDialog.tsx` con pestañas General/Proveedores/Recursos, abre desde el menú `⋮`). El marcador `PRONTO` es solo el estilo de las entradas sin `onSelect`, y el menú de Pi **no** tiene ninguna hoy (`onSearch`, `onCopyMarkdown`, `onSettings`, `onSaveMarkdown`, `onSaveJson`).
