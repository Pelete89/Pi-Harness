# Plan de mejora: representación de costes en el selector de modelos

**Fecha:** 2026-07-09
**Estado:** Propuesta (sin implementar)
**Módulos afectados:** `types.ts`, `piBridge.ts`, `utils.ts`, `Sidebar.tsx`, `SessionStats.tsx`

---

## 1. ANÁLISIS DEL ESTADO ACTUAL

### 1.1 Dónde se muestra el coste

El coste se muestra en el bocadillo (`tooltip`) del selector de modelos, dentro de `ModelDetails` en `src/components/Sidebar.tsx:56-78`. Se activa al pasar el ratón sobre un elemento de la lista desplegable (`Dropdown.tsx`).

### 1.2 Representación actual

```tsx
// Sidebar.tsx:77
{m.cost && row("$/M in · out", `${m.cost.input} · ${m.cost.output}`)}
```

**Resultado visual:**

| Etiqueta | Valor |
|----------|-------|
| `$/M in · out` | `0.000015 · 0.000075` |

### 1.3 Deficiencias identificadas

| # | Deficiencia | Ejemplo | Impacto |
|---|-------------|---------|---------|
| 1 | **Números crudos ilegibles** | `0.000015` — no se sabe si son dólares, céntimos o millonésimas | El usuario no comprende el coste real |
| 2 | **Etiqueta confusa** | `$/M in · out` — abreviatura sin contexto, `·` no indica qué es cada valor | Duda sobre qué representa cada número |
| 3 | **Sin costes de caché** | El SDK tiene `cacheRead` y `cacheWrite`, el frontend los ignora | Para Anthropic, el caché puede suponer hasta un 10% del coste total |
| 4 | **Sin conversión a céntimos** | `0.000015` debería leerse como "1.5 ¢/M" | El cerebro humano no procesa bien decimales de 5 cifras |
| 5 | **Sin soporte de tiers** | El SDK soporta `tiers[]` (pricing por rangos de tokens) | Si un modelo tiene pricing escalonado, no se refleja |
| 6 | **Tipo incompleto** | `ModelInfo.cost` define solo `{ input: number; output: number }` | Los campos del SDK se pierden en el bridge |
| 7 | **Inconsistencia con `fmtCost` del footer** | `SessionStats.tsx` usa `$0.000015` (4 decimales), pero el bocadillo usa el raw | Dos representaciones distintas para el mismo dato |

### 1.4 Flujo de datos actual

```
SDK (pi-ai)
  ├─ model.cost = { input, output, cacheRead?, cacheWrite?, tiers? }
  │
  ▼
piBridge.ts:654
  ├─ cost: m.cost ? { input: m.cost.input, output: m.cost.output } : undefined
  │         ↑ Solo pasa 2 campos de 5+
  │
  ▼
App.tsx → Sidebar.tsx → ModelDetails
  ├─ cost?: { input: number; output: number }
  │         ↑ Tipo define solo 2 campos
  │
  ▼
UI: `${m.cost.input} · ${m.cost.output}`
    ↑ Números crudos sin formato
```

### 1.5 Datos disponibles en el SDK

```ts
// node_modules/@earendil-works/pi-ai/dist/providers/model-schema.js
cost: {
  input: number;        // USD por millón de tokens de entrada
  output: number;       // USD por millón de tokens de salida
  cacheRead?: number;   // USD por millón de tokens leídos desde caché
  cacheWrite?: number;  // USD por millón de tokens escritos en caché
  tiers?: [{            // Pricing por rangos (threshold)
    input: number;
    output: number;
    cacheRead?: number;
    cacheWrite?: number;
    inputTokensAbove: number;  // umbral de tokens de entrada
  }];
}
```

**Ejemplo real** (Claude Opus 4, valores aproximados del catálogo del SDK):

```ts
cost: {
  input: 0.000015,     // $15/M → $0.015 por 1k → $0.000015 por 1 token
  output: 0.000075,    // $75/M
  cacheRead: 0.0000018, // $1.80/M
  cacheWrite: 0.00001875, // $18.75/M
  tiers: [
    { input: 0.000015, output: 0.000075, cacheRead: 0.0000018, cacheWrite: 0.00001875, inputTokensAbove: 128000 }
  ]
}
```

