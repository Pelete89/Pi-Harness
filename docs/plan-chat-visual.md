# Plan: rediseño visual del chat (turnos, herramientas, razonamiento, shell)

**Estado:** **IMPLEMENTADA** (B, A, C y D) el 2026-11-22. `npx tsc --noEmit` y `npm run build` limpios; las funciones puras del diff se comprueban sin app (11 casos). **Pendiente la verificación visual por captura** (ambos temas y dos anchos), y con ella dos decisiones abiertas: el ancho de la burbuja en `2xl` y la fuente del razonamiento (§C1).
**Fecha:** 2026-11-22
**Ámbito:** solo frontend (`src/components/*`, `src/lib/*`, `src/App.tsx`, `src/index.css`). **Cero cambios en Rust y cero cambios en el sidecar**: todo lo que hace falta ya llega por el protocolo existente.
**Motores afectados:** los cuatro (Pi, opencode, llama.cpp, MLX), porque `components/Chat.tsx`, `ToolCard.tsx`, `Thinking.tsx` y `CommandBlock.tsx` son compartidos.

> Continuación del trabajo de `docs/plan-chat-render.md` (fases 0–7, cerradas). Ese plan resolvió
> *qué* se muestra; este resuelve *cómo se ve*. No repite nada de lo allí hecho.

---

## 1. Diagnóstico (por qué «no se ve»)

| # | Síntoma | Causa en el código |
|---|---------|--------------------|
| V1 | Con cientos de herramientas el hilo es una **pared de tarjetas grises idénticas**: no se distingue un `read` de un `write` de un `bash` de un error sin leer el texto. | `ToolCard.tsx`: icono genérico (✓/✗/spinner), mismo `bg-zinc-900/30 border-zinc-800` para todo. |
| V2 | Las 294 herramientas de una sesión real se pintan **todas colapsadas una a una**; el usuario hace scroll kilométrico entre dos respuestas. | `Chat.tsx` pinta un `ToolCard` por mensaje sin agrupar rachas. |
| V3 | Los cambios de código (`edit`/`write`) se ven como JSON/plano: no se percibe **qué cambió** de un vistazo. | `ToolCard` pinta `args` y `result` en `<pre>` sin parsear. |
| V4 | Las cabeceras `OPERADOR`/`PI` + hora se **repiten en cada mensaje** de la misma racha: ruido constante. | `Chat.tsx` pinta cabecera por mensaje, no por turno. |
| V5 | Los dos roles se distinguen solo por un `border-l-2` de 2 px; el usuario no tiene «burbuja». | `Chat.tsx` línea 308-310: `border-l-2 … bg-zinc-800/40` (usuario) vs `border-amber-500/70` (asistente). |
| V6 | El **razonamiento** y una **caja de herramientas** tienen el mismo estilo (`rounded border border-zinc-800 bg-zinc-900/40`): no se distinguen sin leer la etiqueta. | `Thinking.tsx` y `ToolCard.tsx` usan contenedores idénticos. |
| V7 | Plegado, el razonamiento no muestra **nada** de su contenido: solo «RAZONAMIENTO · 7.807 car.». | `Thinking.tsx`: no hay preview de la primera línea. |
| V8 | Mientras el modelo espera el primer token (`busy` sin streaming) **no hay indicador alguno** en el hilo: parece que la app no hiciera nada. | `Chat.tsx` solo pinta `streaming…` si ya hay mensaje con texto. |
| V9 | Un error del runtime/bridge (429, bridge caído…) aparece solo como `ERR: …` **miniaturizado en el footer**, junto al modelo. | `App.tsx` línea 1030: `<span className="truncate text-red-500">ERR: …</span>`. |
| V10 | `CommandBlock` no se lee como una terminal: mismo estilo neutro que una herramienta; el chip `exit` solo se pinta con `exitCode === 0` (un `exit 1` no muestra código, solo «cancelado»/rojo). | `CommandBlock.tsx` líneas 69-78. |

---

## 2. Principios y trampas (no romper)

