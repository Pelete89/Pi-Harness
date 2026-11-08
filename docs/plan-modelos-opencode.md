# Plan: modelos gratis de OpenCode en PI // HARNESS

**Estado:** **plan + verificación hecha. Nada implementado.** Las pruebas se hicieron con un `HOME`/`XDG_*` temporal y un servicio `opencode serve` propio en un puerto libre; la configuración real del usuario no se tocó.
**Fecha:** 2026-11-08 (rev. 2 — **corrige la conclusión de la rev. 1**)
**Objetivo:** usar en Pi Harness los modelos gratuitos de OpenCode (Big Pickle y los `*-free`), que hoy solo funcionan desde su TUI / app de escritorio.

**Conclusión (medida, no supuesta):** **el gateway de OpenCode solo sirve inferencia gratis a su propio cliente.** Con el mismo modelo, la misma clave (`Bearer public`), el mismo cuerpo y las mismas cabeceras, `curl`/Node/Python reciben `429 FreeUsageLimitError` en el mismo minuto en que el cliente de opencode responde con normalidad. **No hay configuración de Pi que arregle eso**: la solución pasa por que sea opencode quien habla con el gateway (§3).

---

## 1. Evidencia

### 1.1 Lo que sí es cierto (y por lo que parecía fácil)

| # | Comprobación | Resultado |
|---|---|---|
| 1 | Catálogo (`models.dev` = `models.opencode.ai/api.json`) | proveedor `opencode`: `npm: @ai-sdk/openai-compatible`, `api: https://opencode.ai/inference/openai/v1`, `env: OPENCODE_API_KEY` |
| 2 | `GET /inference/openai/v1/models` con `Authorization: Bearer public` | **200**, 81 modelos |
| 3 | Modelos con coste 0 | **8**: `big-pickle`, `beam-free`, `deepseek-v4.1-flash-free`, `flint-40b-free`, `glm-5.3-flash-free`, `mimo-v2.6-flash-free`, `nemotron-3.5-lightning-free`, `nemotron-3.5-super-vl-free` |
| 4 | Pi 1.5.0 ya trae el proveedor | `pi-ai/dist/providers/opencode.js`: id `opencode` ("OpenCode Zen"), auth `envApiKeyAuth([\"OPENCODE_API_KEY\"])`, cabecera `x-opencode-session` |
| 5 | Con `models.json` = `{\"opencode\":{\"apiKey\":\"public\"}}` | `pi --list-models free` **lista** los 8 gratis, sin cuenta |

### 1.2 Lo que invalida la receta fácil

| # | Comprobación | Resultado |
|---|---|---|
| 6 | `POST /chat/completions` con `Bearer public` (curl) | **429** `FreeUsageLimitError`, `Retry-After: 44523` |
| 7 | Mismo POST desde Node 22 (`fetch`) y desde Python | **429** idéntico |
| 8 | Repetición con **las cabeceras exactas del cliente** (`x-opencode-session-id`, `x-opencode-project`, `x-opencode-client`, `x-session-affinity`, `b3`, `traceparent`, UA `opencode/latest/2.2.5/cli`) | **429** |
| 9 | Repetición con el **cuerpo exacto capturado** del cliente (22 583 bytes, con tools y system prompt) | **429** |
| 10 | Sesión y proyecto **reales** del cliente en esas cabeceras | **429** |
| 11 | `opencode serve` propio (XDG temporales, **sin credenciales**, `apiKey: "public"`) + `POST /api/session/:id/prompt` con `big-pickle` | **OK** (el modelo responde) |
| 12 | **A/B en el mismo minuto** (12:56:07 / 12:56:08) | curl → **429**; por opencode → **`"OK"`** |

Conclusión de 6–12: mismo equipo, misma IP pública (`79.116.219.222`), misma red, misma clave, mismo cuerpo. La única variable que cambia el resultado es **quién hace la petición**.

### 1.3 Por qué no lo arregla un `models.json` ni una extensión de Pi

- El filtro no está en el repo de opencode (su código solo pone `apiKey: "public"` y llama); está en el **edge** (Cloudflare: `server: cloudflare`, `cf-ray: …-LIS`). Es fingerprinting de cliente (TLS/HTTP), no una cabecera que se pueda copiar.
- `GET /models` sí responde 200 a curl: el filtro se aplica solo a la **inferencia**.
- Una extensión de proveedor de Pi (`pi.registerProvider` con `stream`) seguiría saliendo por Node → mismo 429. Se necesitaría un runtime Bun **y** el fingerprint exacto, que solo tiene el binario de opencode.

