# Plan: unificar cabecera de sesión entre motores Pi y Opencode

**Fecha:** 2026-11-08
**Estado:** **Implementado** el 2026-11-12 (Opción A), con tres desviaciones respecto al plan (ver §13)
**Tipo:** Opción A — crear `SessionHeader` compartido, mover botones del composer al header en Pi

---

## 1. PROBLEMA

Los dos motores de la app tienen layouts distintos para los controles de sesión:

### Motor Opencode
```
┌── Sidebar ──────────────────────────────────────────────────┐
│  ...                                                        │
├──┬──────────────────────────────────────────────────────────┤
│  │ SessionHeader (barra con borde inferior)                 │
│  │ [nombre sesión] [modelo] [◻ cambios] [▣ terminal] [ruta]│  ← ← ← Aquí
├──┼──────────────────────────────────────────────────────────┤
│  │ Chat                                                    │
│  │                                                         │
│  │                                                         │
│  │                                                         │
│  │                                                         │
│  │ Composer (textarea simple, sin botones extra)           │
│  │                                                         │
└──┴──────────────────────────────────────────────────────────┘
```

### Motor Pi (actual)
```
┌── Sidebar ──────────────────────────────────────────────────┐
│  ...                                                        │
├──┬──────────────────────────────────────────────────────────┤
│  │ Chat                                                    │
│  │                                                         │
│  │                                                         │
│  │                                                         │
│  │                                                         │
│  │ Composer                                                │
│  │ ┌──────────────────────────────────────────────┐        │
│  │ │ textarea                                     │◻│▣│📋│  ← ← ← Aquí
│  │ │                                              │  │  │  │
│  │ └──────────────────────────────────────────────┘  │  │  │
│  │                           ↑ right-14  ↑ right-8   ↑right-2│
│  │                           cambios    terminal    info    │
└──┴──────────────────────────────────────────────────────────┘
```

**Consecuencia:** el usuario ve layouts diferentes al cambiar de motor, lo que genera confusión y dificulta el mantenimiento (dos versiones de los mismos controles).

---

## 2. SOLUCIÓN — OPCIÓN A

Crear un componente `SessionHeader` compartido (o con variación mínima por motor) que contenga:

1. **Nombre de la sesión** (truncate)
2. **Clave del modelo** (`provider/id`)
3. **Botón «cambios»** (FileDiff)
4. **Botón «terminal»** (TerminalSquare)
5. **Ruta del proyecto** (shortPath)

En Pi, los botones se **moverán desde el composer** (donde ahora están con `position: absolute`) al nuevo header. El composer quedará limpio (solo textarea).

Los controles **específicos de Pi** (abortar, error, login en curso) se mantendrán en su posición actual (debajo del textarea), que es funcional para ese motor.

---

## 3. ANÁLISIS DE DATOS DISPONIBLES

### Motor Opencode (ya implementado)
| Campo | Tipo | Fuente |
|-------|------|--------|
| `session` | `OcSession` | Prop del componente |
| `session.title` / `session.slug` | `string` | `sessionLabel()` |
| `session.model.providerID` / `session.model.id` | `string` | `sessionModelKey()` |
| `session.location.directory` | `string` | `shortPath()` |
| `home` | `string \| null` | Prop |
| `onShowDiff` | `() => void` | Prop |
| `terminalOpen` | `boolean` | Prop |
| `onToggleTerminal` | `() => void` | Prop |

### Motor Pi (lo que tenemos en `App.tsx`)
| Campo | Tipo | Fuente |
|-------|------|--------|
| `session` (para header) | `SessionInfo \| null` | `sessions.find(s => s.path === activePath)` |
| `session.name` / `session.firstMessage` | `string` | `SessionInfo` (name es opcional, fallback a firstMessage) |
| `session.cwd` | `string` | `SessionInfo` |
| `model` | `string \| null` | Estado local (`model`) |
| `modelKey` | `string \| null` | Estado local (`modelKey`) — `provider/id` |
| `thinkingLevel` | `string \| null` | Estado local (`thinkingLevel`) |
| `workspace` | `string` | Estado local (`workspace`) |
| `home` | `string \| null` | Estado local (`home`) |
| `diffOpen` | `boolean` | Estado local |
| `setDiffOpen` | `setter` | Estado local |
| `terminalOpen` | `boolean` | Estado local |
| `setTerminalOpen` | `setter` | Estado local |
| `sessionInfoOpen` | `boolean` | Estado local |
| `setSessionInfoOpen` | `setter` | Estado local |
| `busy` | `boolean` | Estado local |
| `status` | `BridgeStatus` | Estado local |
| `sessionId` | `string \| null` | Estado local |

