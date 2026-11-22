# Plan: envoltura suave de líneas en bloques de código (soft-wrap)

**Fecha:** 2026-11-11
**Estado:** **Implementado** el 2026-11-11 (commit `c676c42 feat: soft-wrap en bloques de código`). Queda la **verificación manual** de la lista de §VERIFICACIÓN (registrada como **V15** en `docs/pendientes.md`).

## PROBLEMA

Los bloques de código en el chat se renderizan con `white-space: pre` (comportamiento nativo de `<pre>`), lo que significa que **las líneas nunca se envuelven**. Los comandos largos de Bash — cadenas encadenadas con `&&`, `|`, `;`, `||`, URLs con muchos parámetros (`curl -X POST https://...?a=1&b=2&c=3...`), paths largos (`aws s3 cp s3://bucket/subdir/.../archivo-con-nombre-largo.txt`) — fuerzan scroll horizontal, que es incómodo y dificulta la lectura.

El `overflow-x-auto` actual evita el desborde fuera de la columna, pero obliga a desplazar horizontalmente para ver el contenido.

## SOLUCIÓN

Añadir **envoltura suave** (soft-wrap) al bloque `<pre>` y permitir que las palabras largas se partan en el `<code>` hijo.

### Qué cambia

| Propiedad | Antes | Después |
|-----------|-------|---------|
| `<pre>` `white-space` | implícito `pre` | `pre-wrap` |
| `<code>` `word-break` | implícito `normal` | `break-words` |

### Qué se conserva

- Saltos de línea originales del código (se respetan).
- Resaltado de sintaxis (hljs no se toca).
- Copiar el bloque (texto original sin modificaciones).
- Scroll horizontal como fallback (si la línea es más ancha que la columna).
- Bloques de código en línea (no se tocan).

---

## DETALLE DE LA IMPLEMENTACIÓN

### 1. Modificar `src/components/CodeBlock.tsx`

**Línea a cambiar** (aprox. línea 120-127):

```tsx
// ANTES:
<pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-zinc-300">
  {html ? (
    <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <code>{code}</code>
  )}
</pre>

// DESPUÉS:
<pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-zinc-300 whitespace-pre-wrap">
  {html ? (
    <code className="hljs break-words" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <code className="break-words">{code}</code>
  )}
</pre>
```

**Dos cambios en una sola línea de JSX:**

1. `<pre>`: añadir `whitespace-pre-wrap` a la lista de clases Tailwind.
2. `<code>`: añadir `break-words` a la lista de clases (y a la rama sin `html`).

No hay cambios en la lógica, solo en clases CSS.

### 2. No hay cambios en otros archivos

- `src/index.css`: el tema de hljs sigue igual.
- `src/components/Markdown.tsx`: no se toca (ya delega en `CodeBlock`).
- `src/opencode/`: no se toca (usa el mismo `CodeBlock` si es compartido, o su propia versión si es duplicada — verificar).

---

## VERIFICACIÓN

### Manual (sin cuenta de modelo)

1. Montar un `src/DevSoftWrap.tsx` temporal que renderice `Chat` con dos mensajes:
   - Mensaje de usuario: "¿Cómo descargo un archivo grande?"
   - Mensaje de asistente: un bloque ```bash con un comando `curl` de URL larga (200+ caracteres) y un script de Bash con `for`/`if`/`&&` encadenados.
2. Lanzar `npm run tauri-dev`.
3. Comprobar:
   - [ ] Las líneas largas se envuelven dentro del bloque (no obligan a scroll horizontal).
   - [ ] Los saltos de línea originales se respetan (un comando de una línea sigue siendo una línea hasta que excede el ancho).
   - [ ] Las URLs largas se parten en caracteres intermedios sin romper la legibilidad.
   - [ ] La indentación de bloques (`for`, `if`, `while`) se mantiene.
   - [ ] La cabecera del bloque (`BASH`, botón copiar) no se ve afectada.
   - [ ] El botón copiar funciona y copia el texto original (sin los saltos de envoltura añadidos).
   - [ ] El resaltado de sintaxis se mantiene correcto en las líneas envueltas.
4. Borrar `DevSoftWrap.tsx` y restaurar `main.tsx`.

### Verificación con modelo real

1. Abrir Pi con el motor Pi activo.
2. Pedir al agente: "Dame un comando curl con muchos parámetros" y "Dame un script de Bash con un bucle for".
3. Comprobar que los bloques de Bash se renderizan con soft-wrap.

### Verificación de no regresión

- [ ] Bloques de otros lenguajes (JavaScript, Python, Rust, JSON, YAML, Markdown, CSS, diff, XML) se ven igual que antes (el soft-wrap aplica a todos, no solo a Bash).
- [ ] Bloques de código en línea (comillas invertidas) no se ven afectados.
- [ ] La búsqueda (`Ctrl+F`) sigue funcionando correctamente sobre los bloques.
- [ ] El resaltado de coincidencias (`highlight`) sigue funcionando en bloques de código.
- [ ] El panel de cambios (diff) no se ve afectado (usa su propio componente, no `CodeBlock`).

---

## CASOS DE PRUEBA ESPECÍFICOS

### Caso 1: Comando curl largo

```bash
curl -X POST https://api.ejemplo.com/v1/endpoint?param1=valor_largo&param2=otro_valor_muy_largo&param3=mas_datos -H "Authorization: Bearer token_muy_largo_aqui" -d '{"key": "valor"}'
```

**Antes:** una línea que obliga a scroll horizontal.
**Después:** se envuelve en 2-3 líneas dentro del bloque.

### Caso 2: Script de Bash con indentación

```bash
for file in *.txt; do
  if [ -f "$file" ]; then
    echo "Procesando: $file" && mv "$file" "/tmp/backup/" || echo "Error con $file"
  fi