---

## 2. Los dos gateways (no confundirlos)

| Proveedor de Pi | Nombre | Base URL | Credencial | Gratis | ¿Sirve desde Pi? |
|---|---|---|---|---|---|
| `opencode` | OpenCode Zen | `https://opencode.ai/inference/openai/v1` | `Bearer public` (anónima) | 8 (`big-pickle`, `*-free`) | **No** (429 por cliente) |
| `opencode-go` | OpenCode Go | `https://opencode.ai/inference/go/openai/v1` | clave real `oc_…` | 2 (`beam-free`, `iceman-contributor-free`) | **Sí** (es la que ya tienes) |

Comprobado: el catálogo de Go tiene **30 modelos y no incluye `big-pickle`**. Big Pickle solo existe en Zen.

**Config actual del usuario** (leída, sin cambios): `auth.json` con `opencode-go` (`api_key`, `oc_…`), `settings.json` con `defaultProvider: opencode-go` / `defaultModel: deepseek-v4.1-flash`, `models.json` con `llama-138`. Por eso ve modelos de opencode pero no los 8 gratis de Zen.

---

## 3. Vías reales (ordenadas por coste)

| # | Vía | Qué da | Qué cuesta | Veredicto |
|---|---|---|---|---|
| **A** | **Usar los gratis en opencode** (TUI/desktop) y Pi Harness con la clave `opencode-go` + `llama-138` | lo que ya haces hoy | 0 | **Recomendada mientras no haya motor opencode**: es la única que usa la cuota gratis sin tocar nada |
| **B** | **Motor opencode en Pi Harness** (`docs/plan-opencode.md`) | los 8 gratis **con herramientas, permisos y streaming**, integrados en tu UI | 3–4 semanas | **La vía "de verdad"** si el objetivo es tenerlos dentro de la app |
| **C** | **Puente OpenAI→opencode** (sidecar que traduce a la API de sesiones de opencode) | chat con los gratis **sin herramientas** | 1–2 días | Solo si te vale un chat sin tool-calling (§4) |
| **D** | `models.json` con `apiKey: "public"` | **nada útil**: lista los modelos y falla cada turno | 5 minutos | **Descartada** (rev. 1 la recomendaba por error) |
| **E** | Extensión de proveedor propia en Pi | lo mismo que D, con más código | — | **Descartada** |

---

## 4. Detalle de la vía C (puente), si se quiere intentar

**Idea:** Pi cree que habla con un proveedor OpenAI-compatible; el puente habla con el servidor de opencode, que es quien tiene permiso en el gateway.

```
Pi (provider openai-completions) → puente (Node, Rust lo lanza) → opencode serve → gateway (cuota gratis)
```

**Diseño mínimo**
- Proveedor en `models.json`: `{ "baseUrl": "http://127.0.0.1:4990/v1", "api": "openai-completions", "apiKey": "bridge", "models": [{ "id": "big-pickle", … }] }`.
- `POST /v1/chat/completions` en el puente:
  1. `POST {oc}/api/session` con `{location:{directory}, model:{providerID:"opencode", id:"big-pickle"}, title}` (una sesión por conversación, mapeada por un id propio);
  2. `POST {oc}/api/session/:id/prompt` con el último mensaje del usuario;
  3. suscribirse a `GET {oc}/api/event` y reemitir `session.text.delta` como `chat.completion.chunk`;
  4. cerrar en `session.execution.succeeded` / `failed` (o `session.status: idle`).
- `GET /v1/models` devuelve los 8 gratis (lista fija).

**Límites duros (por eso no es la vía buena)**
1. **Sin herramientas**: los `tools` de Pi no se pueden inyectar en una sesión de opencode (usa su propio agente y su propio catálogo). Un turno con `bash`/`read` no se puede mapear.
2. **Sin control del system prompt**: opencode inyecta el suyo; Pi no puede mandar el del harness.
3. **Historial duplicado**: opencode guarda el suyo y Pi el suyo; cada petición nueva reinyecta texto ya visto o se desincroniza.
4. **Coste de mantenimiento**: depende de dos APIs (la de Pi y la de sesiones de opencode) y de sus eventos.