**Conclusión:** Pi tiene **toda la información** necesaria para montar un header equivalente. No se necesita ningún cambio en el sidecar ni en el protocolo.

---

## 4. DISEÑO DEL COMPONENTE `SessionHeader`

### 4.1 Interfaz propuesta (compartida)

```typescript
interface SessionHeaderProps {
  /** Nombre visible de la sesión */
  sessionName: string;
  /** Clave del modelo (`provider/id`) o null */
  modelKey: string | null;
  /** Ruta del proyecto abreviada */
  projectPath: string;
  /** Home del usuario para abreviar rutas */
  home: string | null;
  /** Abrir panel de cambios */
  onShowDiff: () => void;
  /** Estado actual de la terminal */
  terminalOpen: boolean;
  /** Alternar terminal */
  onToggleTerminal: () => void;
  /** Abrir/cerrar ficha de sesión */
  infoOpen?: boolean;
  onToggleInfo?: () => void;
  /** Motor actual (para título opcional) */
  engineLabel?: string;
}
```

### 4.2 Layout del header

```
┌────────────────────────────────────────────────────────────────────┐
│  [nombre sesión truncado]  provider/id  [◻ cambios] [▣ terminal]  │
│                                                [📋 info]  ~/proyecto│
└────────────────────────────────────────────────────────────────────┘
```

- **Nombre de sesión:** `truncate`, `text-sm`, `text-zinc-100` — si no hay sesión activa, se oculta toda la barra (o se muestra un placeholder).
- **Modelo:** `font-mono text-[0.6875rem] text-zinc-600` — `provider/id` o «sin modelo».
- **Botones:** `ml-auto` para empujarlos a la derecha. Icono + texto para cambios/terminal, solo icono para info (como en Pi actual).
- **Ruta:** `shortPath(directory, home)` — `font-mono text-[0.6875rem] text-zinc-600`.

### 4.3 Filosofía de diseño

- **Mínima variación entre motores:** el componente es el mismo, solo cambian los datos que se le pasan.
- **Pi añade `engineLabel`** para mostrar «PI» o «OPENCODE» si se desea (opcional, se puede omitir).
- **Opencode mantiene su `SessionHeader` actual** pero se refactoriza para usar el componente compartido (o se reemplaza directamente).

---

## 5. PLAN DE IMPLEMENTACIÓN (paso a paso)

### PASO 1 — Crear `components/SessionHeader.tsx`

**Archivo nuevo:** `src/components/SessionHeader.tsx`

```tsx
import { FileDiff, PanelRight, TerminalSquare } from "lucide-react";
import { shortPath } from "./lib/format";  // o utils.ts

interface Props {
  sessionName: string;
  modelKey: string | null;
  projectPath: string;
  home: string | null;
  onShowDiff: () => void;
  terminalOpen: boolean;
  onToggleTerminal: () => void;
  infoOpen?: boolean;
  onToggleInfo?: () => void;
}

export default function SessionHeader({
  sessionName,
  modelKey,
  projectPath,
  home,
  onShowDiff,
  terminalOpen,
  onToggleTerminal,
  infoOpen = false,
  onToggleInfo,
}: Props) {
  return (
    <div className="border-b border-zinc-800 px-4 py-2.5">
      <div className="mx-auto flex max-w-[56rem] items-baseline gap-3">
        <h1 className="min-w-0 truncate text-sm text-zinc-100">{sessionName}</h1>
        <span className="shrink-0 font-mono text-[0.6875rem] text-zinc-600">
          {modelKey ?? "sin modelo"}
        </span>
        <button
          type="button"
          onClick={onShowDiff}
          title="Ver los cambios del proyecto (git)"
          className="ml-auto flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[0.6875rem] text-zinc-500 transition hover:bg-zinc-900 hover:text-amber-400"
        >
          <FileDiff size={11} /> cambios
        </button>
        <button
          type="button"
          onClick={onToggleTerminal}
          title={terminalOpen ? "Cerrar la terminal" : "Abrir la terminal del proyecto"}
          className={`flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[0.6875rem] transition hover:bg-zinc-900 ${
            terminalOpen ? "text-amber-400" : "text-zinc-500 hover:text-amber-400"
          }`}
        >
          <TerminalSquare size={11} /> terminal
        </button>
        {onToggleInfo && (
          <button
            type="button"
            onClick={onToggleInfo}
            title={infoOpen ? "Ocultar la información de la sesión" : "Ver la información de la sesión"}
            className={`flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[0.6875rem] transition hover:bg-zinc-900 ${
              infoOpen ? "text-amber-400" : "text-zinc-500 hover:text-amber-400"
            }`}
          >
            <PanelRight size={11} /> info
          </button>
        )}
        <span className="shrink-0 font-mono text-[0.6875rem] text-zinc-600">
          {shortPath(projectPath, home)}
        </span>
      </div>
    </div>
  );
}
```