> **Nota:** Los valores del SDK están en **USD por token individual**, no por millón. El cálculo del coste real (`calculateCost` en `models.js:685-691`) divide por 1 000 000 y multiplica por los tokens. Pero para la presentación en el bocadillo, los valores del SDK ya son "por millón" porque el SDK almacena el precio unitario por millón (ej: `0.000015` = $15 por millón = $0.000015 por token).

**Corrección:** Los valores de `model.cost` en el SDK son **USD por millón de tokens**. Ejemplo: `0.000015` significa "$0.000015 por token" = "$15 por millón". Para mostrarlo legible, hay que multiplicar por 1 000 000.

---

## 2. OBJETIVO

Mejorar la presentación del bocadillo de costes en el selector de modelos para que sea:

1. **Legible al instante** — el usuario comprende el coste sin hacer cálculos mentales
2. **Consistente** — misma convención de formato que el footer de estadísticas
3. **Completa** — incluye caché y, si existe, pricing por rangos
4. **Clara** — etiquetas explícitas en español

### Objetivo visual

**Modelo con caché (ej: Anthropic Claude):**

```
Coste por millón de tokens
  Entrada:         $15.00
  Salida:          $75.00
  Caché lectura:   $1.80
  Caché escritura: $18.75
  ────────────────────────
  Total:           $110.55
```

**Modelo sin caché (ej: OpenAI GPT):**

```
Coste por millón de tokens
  Entrada:         $0.40
  Salida:          $1.60
  ────────────────────────
  Total:           $2.00
```

**Modelo sin coste definido:**

```
(no se muestra bloque de costes)
```

---

## 3. FASES DE IMPLEMENTACIÓN

### FASE 1 — Ampliar el tipo de datos y el bridge

**Ficheros:** `src/types.ts`, `src/backend/piBridge.ts`

#### 3.1.1 `src/types.ts` — Ampliar `ModelInfo.cost`

**Ubicación actual:** Línea 22

**Código actual:**
```ts
export interface ModelInfo {
  provider: string;
  id: string;
  name?: string;
  reasoning?: boolean;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
  /** Precio en USD por millón de tokens. */
  cost?: { input: number; output: number };
}
```

**Código nuevo:**
```ts
export interface ModelInfo {
  provider: string;
  id: string;
  name?: string;
  reasoning?: boolean;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
  /** Precio en USD por millón de tokens. */
  cost?: ModelCost;
}

/**
 * Coste por millón de tokens, tal como lo define el SDK.
 * Los valores están en USD por millón (ej: 15.0 = $15/M).
 */
export interface ModelCost {
  /** Entrada (input) en USD por millón de tokens. */
  input: number;
  /** Salida (output) en USD por millón de tokens. */
  output: number;
  /** Lectura de caché, si el proveedor lo reporta. */
  cacheRead?: number;
  /** Escritura de caché, si el proveedor lo reporta. */
  cacheWrite?: number;
  /** Pricing por rangos (thresholds). Si existe, se usa el tier cuyo
   *  `inputTokensAbove` sea el mayor que no supere el tamaño del prompt. */
  tiers?: ModelCostTier[];
}

/** Un nivel de pricing por rango de tokens. */
export interface ModelCostTier {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** Umbral de tokens de entrada a partir del cual aplica este tier. */
  inputTokensAbove: number;
}
```

**Razones:**
- Separar `ModelCost` en interfaz propia mejora la legibilidad y permite reutilizarla.
- Los comentarios JSDoc explican la unidad (USD por millón), que es la clave para el formato.
- `tiers` es opcional porque la mayoría de modelos no lo tienen.

#### 3.1.2 `src/backend/piBridge.ts` — Pasar todos los campos

**Ubicación actual:** Línea 654

**Código actual:**
```ts
cost: m.cost ? { input: m.cost.input, output: m.cost.output } : undefined,
```

**Código nuevo:**
```ts
cost: m.cost ? {
  input: m.cost.input,
  output: m.cost.output,
  cacheRead: m.cost.cacheRead,
  cacheWrite: m.cost.cacheWrite,
  tiers: m.cost.tiers,
} : undefined,
```

**Razones:**
- `m.cost` viene del SDK `@earendil-works/pi-ai` (`model-schema.js`). Los campos `cacheRead`, `cacheWrite` y `tiers` ya existen en el SDK.
- No hay que transformar los datos; solo retransmitirlos.
- Si algún campo es `undefined` en el SDK, llega como `undefined` al frontend, que lo maneja con `??`.

#### 3.1.3 Verificación de tipo