1. **Solo frontend.** Ni `src-tauri/` ni `src/backend/piBridge.ts`. Si una fase «necesita» protocolo, está mal planteada.
2. **Componentes compartidos por 4 motores.** Todo cambio en `Chat`/`ToolCard`/`Thinking`/`CommandBlock` se ve en Pi, opencode, llama y MLX. No referenciar nada de Pi (`src/lib/pi.ts`, `src/types/pi.ts`) ni de ningún shell: lo común solo puede usar `src/lib/platform.ts`, `src/utils.ts`, `src/types/ui.ts`.
3. **Temas claro/oscuro.** Los colores son clases `zinc`/`amber`/`red`/`emerald`/`violet`/`sky`/`blue` mapeadas a variables de `src/index.css` (ambos bloques `:root` y `[data-theme="light"]`). **Prohibido** colores hardcoded (`text-[#…]`, `rgb()` inline). Si se necesita un tinte nuevo, se añade a **los dos** bloques de variables.
4. **Micro-textos en `rem`** (`text-[0.6875rem]`, `text-[0.75rem]`), nunca `text-[10px]`: la fuente de Ajustes escala el `font-size` de `<html>`.
5. **`data-msg-id` es intocable.** La búsqueda (N2) y el salto usan `[data-msg-id="…"]` sobre el DOM. Cada mensaje — incluidos los de dentro de un grupo colapsado — debe conservar su nodo con ese atributo. Ver §6.3.
6. **Streaming cada 100 ms** (`pushDelta`/`flushStream` de `App.tsx`): no introducir trabajo por token. Los cálculos derivados (agrupación de turnos, agrupación de tools, diff) van en `useMemo` con dependencias estables.
7. **`Markdown` memorizado** y solo re-parsea el mensaje activo con la búsqueda. El diff NO pasa por Markdown (es React puro), así que no hay coste de parseo doble.
8. **Sin `rehype-raw` ni HTML del modelo.** El diff se pinta con nodos React; el resaltado de código sigue siendo HTML de highlight.js sobre texto escapado.
9. **Sin dependencias nuevas.** El diff de líneas se implementa a mano (~60 líneas, LCS por DP con tope de tamaño); `lucide-react`, `react-markdown` y `highlight.js` ya están.
10. **`ToolStatus` (footer) no se toca**: sigue siendo solo indicador de ejecución en curso (D-4 del plan anterior).

---

## 3. Decisiones

| ID | Decisión | Elección | Motivo |
|----|----------|----------|--------|
| D-V1 | Forma del mensaje de usuario | Burbuja `rounded-2xl` con fondo propio, esquina inferior derecha «apuntada» | Estilo Claude/opencode elegido; separa los roles sin depender de un borde de 2 px. |
| D-V2 | Cabeceras por turno | Una cabecera en el **primer** mensaje de cada racha de rol; el resto, sin cabecera | Elimina V4 sin tocar `UiMessage`: la agrupación se deriva del array en render. |
| D-V3 | Agrupación de herramientas | Rachas de **≥3** herramientas consecutivas (con `command` incluido) → bloque colapsable; con `running`/`streaming` dentro se expande solo | Resuelve V2; con 1-2 sueltas se pintan individuales para no over-eager. |
| D-V4 | Diff de edición | Parser propio en `src/lib/editDiff.ts` con LCS acotado; **degrada al `pre` actual** si los args no casan o el texto es enorme | Resuelve V3 sin dependencias ni tocar Rust. |
| D-V5 | Tamaño máximo del diff | **20 KB** por lado (old/new) → si se supera, `pre` plano con aviso | Evita congelar el render con ediciones gigantes (LCS es O(n·m)). |
| D-V6 | Estilo del razonamiento | Borde **punteado** + tinte `violet` + icono `Brain` + preview de 1ª línea + cronómetro mientras `active` | Diferencia inequívoca de las cajas de herramienta (V6, V7). |
| D-V7 | Banner de error en el hilo | Nueva prop opcional `error?: string \| null` a `Chat`; tarjeta roja al final del hilo | Resuelve V9 sin cambiar el modelo de datos ni el protocolo. |
| D-V8 | Iconos por herramienta | Mapa nombre→icono+lucide+categoría en `src/lib/toolMeta.ts` (nuevo) | Un único sitio de verdad; `ToolCard` y `ToolStatus` pueden consumirlo (este último solo si queda natural, opcional). |
| D-V9 | Terminal `shell` | Fondo `zinc-950`, prompt `$` ámbar, chip `exit` con **código siempre visible** (verde rojo según valor) | Resuelve V10. |
| D-V10 | Preview colapsado de tool | Primera línea de `result ?? summary` en la cabecera, `truncate` | Contexto sin abrir; sin coste (ya está el string). |