**Puntos clave:**
- `shortPath` se extrae a `src/utils.ts` (o se reutiliza el de `opencode/lib/format.ts` si se decide compartirlo).
- El botón «info» es opcional (`onToggleInfo` prop). Si no se pasa, no se renderiza.
- Se usa `max-w-[56rem]` para centrar el contenido como en Opencode.

### PASO 2 — Extraer `shortPath` a `src/utils.ts`

**Archivo a modificar:** `src/utils.ts`

Añadir al final del fichero:

```typescript
/** Abrevia el home: `/home/pelete/x` → `~/x`. */
export function shortPath(path: string, home: string | null): string {
  if (!home) return path;
  if (path === home) return "~";
  if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  return path;
}
```

**Motivo:** el de `opencode/lib/format.ts` es idéntico. Tenerlo en `utils.ts` permite que ambos motores lo usen sin importar del subdirectorio opencode.

### PASO 3 — Refactorizar `src/opencode/App.tsx`

**Archivo a modificar:** `src/opencode/App.tsx`

#### 3.1 Eliminar la función `SessionHeader` local

Borrar la función `SessionHeader` que está alrededor de la línea 1627.

#### 3.2 Importar el componente compartido

```typescript
import SessionHeader from "../components/SessionHeader";
```

#### 3.3 Reemplazar el uso en el render

**Antes:**
```tsx
<SessionHeader
  session={session}
  home={home}
  onShowDiff={() => void openDiff()}
  terminalOpen={ptyOpen}
  onToggleTerminal={() => setPtyOpen((value) => !value)}
/>
```

**Después:**
```tsx
<SessionHeader
  sessionName={sessionLabel(session)}
  modelKey={sessionModelKey(session)}
  projectPath={session.location?.directory ?? ""}
  home={home}
  onShowDiff={() => void openDiff()}
  terminalOpen={ptyOpen}
  onToggleTerminal={() => setPtyOpen((value) => !value)}
/>
```

**Nota:** `sessionLabel` y `sessionModelKey` se siguen importando de `./lib/sessions`.

### PASO 4 — Adaptar `src/App.tsx` (motor Pi)

**Archivo a modificar:** `src/App.tsx`

#### 4.1 Importar `SessionHeader`

```typescript
import SessionHeader from "./components/SessionHeader";
```

#### 4.2 Calcular los datos del header

Añadir una variable calculada (o inline en el JSX):

```typescript
const activeSession = sessions.find((s) => s.path === activePath) ?? null;
const headerSessionName = activeSession?.name || activeSession?.firstMessage || "";
const headerProjectPath = activeSession?.cwd || workspace;
```

#### 4.3 Insertar el header en el layout