Después de estos cambios, `npx tsc --noEmit` debe pasar sin errores. Si hay errores, revisar:
- Que `ModelCost` y `ModelCostTier` estén exportados desde `types.ts`
- Que no haya otros sitios que construyan `ModelInfo.cost` con solo 2 campos

---

### FASE 2 — Funciones de formato

**Fichero:** `src/utils.ts`

#### 2.1 `fmtCost` — Formatear coste individual

**Decisión de formato:** Los valores del SDK están en **USD por millón de tokens**. Ejemplo: `15.0` = $15 por millón.

**Formato elegido:**

| Rango | Formato | Ejemplo |
|-------|---------|---------|
| `0` | `—` | (sin coste) |
| `< 0.01` | `$0.00` | (caso extremo, no debería ocurrir) |
| `0.01 – 99.99` | `$X.XX` | `$15.00`, `$0.40` |
| `≥ 100` | `$X,XXX.XX` o `$X.XXM` | `$1,250.00` |

**Código:**
```ts
/**
 * Formatea un coste en USD por millón de tokens.
 * Los valores del SDK están en USD/M (ej: 15.0 = $15/M).
 */
export function fmtCost(usdPerMillion: number): string {
  if (usdPerMillion === 0) return "—";
  if (usdPerMillion < 0.01) return `$${usdPerMillion.toFixed(4)}`;
  if (usdPerMillion >= 1000) return `$${usdPerMillion.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `$${usdPerMillion.toFixed(2)}`;
}
```

**Cobertura de casos:**

| Input | Output | Razón |
|-------|--------|-------|
| `0` | `—` | Sin coste definido |
| `0.005` | `$0.0050` | Valor extremadamente bajo (no debería ocurrir) |
| `0.01` | `$0.01` | Umbral inferior |
| `0.40` | `$0.40` | Caso típico (GPT-4o) |
| `15.0` | `$15.00` | Caso típico (Claude Opus input) |
| `75.0` | `$75.00` | Caso típico (Claude Opus output) |
| `1250.0` | `$1,250.00` | Modelo caro (usa `toLocaleString`) |
| `0.5` | `$0.50` | Redondea a 2 decimales |

#### 2.2 `totalCost` — Sumar todos los componentes

**Código:**
```ts
/**
 * Calcula el coste total por millón de tokens (input + output + caché).
 * Ignora `undefined` y valores negativos.
 */
export function totalCost(cost: ModelCost): number {
  let total = cost.input + cost.output;
  if (cost.cacheRead != null && cost.cacheRead > 0) total += cost.cacheRead;
  if (cost.cacheWrite != null && cost.cacheWrite > 0) total += cost.cacheWrite;
  return total;
}
```

**Razones:**
- `undefined` → se salta (no todos los proveedores reportan caché)
- `< 0` → se salta (valores negativos no son válidos)
- `0` → se suma pero no afecta al total (evita mostrar filas vacías en la UI)

#### 2.3 `activeTier` — Obtener el tier activo (opcional, futura)

**Código:**
```ts
/**
 * Devuelve el tier activo para un tamaño de prompt dado.
 * Si no hay tiers o no hay `promptSize`, devuelve `undefined`.
 */