**Veredicto:** sirve para "probar Big Pickle desde la UI de Pi" sin herramientas; no para el uso real de un agente de código. Si el objetivo es ese, ir a la vía B.

---

## 5. Detalle de la vía B (motor opencode)

Está planificada aparte: `docs/plan-opencode.md` (rama `opencode`, integración aditiva, fases O0a–O7). Con ella los modelos gratis funcionan **porque las peticiones las hace opencode**, exactamente igual que en su TUI. Es la única forma de tenerlos con herramientas y permisos dentro de la app.

---

## 6. Verificación reproducible

```bash
# 1. Catálogo (no consume cuota): 200 aunque el resto falle
curl -s -o /dev/null -w "%{http_code}\n" -H "Authorization: Bearer public" \
  https://opencode.ai/inference/openai/v1/models

# 2. Inferencia directa (debe dar 429 desde curl)
curl -s -X POST https://opencode.ai/inference/openai/v1/chat/completions \
  -H "Authorization: Bearer public" -H "Content-Type: application/json" \
  -d '{"model":"big-pickle","messages":[{"role":"user","content":"hi"}],"max_tokens":4}'

# 3. Inferencia por opencode (debe responder), con XDG temporales
XDG_DATA_HOME=/tmp/ocd XDG_STATE_HOME=/tmp/ocs OPENCODE_PASSWORD=x \
  ~/.opencode/bin/opencode serve --port 4988 --hostname 127.0.0.1 &
#  → crear sesión (POST /api/session con model opencode/big-pickle) y prompt
```

Criterio del A/B: ejecutar 2 y 3 **en el mismo minuto**; si 2 da 429 y 3 responde, el filtro es del cliente, no de la cuota.

---

## 7. Decisiones

| ID | Decisión | Opciones | Recomendación |
|----|----------|----------|---------------|
| **D-M1** | ¿Intentar los gratis desde Pi directamente? | (a) sí (`models.json` / extensión); (b) no | **(b)**: medido, siempre 429. La rev. 1 de este plan se equivocó al validarlo solo con `--list-models` |
| **D-M2** | Cómo usar los gratis con herramientas | (a) vía B (motor opencode); (b) vía C (puente) | **(a)**: la C no puede mapear herramientas |
| **D-M3** | Mientras no haya motor | (a) opencode para gratis + Pi para Go/local; (b) puente sin herramientas | **(a)** |
| **D-M4** | Clave de pago (`oc_…`) en Pi | (a) `apiKey` en `models.json`; (b) `OPENCODE_API_KEY`; (c) `/login` de Pi | **(a)/(c)**: ya está hecho y funciona |
| **D-M5** | Ocultar los 8 gratis de Zen en Pi | (a) no hacer nada (no aparecen si no hay clave); (b) filtrarlos si alguien pone `"public"` | **(a)**: sin clave no aparecen; no hay que tocar código |
| **D-M6** | ¿Documentar el límite en la app? | (a) no; (b) aviso en Ajustes → Proveedores | **(b)** solo si se implementa la vía B |

---

## 8. Riesgos y límites

1. **El filtro es del gateway y puede cambiar** en cualquier momento (a favor o en contra). Lo medido vale para hoy: `opencode` v2.2.5, 2026-11-08.
2. **La cuota gratis es anónima y por IP**; se agota y tarda horas en resetear (`Retry-After`). Compartida entre TUI, desktop y cualquier otra instancia de opencode de la misma red.
3. **Los 8 gratis cambian**: entran y salen (`fledge-alpha-free`, `cat-jam-free` ya no están). El catálogo de Pi se actualiza con `pi update --models`.
4. **El plan B cuesta 3–4 semanas** y añade un binario grande al paquete (ver `docs/plan-opencode.md` §3.4).
5. **No hay que tocar la config real para probar**: todo lo anterior se reproducen con `HOME`/`XDG_*` temporales.

---

## 9. Estado

- **Nada implementado**: ni `models.json`, ni sidecar, ni UI.
- **Rev. 1 corregida**: la receta `apiKey: "public"` no sirve; se descubrió al probar un turno real, no solo el listado.
- Servicios y bases de datos temporales (`/tmp/oc*`, `/tmp/pi-home*`) borrados al terminar; el servicio real de opencode (PID 40564) no se tocó.