**Antes (línea ~714):**
```tsx
<div
  className="relative flex min-w-0 flex-1 flex-col"
  style={{ paddingLeft: `min(${sidebarWidth}px, 40vw)` }}
>
  <div className="relative flex min-h-0 flex-1">
    <Chat ... />
    <TerminalPanel ... />
  </div>
  <ToolStatusPanel tools={tools} />
  <div className="bg-zinc-950 px-3 py-3">
    <div className={`mx-auto w-full ${READ_COLUMN}`}>
      <div className="relative">
        <textarea ... />
        <button onClick={() => setDiffOpen(true)} className="absolute right-14 top-2 ...">
          <FileDiff size={13} />
        </button>
        <button onClick={() => setTerminalOpen(v => !v)} className="absolute right-8 top-2 ...">
          <TerminalSquare size={13} />
        </button>
        <button onClick={() => setSessionInfoOpen(v => !v)} className="absolute right-2 top-2 ...">
          <PanelRight size={13} />
        </button>
      </div>
    </div>
    {/* busy/notice/error/auth bar */}
    <SessionStats ... />
  </div>
  ...
</div>
```

**Después:**
```tsx
<div
  className="relative flex min-w-0 flex-1 flex-col"
  style={{ paddingLeft: `min(${sidebarWidth}px, 40vw)` }}
>
  {/* ---- Cabecera de sesión (nueva) ---- */}
  {activePath && (
    <SessionHeader
      sessionName={headerSessionName}
      modelKey={modelKey}
      projectPath={headerProjectPath}
      home={home}
      onShowDiff={() => setDiffOpen(true)}
      terminalOpen={terminalOpen}
      onToggleTerminal={() => setTerminalOpen((v) => !v)}
      infoOpen={sessionInfoOpen}
      onToggleInfo={() => setSessionInfoOpen((v) => !v)}
    />
  )}

  <div className="relative flex min-h-0 flex-1">
    <Chat ... />
    <TerminalPanel ... />
  </div>
  <ToolStatusPanel tools={tools} />
  <div className="bg-zinc-950 px-3 py-3">
    <div className={`mx-auto w-full ${READ_COLUMN}`}>
      <textarea ... />
      {/* Se eliminan los 3 botones absolute del textarea */}
    </div>
    {/* busy/notice/error/auth bar — se mantiene igual */}
    <SessionStats ... />
  </div>
  ...
</div>
```

**Puntos clave:**
- El header solo se muestra **cuando hay una sesión activa** (`activePath &&`). Si no hay sesión, se muestra la pantalla de estado (que ya está en otro `if` del render principal).
- Los botones `absolute` se eliminan del textarea (líneas ~763-788).
- El textarea queda limpio: solo `value`, `onChange`, `onKeyDown`, `placeholder`, `className`.
- La barra de `busy/notice/error/auth` y `SessionStats` se mantienen donde están (debajo del textarea).

### PASO 5 — Ajustar el layout del composer en Pi

**Archivo a modificar:** `src/App.tsx`

El composer de Pi es un `<textarea>` inline, no un componente. Tras eliminar los botones absolute, queda:

```tsx
<textarea
  value={input}
  onChange={(e) => setInput(e.target.value)}
  disabled={auth.flow !== null}
  onKeyDown={(e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }}
  rows={3}
  placeholder={
    auth.flow
      ? "Inicio de sesión en curso: termínalo o cancélalo en Ajustes → Proveedores…"
      : busy
        ? "Escribe para STEER (interrompe la ejecución actual)…"
        : "Escribe un prompt para Pi…"
  }
  className="max-h-60 min-h-[72px] w-full resize-none rounded border border-zinc-800 bg-zinc-900 px-3 py-2.5 text-sm leading-relaxed text-zinc-200 placeholder-zinc-600 outline-none focus:border-amber-600/60 disabled:cursor-not-allowed disabled:opacity-60"
/>
```

**Nota:** Se elimina `pr-10` del className (era padding right para dejar espacio al botón de copiar, que ya no está aquí).

### PASO 6 — Verificar que no se rompa nada

#### 6.1 Tipos
- `SessionHeader` acepta `string | null` para `modelKey` — compatible con Pi (`modelKey: string | null`).
- `sessionName` es `string` — se calcula como `activeSession?.name || activeSession?.firstMessage || ""`.
- `projectPath` es `string` — se calcula como `activeSession?.cwd || workspace`.