export function activeTier(cost: ModelCost | undefined, promptSize?: number): ModelCostTier | undefined {
  if (!cost?.tiers || cost.tiers.length === 0) return undefined;
  if (promptSize == null) return cost.tiers[cost.tiers.length - 1]; // último tier por defecto
  // Selecciona el tier cuyo inputTokensAbove sea el mayor que no supere promptSize
  return cost.tiers
    .filter(t => t.inputTokensAbove <= promptSize)
    .reduce<ModelCostTier | undefined>((best, t) => (!best || t.inputTokensAbove > best.inputTokensAbove ? t : best), undefined)
    ?? cost.tiers[cost.tiers.length - 1];
}
```

> **Nota:** Esta función es para una futura fase. Ningún modelo actual en el catálogo tiene tiers, pero se prepara el terreno.

---

### FASE 3 — Mejorar `ModelDetails` en el bocadillo

**Fichero:** `src/components/Sidebar.tsx`

#### 3.1 Importar las nuevas funciones

```tsx
import { fmtCost, totalCost } from "../utils";
```

#### 3.2 Reemplazar el bloque de coste

**Código actual (línea 77):**
```tsx
{m.cost && row("$/M in · out", `${m.cost.input} · ${m.cost.output}`)}
```

**Código nuevo:**
```tsx
{m.cost && (
  <>
    <div className="text-zinc-400 text-[0.65rem] mt-2 mb-1 font-sans">Coste por millón de tokens</div>
    {row("Entrada", fmtCost(m.cost.input))}
    {row("Salida", fmtCost(m.cost.output))}
    {m.cost.cacheRead != null && m.cost.cacheRead > 0 && row("Caché lectura", fmtCost(m.cost.cacheRead))}
    {m.cost.cacheWrite != null && m.cost.cacheWrite > 0 && row("Caché escritura", fmtCost(m.cost.cacheWrite))}
    <div className="my-1.5 border-t border-zinc-800" />
    {row("Total", fmtCost(totalCost(m.cost)))}
  </>
)}
```

**Razones de diseño:**

| Elemento | Decisión | Justificación |
|----------|----------|---------------|
| Cabecera | `div` con `text-zinc-400 text-[0.65rem] font-sans` | Separa visualmente del resto de metadatos; `font-sans` la distingue de las filas mono |
| Filas de coste | `row()` existente | Reutiliza el mismo layout de dos columnas |
| Caché condicional | `!= null && > 0` | No muestra filas vacías para modelos sin caché |
| Separador antes del total | `border-t border-zinc-800` | Consistente con el separador existente en `ModelDetails` |
| Total | Siempre visible | Útil para comparar modelos rápidamente |

#### 3.3 Resultado visual completo

**Modelo con caché (ej: Claude Opus 4):**

```
Claude Opus 4
anthropic/claude-opus-4-8

───────────────────────
Entrada              texto
Thinking                sí
Contexto              200k
Salida máx.            64k
───────────────────────
Coste por millón de tokens
Entrada              $15.00
Salida               $75.00
Caché lectura         $1.80
Caché escritura      $18.75
───────────────────────
Total               $110.55
```

**Modelo sin caché (ej: GPT-4o):**

```
GPT-4o
openai/gpt-4o

───────────────────────
Entrada              texto
Thinking                no
Contexto             128k
Salida máx.           16k
───────────────────────
Entrada              $0.40
Salida               $1.60
───────────────────────
Total                $2.00
```

**Modelo sin coste:**

```
GPT-4o-mini
openai/gpt-4o-mini

───────────────────────
Entrada              texto
Thinking                no
Contexto             128k
Salida máx.           16k
```

#### 3.4 Consideraciones de layout

- **Anchura del bocadillo:** El bocadillo se posiciona con `fixed` en `Dropdown.tsx:140-146` y tiene ancho automático (`w-auto`). No hay límite de ancho explícito, pero el contenido no debe desbordar la ventana.
- **Altura máxima:** El bocadillo puede crecer si hay muchos campos de caché. Se añade `max-h-96 overflow-y-auto` al contenedor del tooltip si se prevén modelos con muchos tiers.
- **`font-sans` en la cabecera:** La diferencia tipográfica entre la cabecera ("Coste por millón de tokens") y las filas (monospace) ayuda a escanear rápidamente.

---

### FASE 4 — Unificar `fmtCost` en `utils.ts`

**Fichero:** `src/components/SessionStats.tsx`

#### 4.1 Eliminar la función local

**Código actual (líneas 28-33):**
```tsx
function fmtCost(usd: number): string {
  if (usd === 0) return "$0";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}