---

## 4. Fase B — Herramientas (L) — **primero**

Es la de mayor impacto (V1, V2, V3).

### B1. `src/lib/toolMeta.ts` (nuevo)

```ts
import { FileText, PenLine, Terminal, Search, Wrench, ... } from "lucide-react";

export type ToolCategory = "read" | "write" | "shell" | "search" | "net" | "other";

export interface ToolMeta {
  icon: LucideIcon;
  category: ToolCategory;
}
export function toolMeta(name: string): ToolMeta;
```

Mapa inicial (cubrir los nombres reales de Pi y opencode; el resto → `other`/`Wrench`):

| Herramientas | Icono | Categoría | Color (nombre de clase) |
|---|---|---|---|
| `read`, `ls`, `list` | `FileText` | read | `text-sky-400` |
| `write`, `edit`, `multiedit`, `patch` | `PenLine` | write | `text-emerald-400` |
| `bash`, `shell`, `run`, `exec`, `process`, `task`, `todowrite`, `todoread` | `Terminal` | shell | `text-amber-400` |
| `grep`, `find`, `glob`, `search`, `websearch`, `codebase_search`, `list_dir` | `Search` | search | `text-violet-300` |
| `webfetch`, `fetch`, `browser`, `open`, `killshell` | `Globe`/`Radio` | net | `text-blue-300` |
| resto | `Wrench` | other | `text-zinc-400` |

- Colores de **categoría**, no de estado: el estado lo dan ya icono (spinner/✓/✗) y clases `text-red-400`/`text-amber-400` actuales.
- Los colores usados (`sky-400`… ) **deben existir en ambos bloques de variables** de `index.css`; si `sky-400` no está definido, se usa `sky-300` (que sí) o se añade la tripeta a los dos temas. Misma regla para todos los tonos nuevos de este plan.

### B2. Agrupación de rachas — `Chat.tsx`

- Nuevo `useMemo` `groupRuns(messages)` → devuelve, por índice, el «grupo» al que pertenece:
  - una racha = mensajes consecutivos con `kind === "tool"` o `kind === "command"` (mezclables);
  - rachas de **≥3** → bloque colapsable; menores → sueltas (sin cambio visual respecto a hoy).
- El bloque del grupo:
  - Cabecera propia: icono `Layers`/`Boxes`, «**N herramientas** · X ok · Y fallos» (recuento en vivo), chevron. Si alguna está `running`/`streaming`, **expandido por defecto** (estado derivado, no persistido).
  - **Rail vertical**: `border-l border-zinc-800 pl-3 ml-1` sobre las tarjetas interiores, para que se lea como «secuencia» y no como lista suelta.
  - Cada tarjeta interior mantiene su `data-msg-id` y su `ToolCard` tal cual (sin duplicar lógica).
- **Búsqueda (N2)**: si `focusId` cae dentro de un grupo, el grupo se fuerza a expandido (mismo patrón que `Thinking`/`ToolCard` con `highlight`). Las tarjetas siguen recibiendo su `highlight` individual.
- **Cómo se ha implementado**: el bloque plegado pinta **una fila resumen por herramienta** (icono de categoría, nombre, preview) **con su `data-msg-id`**, así la regla 5 se cumple sin recortar filas; al expandir, cada miembro es la `ToolCard` de siempre. Un clic en una fila resumen abre el grupo y el cuerpo de esa tarjeta (`bodyOpen`). El recuento de la cabecera es `N · X ok · Y fallos` en vivo.