#### 6.2 Layout
- El header tiene `border-b border-zinc-800` — añade una línea divisoria visual entre el header y el chat. Esto es consistente con Opencode.
- El header tiene `px-4 py-2.5` — padding consistente.
- El contenido está centrado con `mx-auto flex max-w-[56rem]` — igual que Opencode.
- Pi usa `READ_COLUMN` (`max-w-[720px] xl:max-w-[900px] 2xl:max-w-[1040px]`) para el composer. El header usa `max-w-[56rem]` (896px). **Decisión:** usar `max-w-[56rem]` en el header para que sea idéntico a Opencode. Si se prefiere usar `READ_COLUMN`, ajustar después.

#### 6.3 Sidebar
- No se toca el sidebar de Pi. El sidebar ya muestra modelo, thinking y estado del agente.
- El header añade nombre de sesión y ruta, que el sidebar **no** muestra de forma prominente.

#### 6.4 Estado de la terminal
- `terminalOpen` se mantiene en `App.tsx` (estado local).
- `setTerminalOpen` se pasa como `onToggleTerminal` al header.
- El `TerminalPanel` se controla con `open={terminalOpen}` — sin cambios.

#### 6.5 Estado del diff
- `diffOpen` se mantiene en `App.tsx` (estado local).
- `setDiffOpen` se pasa como `onShowDiff` al header.
- El `ChangesPanel` se controla con `open={diffOpen}` — sin cambios.

#### 6.6 Estado de la ficha
- `sessionInfoOpen` se mantiene en `App.tsx` (estado local).
- `setSessionInfoOpen` se pasa como `onToggleInfo` al header.
- El `SessionInfoPanel` se controla con `open={sessionInfoOpen}` — sin cambios.

---

## 6. COMPARACIÓN FINAL DE LAYOUTS

### Después de la implementación

#### Motor Pi
```
┌── Sidebar ──────────────────────────────────────────────────┐
│  ...                                                        │
├──┬──────────────────────────────────────────────────────────┤
│  │ SessionHeader (barra con borde inferior)                 │
│  │ [nombre sesión] [modelo] [◻ cambios] [▣ terminal] [📋]  │
│  │                                                  ~/proyecto│
├──┼──────────────────────────────────────────────────────────┤
│  │ Chat                                                    │
│  │                                                         │
│  │                                                         │
│  │                                                         │
│  │                                                         │
│  │ Composer (textarea limpio, sin botones)                 │
│  │                                                         │
└──┴──────────────────────────────────────────────────────────┘
```

#### Motor Opencode
```
┌── Sidebar ──────────────────────────────────────────────────┐
│  ...                                                        │
├──┬──────────────────────────────────────────────────────────┤
│  │ SessionHeader (barra con borde inferior)                 │
│  │ [nombre sesión] [modelo] [◻ cambios] [▣ terminal] [📋]  │
│  │                                                  ~/proyecto│
├──┼──────────────────────────────────────────────────────────┤
│  │ Chat                                                    │
│  │                                                         │
│  │                                                         │
│  │                                                         │
│  │                                                         │
│  │ Composer (textarea, sin botones)                        │
│  │                                                         │
└──┴──────────────────────────────────────────────────────────┘
```

**Resultado:** layouts idénticos en la zona superior. Las diferencias restantes son:
- Pi muestra `ToolStatusPanel` debajo del chat (específico de Pi).
- Pi muestra la barra `busy/notice/error/auth` debajo del composer (específico de Pi).
- Opencode muestra `delivery` toggle y cola de mensajes en el composer (específico de Opencode).

Estas diferencias son **inherentes a cada motor** y no afectan a la unificación de los botones.

---

## 7. ARCHIVOS MODIFICADOS / CREADOS

| Acción | Archivo | Cambio |
|--------|---------|--------|
| **Crear** | `src/components/SessionHeader.tsx` | Nuevo componente compartido |
| **Modificar** | `src/utils.ts` | Añadir `shortPath()` |
| **Modificar** | `src/App.tsx` | Importar SessionHeader, insertar en layout, eliminar botones del textarea |
| **Modificar** | `src/opencode/App.tsx` | Importar SessionHeader compartido, eliminar función local, pasar props planas |

**Total:** 1 nuevo fichero, 3 modificados.

---

## 8. DECISIONES (D)