```

**Acción:** Borrar estas líneas.

#### 4.2 Importar desde `utils.ts`

```tsx
import { fmtCost } from "../utils";
```

#### 4.3 Ajustar la llamada existente

**Código actual:**
```tsx
{fmtCost(stats?.cost ?? 0)}
```

**Código nuevo:**
```tsx
{fmtCost(stats?.cost ?? 0)}
```

> **Nota:** La llamada no cambia, pero la semántica del parámetro cambia: `stats.cost` es un **gasto acumulado en dólares** (ej: `$0.0032`), mientras que `fmtCost` en `utils.ts` espera **USD por millón** (ej: `$15.00`). Hay que verificar que no se confundan los dos usos.

**Verificación crítica:** `stats.cost` de `getSessionStats()` es `usageTotals.cost`, que es la **suma de `usage.cost.total`** de todas las llamadas. Ese `cost.total` viene de `calculateCost()` en `models.js:689`:

```js
usage.cost.total = usage.cost.input + usage.cost.output + usage.cost.cacheRead + usage.cost.cacheWrite;
```

Y `usage.cost.input` es `(rates.input / 1_000_000) * usage.input`. Es decir, `stats.cost` es un **gasto acumulado en dólares**, no un precio por millón.

**Problema detectado:** `fmtCost` en `utils.ts` está pensada para **precios por millón** (ej: `15.0` → `$15.00`), pero `SessionStats.tsx` la usa para **gastos acumulados** (ej: `0.0032`).

**Solución:** Crear dos funciones distintas:

```ts
/** Formatea un precio en USD por millón de tokens. */
export function fmtCostPerMillion(usdPerMillion: number): string {
  if (usdPerMillion === 0) return "—";
  if (usdPerMillion < 0.01) return `$${usdPerMillion.toFixed(4)}`;
  if (usdPerMillion >= 1000) return `$${usdPerMillion.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `$${usdPerMillion.toFixed(2)}`;
}

/** Formatea un gasto acumulado en dólares (para estadísticas de sesión). */
export function fmtSessionCost(usd: number): string {
  if (usd === 0) return "$0";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}
```

**Renombrar en `SessionStats.tsx`:**
```tsx
import { fmtSessionCost } from "../utils";
// ...
{fmtSessionCost(stats?.cost ?? 0)}
```

**Renombrar en `SessionInfoPanel.tsx` (si tiene `fmtCost` local):**
```tsx
import { fmtSessionCost } from "../utils";
```

**Renombrar en `Sidebar.tsx`:**
```tsx
import { fmtCostPerMillion } from "../utils";
// ...
fmtCostPerMillion(m.cost.input)
```

> **Nota:** `SessionInfoPanel.tsx` también tiene una `fmtCost` local (línea 30). Hay que revisarla y reemplazarla por `fmtSessionCost`.

---

### FASE 5 — Soporte de tiers (opcional, futura)

**Fichero:** `src/components/Sidebar.tsx`

Si algún modelo tiene `tiers[]`, mostrar el tier activo debajo del total:

```tsx
{m.cost?.tiers && m.cost.tiers.length > 0 && (
  <div className="text-zinc-500 text-[0.6rem] mt-1 font-sans">
    Pricing por rango (>{m.cost.tiers.at(-1)?.inputTokensAbove.toLocaleString()} tokens)
  </div>
)}
```

> **Pendiente:** Ningún modelo actual en el catálogo usa tiers. Se añade cuando aparezca un modelo con pricing escalonado.

---

## 4. CASOS BORDE

| Caso | Comportamiento esperado |
|------|------------------------|
| `cost` es `undefined` | No se muestra bloque de costes |
| `cost.input = 0` | Se muestra `—` en Entrada |
| `cost.cacheRead = undefined` | No se muestra fila de Caché lectura |
| `cost.cacheRead = 0` | No se muestra fila de Caché lectura (filtro `> 0`) |
| `cost.cacheRead = -1` | No se muestra fila (filtro `> 0`) |
| `cost.input = 1500` (modelo muy caro) | Se muestra `$1,500.00` (con separador de miles) |
| `cost.input = 0.005` (valor extremo) | Se muestra `$0.0050` (4 decimales) |
| Modelo con solo `tiers` (sin campos base) | Se usa el primer tier como base (no debería ocurrir en la práctica) |
| `tiers` vacío `[]` | No se muestra información de tiers |

---

## 5. FICHEROS A MODIFICAR (RESUMEN)

| Fichero | Líneas | Cambio |
|---------|--------|--------|
| `src/types.ts` | ~22 | Ampliar `ModelInfo.cost` → nueva `ModelCost` + `ModelCostTier` |
| `src/backend/piBridge.ts` | ~654 | Pasar `cacheRead`, `cacheWrite`, `tiers` |
| `src/utils.ts` | nuevo | Añadir `fmtCostPerMillion()`, `totalCost()`, `fmtSessionCost()` |
| `src/components/Sidebar.tsx` | ~77 | Reemplazar fila única por bloque detallado en `ModelDetails` |
| `src/components/SessionStats.tsx` | ~28-33 | Borrar `fmtCost` local, importar `fmtSessionCost` |
| `src/components/SessionInfoPanel.tsx` | ~30 | Borrar `fmtCost` local, importar `fmtSessionCost` |

---

## 6. VERIFICACIÓN

### 6.1 Typecheck

```bash
npx tsc --noEmit
```

Debe pasar sin errores. Verificar especialmente:
- Que `ModelCost` y `ModelCostTier` estén exportados desde `types.ts`
- Que no haya otros sitios que construyan `ModelInfo.cost` con solo 2 campos

### 6.2 Dev

```bash
npm run tauri-dev
```

#### Casos de prueba manuales:

1. **Abrir selector de modelos** (`Dropdown` en el sidebar)
2. **Pasar cursor sobre modelos con coste completo** (ej: Claude Opus 4)
   - ✅ Muestra: Entrada, Salida, Caché lectura, Caché escritura, Total
   - ✅ Valores formateados: `$15.00`, `$75.00`, etc.
3. **Pasar cursor sobre modelos sin caché** (ej: GPT-4o)
   - ✅ Muestra: Entrada, Salida, Total (sin filas de caché)
4. **Pasar cursor sobre modelos sin coste**
   - ✅ No muestra bloque de costes
5. **Verificar footer de estadísticas**
   - ✅ Sigue mostrando el coste acumulado correctamente
6. **Verificar panel de información de sesión**
   - ✅ Sigue mostrando el coste acumulado correctamente
7. **Verificar que no hay regresiones en el sidebar**
   - ✅ Los demás metadatos (Entrada, Thinking, Contexto, Salida máx.) siguen igual

### 6.3 Limpieza

```bash
grep -rn '$/M in · out' src/
```

Debe dar **0 resultados**.

### 6.4 Regresión de `fmtCost`

```bash
grep -rn 'function fmtCost' src/
```

Debe dar **0 resultados** (la función local se ha eliminado de `SessionStats.tsx` y `SessionInfoPanel.tsx`).

---

## 7. DECISIONES DE DISEÑO

| Decisión | Elección | Justificación |
|----------|----------|---------------|
| **Unidad de coste** | USD por millón de tokens | Coincide con el SDK; el usuario entiende "$15/M" |
| **Formato principal** | `$X.XX` para valores ≥ 0.01 | Legible, consistente con el footer |
| **Decimales extra** | 4 decimales para < 0.01 | Evita redondear a `$0.00` |
| **Separador de miles** | `toLocaleString("en-US")` para ≥ 1000 | `$1,250.00` es más legible que `$1250.00` |
| **Sin costes = sin bloque** | No mostrar nada si `cost` es `undefined` | Evita ruido visual |
| **Caché condicional** | Filtrar `> 0` y `!= null` | No mostrar filas vacías |
| **Separador antes del total** | `border-t border-zinc-800` | Consistente con el separador existente |
| **Cabecera del bloque** | `font-sans text-[0.65rem]` | Diferencia visual de las filas mono |
| **Dos funciones de formato** | `fmtCostPerMillion` vs `fmtSessionCost` | Evita confundir precio unitario con gasto acumulado |
| **Tiers** | Fase separada | Ningún modelo actual los usa; no justifica complejidad ahora |

---

## 8. NO IMPLEMENTAR (fuera de alcance)

| Idea | Razón de exclusión |
|------|-------------------|
| **Comparador de costes entre modelos** | Requiere UI nueva; fuera del scope del bocadillo |
| **Mostrar coste estimado por prompt** | Requiere conocer el tamaño del prompt antes de enviarlo; no disponible en el momento del hover |
| **Gráfico de evolución de costes** | Requiere historial de costes por sesión; fuera del scope |
| **Soporte de múltiples monedas** | La app es para un solo usuario; no hay necesidad |
| **Color por coste** (verde/ámbar/rojo) | Introduciría variables de tema; el esquema actual es dark-only |

---

## 9. ORDEN DE EJECUCIÓN RECOMENDADO

1. **Fase 1** — Ampliar tipo + bridge (cambios aislados, fácil de revertir)
2. **Fase 2** — Funciones de formato en `utils.ts` (sin impacto en UI)
3. **Fase 4** — Unificar `fmtCost` en `utils.ts` (antes de Fase 3, para que `Sidebar.tsx` use la nueva función)
4. **Fase 3** — Mejorar `ModelDetails` (el cambio visible)
5. **Fase 5** — Tiers (opcional, cuando aparezca un modelo con tiers)

> **Nota:** La Fase 4 debe ir antes de la Fase 3 para que `Sidebar.tsx` use `fmtCostPerMillion` en lugar de una función local.