### B3. `ToolCard.tsx` — cabecera enriquecida

- Icono de `toolMeta(name)` a la izquierda, con el color de categoría.
- Tras el nombre, **preview** (D-V10): `result?.split("\n")[0]` truncado o, si no hay resultado, `toolSummary(...)` como hoy.
- Duración, hora y chevron como ahora. `streaming` (opencode, args escribiéndose) mantiene el spinner tenue actual.
- El cuerpo desplegable no cambia de estructura; solo cambia de contenido cuando hay diff (B4). Con diff, el bloque de **argumentos se omite** (el diff ya es su representación); el resultado se pinta debajo solo si aporta.

### B4. Diff coloreado — `src/lib/editDiff.ts` (nuevo) + render en `ToolCard`

**Detección de args** (tolerante a las formas reales verificadas):

```ts
type EditArgs =
  | { path: string; oldText: string; newText: string }            // Pi (simple)
  | { path: string; edits: { oldText: string; newText: string }[] } // Pi (array)
  | { filePath?: string; path?: string; oldString?: string; newString?: string }; // opencode-ish
```

- `parseEditArgs(args): { path, segments: {oldText,newText}[] } | null` — si `null` → **fallback al `pre` actual** (sin aviso, sin romper).
- **Difusiones no soportadas** (documentado): si trae solo `newText` sin `oldText` (`write`), se pinta el contenido nuevo con gutter verde entero («archivo nuevo o reescritura»); si hay `edits[]`, se pinta un segmento por edit con su cabecera `— edit N/M`.
- `diffLines(oldText, newText): DiffLine[]`:
  - LCS por programación dinámica **solo si `old·new ≤ 400.000` celdas** (p. ej. 600×600 líneas); si no, **histograma/línea a línea simple** (recorrido directo con emparejamiento por igualdad) → sigue dando un diff usable sin congelar.
  - Umbral D-V5: >20 KB por lado → `null` → fallback a `pre` + aviso «diff omitido (fichero grande)».
  - Salida: `{ type: "add"|"del"|"ctx", text: string, oldNo?: number, newNo?: number }[]`, con **contexto 3 líneas** y marcador `… N líneas omitidas` entre bloques (como el diff de Pi).
- **Render**: filas `<div>` con:
  - `add`: `bg-emerald-500/10 text-emerald-200` (o `-50/…` según tema; probar en claro) + prefijo `+`;
  - `del`: `bg-red-500/10 text-red-200` + prefijo `−`;
  - contexto: `text-zinc-500`, sin fondo;
  - `font-mono text-[0.75rem] leading-[1.4] whitespace-pre-wrap break-all`, en contenedor `max-h-72 overflow-auto` como el `pre` actual.
  - Numeros de línea opcionales en una columna `text-zinc-600` `select-none` (decisión menor: incluirlos, ayudan a ubicar).
- **Caché**: el diff se calcula en `useMemo` solo cuando la tarjeta está `expanded` (no en cada render del hilo).
- **Resultado de `edit`**: el `result` del core ya trae a veces un `details.diff` serializado; NO se parsea (no está garantizado). Se pinta el resultado como hoy, debajo del diff, solo si aporta (mensaje de error de edición → en rojo ya está).

### Criterios de aceptación de B

- [ ] En una sesión real con muchas tools, la racha aparece como un bloque con recuento correcto (X ok + Y fallos = N).
- [ ] `edit` con `oldText/newText` muestra diff `+`/`−` con fondo; `write` muestra contenido con gutter verde; args desconocidos → `pre` actual sin error en consola.
- [ ] El salto de búsqueda a un mensaje dentro de un grupo colapsado expande el grupo y centra la marca.
- [ ] Tema claro: los fondos del diff siguen legibles (probar con `data-theme="light"`).
- [ ] Edición de 500 líneas × 500 líneas: render sin jank visible (<50 ms de memo).

---

## 5. Fase A — Mensajes y turnos (M)

### A1. Burbuja de usuario (D-V1)