| ID | Decisión | Justificación |
|----|----------|---------------|
| **D-1** | `SessionHeader` es un componente compartido (`src/components/`) | Un solo lugar para mantener; ambos motores lo importan |
| **D-2** | El botón «info» es opcional en `SessionHeader` | Opencode no lo muestra actualmente (usa drawer); Pi sí lo tiene. Se controla con prop `onToggleInfo`. |
| **D-3** | `shortPath` se duplica en `utils.ts` (no se importa de `opencode/lib/format.ts`) | `utils.ts` es compartido; `opencode/lib/` es privado al motor opencode |
| **D-4** | El header solo se muestra con `activePath &&` | Si no hay sesión, no hay header que mostrar. Opencode también oculta el header sin sesión (usa `StatusScreen`). |
| **D-5** | Se usa `max-w-[56rem]` en el header, no `READ_COLUMN` | `56rem` (896px) es el ancho de Opencode. `READ_COLUMN` (720/900/1040) es más estrecho. Para consistencia entre motores, se usa `56rem`. |
| **D-6** | Se mantiene el padding-left del sidebar en Pi | El sidebar es `absolute` y reserva espacio con `paddingLeft`. El header va dentro del contenedor con padding, así que se alinea correctamente con el contenido del composer. |
| **D-7** | No se mueve la barra `busy/notice/error/auth` | Es específica de Pi y tiene un propósito diferente (información de estado del agente). No forma parte de la cabecera de sesión. |
| **D-8** | El composer de Pi deja de ser `<div className="relative">` con botones absolute | Tras la refactorización, el textarea es un elemento plano sin `relative`. Se elimina el `pr-10` del className. |

---

## 9. PRUEBAS DE VERIFICACIÓN

### 9.1 Visual
1. Arrancar `npm run tauri-dev`
2. Cambiar de motor con el conmutador `pi | opencode` en la cabecera del sidebar
3. Verificar que la cabecera de sesión (nombre, modelo, cambios, terminal, info, ruta) es **idéntica** en ambos motores
4. Verificar que los botones funcionan correctamente en ambos motores:
   - Clic en «cambios» → abre `ChangesPanel` (Pi) / `DiffPanel` (Opencode)
   - Clic en «terminal» → abre/cierra `TerminalPanel` / `PtyPanel`
   - Clic en «info» → abre/cierra `SessionInfoPanel`
5. Verificar que el composer de Pi queda limpio (sin botones flotantes)
6. Verificar que la barra `busy/notice/error/auth` sigue visible en Pi debajo del composer

### 9.2 Funcional
1. Abrir una sesión en Pi → verificar que el header muestra nombre, modelo y ruta correctos
2. Cambiar de sesión → verificar que el header se actualiza
3. Cambiar de proyecto → verificar que la ruta se actualiza
4. Cambiar modelo → verificar que la clave del modelo se actualiza
5. En Opencode, verificar que el header refactorizado sigue funcionando igual

### 9.3 Regresión
1. Verificar que el sidebar no se ha roto (ancho ajustable, sesiones, modelo, thinking)
2. Verificar que el chat no se ha roto (auto-scroll, streaming, búsqueda)
3. Verificar que `SessionInfoPanel` sigue funcionando (ficha de sesión)
4. Verificar que `ChangesPanel` sigue funcionando (working tree, historial)
5. Verificar que `TerminalPanel` sigue funcionando (PTY, escritura, lectura)
6. Verificar que el composer envía prompts correctamente (Enter, Shift+Enter, placeholder dinámico)
7. Verificar que la compactación de sesión sigue funcionando
8. Verificar que el login de proveedores sigue funcionando

### 9.4 Build
1. `npx tsc --noEmit` → sin errores de tipo
2. `npm run build` → frontend compila
3. `cd src-tauri && cargo check` → Rust compila (no debería haber cambios en Rust)

---

## 10. RIESGOS Y MITIGACIONES