done
```

**Antes:** las líneas largas (como la de `echo "Procesando..."`) fuerzan scroll.
**Después:** se envuelven manteniendo la indentación de `for`/`if`.

### Caso 3: Comando con path largo

```bash
aws s3 cp s3://mi-bucket/subdir/subdir2/subdir3/subdir4/subdir5/archivo-con-nombre-muy-largo-y-detalles-del-proyecto.txt /home/usuario/documentos/destino/
```

**Antes:** scroll horizontal.
**Después:** la URL y el path se parten en caracteres intermedios.

### Caso 4: Bloque sin lenguaje

```
echo hola
echo mundo
```

**Antes:** dos líneas, sin scroll si caben.
**Después:** igual (no hay cambio visible si las líneas caben).

### Caso 5: Línea vacía

```bash
echo "inicio"

echo "fin"
```

**Antes:** línea vacía visible.
**Después:** línea vacía visible (se respeta).

---

## DECISIONES

### D-1: Usar `whitespace-pre-wrap` en lugar de `pre-line`

`pre-line` colapsa espacios en blanco múltiples y fusiona líneas vacías. `pre-wrap` respeta todo el formato original (espacios, líneas vacías) y solo añade el envoltura. Para código, `pre-wrap` es el correcto.

### D-2: Usar `break-words` en lugar de `break-all`

`break-all` rompe en cualquier carácter sin preferencia, lo que puede hacer ilegible código como `--flag=value` o `import { foo } from 'bar'`. `break-words` (equivalente a `overflow-wrap: anywhere`) rompe dentro de palabras solo cuando es necesario, respetando los espacios como puntos de quiebre preferentes.

### D-3: Aplicar a todos los lenguajes, no solo a Bash

El soft-wrap es útil para cualquier lenguaje con líneas largas (JSON con URLs, CSS con rutas, diff con paths largos, etc.). Filtrar por lenguaje añadiría complejidad innecesaria.

### D-4: No modificar el texto copiado

El texto original se conserva intacto. El soft-wrap es puramente visual (CSS). El botón copiar siempre envía el `code` original, sin modificaciones.

### D-5: No tocar el componente `pre` genérico en `Markdown.tsx`

En `Markdown.tsx` hay un fallback para `<pre>` sin hijo `<code>` (línea 100-105 del plan original). Ese caso es raro (Markdown mal formado) y se puede dejar sin `whitespace-pre-wrap` por ahora — o añadirlo después si se detecta como problema.

---

## RIESGOS Y MITIGACIÓN

| Riesgo | Probabilidad | Impacto | Mitigación |
|--------|-------------|---------|-----------|
| Las líneas envueltas se ven "rara" (quiebre en medio de una palabra) | Baja | Bajo | `break-words` prefiere espacios; solo quiebra en medio de palabras si no hay alternativa. |
| El resaltado de hljs se rompe en líneas envueltas | Muy baja | Alto | hljs genera HTML plano; el envoltura es CSS del contenedor. No hay interacción. |
| Copiar el bloque incluye saltos de línea artificiales | Ninguna | — | El botón copiar usa la prop `code` original, no el DOM. |
| Regresión en otros lenguajes | Muy baja | Bajo | Verificación manual de JS, Python, Rust, JSON, diff. |
| Desglose visual en bloques muy largos (1000+ caracteres) | Media | Bajo | El usuario puede hacer scroll horizontal si lo prefiere (`overflow-x-auto` se mantiene). |

---

## ARCHIVOS AFECTADOS

| Archivo | Tipo de cambio | Líneas |
|---------|---------------|--------|
| `src/components/CodeBlock.tsx` | Modificación (clases CSS) | ~2 |

---

## COMANDOS DE VERIFICACIÓN

```bash
# typecheck
npx tsc --noEmit

# build frontend
npm run build
```

Ambos deben pasar sin errores. No hay cambios en `tsconfig.json` ni en dependencias.

---

## ESTADO REAL (repaso 2026-11-22)

- **`src/components/CodeBlock.tsx`** está tal cual lo previsto en §1: `<pre className="… whitespace-pre-wrap">` (l.132) y `break-words` en **las dos** ramas de `<code>` (l.134 y l.136).
- **D-5 se respetó**: el `pre` sin hijo `code` de `Markdown.tsx` (l.101-108) **no** lleva `whitespace-pre-wrap`. Decidido: dejarlo, es el caso de Markdown mal formado.
- El plan dice «verificar si opencode usa el mismo `CodeBlock`»: **verificado**, los cuatro motores pintan bloques con el `CodeBlock` compartido (`src/components/CodeBlock.tsx`), así que el soft-wrap aplica a Pi, opencode, llama y MLX.
- `CodeBlock` es el único sitio de código del chat. El panel de cambios (`DiffPanel`/`ChangesPanel`), el diff de las tarjetas de edición (`editDiff.ts`) y el editor de archivos (CodeMirror) **no** lo usan: no les afecta.
- Falta la **verificación manual** (lista de arriba): montada como **V15** en `docs/pendientes.md` — se hace con el banco temporal `src/DevSoftWrap.tsx` y **captura de la ventana** en los dos temas.