- Contenedor del usuario pasa de `border-l-2 … bg-zinc-800/40` a:
  `rounded-2xl rounded-br-md border border-zinc-700/50 bg-zinc-800/60 px-4 py-2.5` (+ `max-w-[92%]` opcional para que la burbuja no ocupe todo el ancho en 2xl; decidir en captura).
- Dentro de la burbuja: adjuntos (`AttachmentChips`), thinking y texto, en ese orden (hoy igual). La cabecera de rol **no** va dentro de la burbuja si se decide cabecera externa; ver A2.
- El usuario no lleva `border-l`: el rol ya se lee por la forma.
- **Búsqueda**: el `flashId` del anillo pasa de `ring-amber-500/60` sobre `border-l` a `ring-1 ring-amber-500/60` sobre la burbuja (mismo comportamiento, adaptado).

### A2. Cabecera única por turno (D-V2)

- `useMemo` que calcula `isTurnStart[i]`: `true` si es el primer mensaje, o si el mensaje anterior no es del mismo rol y tipo (para `tool`/`command` no se pinta cabecera de rol: ya tienen la suya).
- El **primer mensaje de turno** pinta: icono (`User` para operador / `Sparkles` o el `π` para asistente) + `OPERADOR`/`assistantLabel` + `hhmm` (con `title=fullDate`). Los siguientes de la misma racha: sin cabecera, solo contenido.
- `streaming…` solo en el mensaje streaming actual (como hoy), sin cabecera duplicada.
- **Ojo**: con agrupación de turnos, dos usuarios seguidos (raro) quedan en dos turnos distintos salvo que se agrupen también; aceptación: agrupar consecutivos del mismo rol en un solo turno.

### A3. Asistente sin caja (D-V1)

- El mensaje de asistente pierde `border-amber-500/70` y el fondo: queda texto plano sobre `zinc-950` con la columna `READ_COLUMN`. El ámbar vive solo en la cabecera y el cursor de streaming.
- **Riesgo**: sin borde, la separación turno usuario/asistente depende del `gap-6` y la burbuja. Aceptación por captura: se distingue al instante qué es qué.

### A4. Banner de error en el hilo (D-V7, V9)

- `Chat` acepta `error?: string | null` (opcional: los shells que no lo pasen no lo ven).
- Si `error` está presente: tarjeta al final del hilo:
  `border border-red-500/40 bg-red-500/10 rounded-lg` con icono `AlertTriangle`, texto `text-red-300` (existe en ambos temas) y el mensaje completo (sin `truncate` como hoy).
- `App.tsx` pasa `error={error}` junto a `status`. La banda del footer **se mantiene** (es compacta y ya existe): decisión — mantener las dos vías; si en captura parece duplicado, se quita el `ERR:` del footer en iteración.
- Los errores de herramienta/comando ya están resueltos por sus propias tarjetas: este banner es solo para `error` de runtime/bridge.

### Criterios de aceptación de A

- [ ] Racha asistente → 1 cabecera, N bloques de contenido, sin repeticiones.
- [ ] Usuario en burbuja distinguible sin mirar colores de borde.
- [ ] `data-msg-id` presente en cada nodo mensaje (comprobar con la búsqueda: salto y destello siguen funcionando).
- [ ] Auto-scroll anclado y botón «NUEVOS MENSAJES» intactos (no tocar la lógica de `pinnedRef`).
- [ ] Banner de error visible con un error provocado (p. ej. apagar el sidecar), y desaparece al reconectar.

---

## 6. Fase C — Razonamiento (M)

### C1. Identidad visual (D-V6)