| Riesgo | Probabilidad | Impacto | Mitigación |
|--------|-------------|---------|------------|
| El header empuja el chat hacia abajo y se pierde espacio | Baja | Medio | El header tiene `py-2.5` (10px) — es mínimo. Si se considera mucho, se reduce a `py-1.5`. |
| El nombre de sesión en Pi no está disponible (solo `firstMessage`) | Alta | Bajo | `firstMessage` es un texto útil. Se puede mejorar después con `session.name` si el sidecar lo expone. |
| `READ_COLUMN` vs `max-w-[56rem]` desalinean header y composer | Baja | Bajo | Ambos están centrados con `mx-auto`. La diferencia de ancho es mínima y no afecta la alineación visual. |
| Se rompe el layout del sidebar (padding-left) | Muy baja | Alto | El header va **dentro** del contenedor con `paddingLeft`, así que el sidebar no se afecta. |
| Se pierde el botón de copiar del composer (si existiera) | Nula | Nulo | El composer de Pi no tiene botón de copiar. Era solo texto plano. |

---

## 11. FASES SUGERIDAS (si se quiere implementar por etapas)

### Fase 1 — Crear `SessionHeader` compartido
- Crear `src/components/SessionHeader.tsx`
- Añadir `shortPath` a `src/utils.ts`
- Importar y usar en `src/opencode/App.tsx` (reemplaza la función local)
- Verificar que Opencode sigue funcionando

### Fase 2 — Mover botones en Pi
- Importar `SessionHeader` en `src/App.tsx`
- Insertar el header en el layout de Pi
- Eliminar los botones `absolute` del textarea
- Verificar que Pi sigue funcionando

### Fase 3 — Pulido
- Ajustar anchos (`READ_COLUMN` vs `56rem`) si se considera necesario
- Verificar visualmente que ambos motores son idénticos
- Borrar código muerto (función `SessionHeader` local de Opencode, botones eliminados de Pi)

---

## 12. NO IMPLEMENTAR (fuera de alcance)

- No se modifica el sidebar de ninguno de los dos motores.
- No se modifica el composer de Opencode (ya está limpio).
- No se modifica el protocolo del sidecar.
- No se modifica Rust (`src-tauri/src/`).
- No se añade ninguna nueva funcionalidad.
- No se cambia el tema ni los colores.
- No se modifica el `SessionInfoPanel` ni el `ChangesPanel`.
- No se mueve la barra `busy/notice/error/auth` de Pi.

---

## 13. IMPLEMENTACIÓN (2026-11-12) — desviaciones respecto al plan

Implementado con `src/components/SessionHeader.tsx` compartido. Tres cambios sobre lo planeado:

1. **La ficha de sesión NO va en la cabecera** (el plan la dejaba opcional con `onToggleInfo`). Opencode ya la abre desde su compositor, así que Pi **conserva el botón `info` en el compositor** y los dos motores quedan iguales también ahí. El compositor de Pi pierde los otros tres botones y su `pr-20` pasa a `pr-10`.
2. **Ancho `READ_COLUMN`, no `max-w-[56rem]`** (el plan decía 56rem por copiar opencode). 56rem (896 px) no casaba con la columna de opencode, que es `READ_COLUMN` (`720 / 900 / 1040`): la cabecera quedaba desalineada de su propio chat. Ahora la cabecera, el chat y el compositor comparten columna en **los dos** motores.
3. **La ruta del proyecto se oculta por debajo de `2xl`.** Con la ruta siempre visible, a 1280 px el nombre de la sesión se truncaba a «error a…» (medido en captura), porque `modelKey` + tres botones + ruta dejaban al `h1` sin espacio. En `2xl` (≥1536) sí se muestra; el `title` sigue accesible.

También se aprovechó para: `shortPath()` en `src/utils.ts` (compartido; `opencode/lib/format.ts` sigue teniendo su copia para el pie), `aria-label`/`aria-expanded` en los tres botones y `title` con la ruta completa.

Archivos: **creado** `src/components/SessionHeader.tsx`; **modificados** `src/App.tsx` (cabecera nueva, tres botones fuera del compositor, `headerSession`), `src/opencode/App.tsx` (fuera la `SessionHeader` local, importa la compartida), `src/utils.ts` (`shortPath`).

Verificado: `npx tsc --noEmit`, `npm run build`, captura de la ventana en Pi (cabecera alineada, compositor limpio con solo `info`) y comprobación visual en **los dos motores** (2026-11-12: confirmado que se ven igual).