- Contenedor: `border border-dashed border-violet-500/40 bg-violet-500/5 rounded-lg` (tonos `violet` ya definidos en ambos temas; si se necesita `violet-500`, añadir tripetas a los dos bloques).
- Cabecera: icono `Brain` (`text-violet-300`), «RAZONAMIENTO», `N car.` y, si `active`, **punto pulsante** (`animate-pulse` de Tailwind, `bg-violet-400 rounded-full h-1.5 w-1.5`) + «pensando…» + **cronómetro en vivo** (`mm:ss`, `setInterval` 1 s mientras `active`; se limpia en `useEffect` unmount).
- **Preview plegado** (V7): primera línea de `text` (`split("\n")[0].slice(0, 120)`) en `text-zinc-500 italic truncate` dentro de la cabecera, tras la etiqueta; visible solo si `!shown && preview`.
- **Tonos**: se usan solo los ya definidos en los dos bloques de variables (`violet-300`, `emerald-300`, `red-400`, `sky-300`, `blue-300`, `amber-400`, `zinc-400`) y los fondos `emerald-500/10` / `red-500/10`; no se ha añadido ninguna tripeta nueva. El punto pulsante usa `animate-pulse` de Tailwind.
- Cuerpo abierto: `italic text-zinc-400` (hoy `font-mono text-[0.75rem]` — **cambiar a no-mono**? Decisión: mantener mono **solo** si en captura se ve mejor; el razonamiento suele ser prosa → probar `font-sans italic`. Se fija en la primera captura).
  - Implementado con `font-sans italic` (`text-sm leading-relaxed italic`); pendiente de confirmar en la primera captura.
- El cursor `cursor-blink` mientras `active` se mantiene.

### C2. Interacción

- Sin cambios: auto-open mientras `active && !text`, respeta `touched`, se fuerza abierto con `highlight` de la búsqueda.
- La cronómetro solo existe con `active`: **no se inventa duración final** (no hay dato en el protocolo).

### Criterios de aceptación de C

- [ ] Razonamiento y tarjeta de herramienta **no se confunden** a distancia (borde punteado violeta vs sólido zinc con rail).
- [ ] Plegado se ve la primera línea; con «pensando…» el cronómetro avanza y al terminar desaparece.
- [ ] Búsqueda dentro del thinking: se abre y marca (como hoy).

---

## 7. Fase D — Shell y streaming (S)

### D1. `CommandBlock` tipo terminal (V10)

- Contenedor: `bg-zinc-950 border-zinc-800` (más oscuro que las tools), cabecera con:
  - icono `Terminal` ámbar + etiqueta `shell` + **prompt `$` ámbar** antes del comando (`$ ls -la` en mono);
  - chip de exit **siempre con código**: `exit 0` emerald, `exit N` (N≠0) red, `cancelado` zinc, `ejecutando…` con spinner (ya está).
- Salida desplegable: `pre` actual; si `error` → tinte `text-red-300` (ya) + fondo de fila rojo suave opcional.
- Arreglo puntual: hoy `done && exitCode === 0` no pinta nada si `exitCode` es distinto → **pintar el código siempre** que `status === "done"` y `exitCode != null`.

### D2. Indicador «pensando…» previo (V8)

- En `Chat`, tras la lista de mensajes: si `busy && !messages.some(m => m.kind === "text" && m.streaming)` → fila:
  icono `Sparkles`/`Brain` ámbar + «**pensando…**» con animación de tres puntos (`animate-pulse` secuencial o CSS keyframes propio en `index.css`, estilo ya usado por `pi-blink`).
- Se oculta en cuanto hay mensaje streaming con contenido (pasa a pintarse su propio `streaming…`/cursor).
- No toca `messages` ni `pushDelta`: es puro render de `busy`.

### Criterios de aceptación de D

- [ ] Un comando `exit 1` muestra el chip rojo con el código; `exit 0` verde.
- [ ] Tras enviar un prompt, antes del primer token, se ve «pensando…» animado; al llegar texto, desaparece.
- [ ] Sin regresiones en `CommandBlock` con resultados grandes (recortes actuales intactos).

---

## 8. Orden de implementación y verificación

**Orden: B → A → C → D** (B es el cambio más grande y A redefine el contenedor donde se insertan C y D; hacerlo al revés obligaría a rehacer ajustes de A dos veces).

Por fase:

1. `npx tsc --noEmit` y `npm run build` limpios. **No hace falta `cargo check`** (no se toca Rust) ni `npm run build-sidecar` (no se toca el sidecar).
2. Banco temporal `src/Dev*.tsx` + `main.tsx` temporal que renderiza `Chat` con datos falsos (mensajes, rachas de tools, thinking activo, comando con exit 1, error de runtime) — patrón ya usado en fases anteriores. **Revertir `main.tsx` y borrar `Dev*.tsx` al terminar.**
3. Fixture `docs/fixtures/chat-casos.md` para el render Markdown (no cambia, pero se pasa por alto en cada captura).
4. Captura de ventana y revisión **en ambos temas** (oscuro y claro) y a dos anchos (1280 px y pantalla completa).
5. Prueba real: sesión con herramientas de verdad (`read`/`edit`/`bash`), búsqueda `Ctrl+F` sobre un mensaje dentro de un grupo, y un error provocado.
6. Borrar capturas de prueba al terminar.

**Fuera de alcance** (explícito):

- Cambios de protocolo/sidecar/Rust.
- Reordenar, virtualizar o paginar el hilo (rendimiento de listas largas: solo se mitiga con los `useMemo`; si algún día falla, sería plan aparte).
- ~~Persistir el estado plegado de grupos entre sesiones~~ — **hecho después (F13, 2026-12-11)**: `openRuns` de `Chat.tsx` se persiste en localStorage (`pi-harness:openRuns`, tope 2000). Sigue fuera persistir el `open` individual de cada `ToolCard`.
- Iconos en `ToolStatus` del footer (opcional, solo si sobra tiempo y queda coherente).
- Cambiar el volcado de streaming de 100 ms o la lógica de auto-scroll.

---

## 9. Estados de entrega

| Fase | Archivos | Estado |
|---|---|---|
| B — Herramientas | `src/lib/toolMeta.ts` (nuevo), `src/lib/editDiff.ts` (nuevo), `src/components/ToolCard.tsx`, `src/components/Chat.tsx`, `src/index.css` (no hacen falta tonos nuevos) | **Implementada** |
| A — Turnos | `src/components/Chat.tsx`, `src/App.tsx` + los cuatro shells (prop `error`) | **Implementada** |
| C — Razonamiento | `src/components/Thinking.tsx` | **Implementada** (falta confirmar la fuente en captura) |
| D — Shell/streaming | `src/components/CommandBlock.tsx`, `src/components/Chat.tsx`, `src/index.css` (`pi-dots`) | **Implementada** |

Al terminar cada fase se actualiza esta tabla y se añade la línea de estado en la cabecera del documento.

### Notas de la implementación

- `firstLine()` se ha añadido a `src/utils.ts` (la comparten `ToolCard` y la fila resumen de `Chat`).
- El diff se calcula en `useMemo` solo con la tarjeta abierta, y el parseo de args también (`parseEditArgs` + `diffLines`/`addedLines`).
- El recuento de la cabecera de la racha distingue lo terminado de lo que aún ejecuta: `N herramientas · X ok · Y fallos · Z en curso` (el `streaming` de opencode cuenta como en curso).
- Verificación de las funciones puras, sin app ni modelo: `node --experimental-strip-types` sobre `parseEditArgs`, `diffLines` y `addedLines` → 11 casos (formas de Pi y opencode, `edits[]`, `write` sin `oldText`, umbral de 20 KB, contexto 3 con huecos marcados, 500×500 en ~5 ms y el fallback línea a línea con 1000×1000).
- Verificación de estructura con un banco temporal (`src/DevChatVisual.tsx`, ya borrado) renderizado con `renderToStaticMarkup` → 12 casos: recuento de la racha, `data-msg-id` en cada fila resumen, grupo que se abre solo con una ejecución dentro, «pensando…» antes del primer token, filas `+`/− del diff, `write` con gutter verde, args desconocidos → `pre` actual, `exit 1` rojo, prompt `$` y `exit 0` verde, preview del razonamiento plegado, cabecera única por turno y banner de error.
- Falta la parte visual: capturas en oscuro y claro, a 1280 px y a pantalla completa, y la prueba real con búsqueda sobre un mensaje dentro de un grupo (el salto dentro de un grupo plegado no se puede comprobar con render estático).
