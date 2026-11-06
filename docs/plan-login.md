# Plan: `/login` en Ajustes (proveedores y credenciales)

**Estado:** H1 implementado (L1+L2, más el código de L3/L4 sin probar con cuentas reales). Ver §0.
**Fecha:** 2026-11-06
**Origen:** investigación sobre el comando `/login` del CLI de Pi
(`@earendil-works/pi-coding-agent@1.5.0` + `@earendil-works/pi-ai`) y sobre cómo
exponerlo en la app.
**Ámbito previsto:** `src/backend/piBridge.ts` (protocolo del sidecar),
`src/App.tsx`, `src/components/SettingsDialog.tsx` (pestaña nueva), componentes
nuevos de login, `src/lib/pi.ts`, `src/types.ts`. **Rust: sin cambios
funcionales** (se reutiliza `pi_open_url`; `pi_auth_answer` es un envoltorio más).

> **Revisión 2:** corrige hechos comprobados contra el SDK instalado (§3, §4, §5),
> sustituye criterios de aceptación que no se pueden cumplir (§9), añade las
> decisiones **D-L10…D-L16** (§10) y los riesgos nuevos (§11). La lista completa de
> cambios está en §16.

---

## 0. Estado de implementación (2026-11-06)

**H1 (L1 + L2) implementado y verificado contra el sidecar.** También está escrito
el código de **L3 y L4** (OAuth con URL, `manual_code`, device code): comparte el
mismo canal de prompts y eventos, así que no se dejó para después. Lo que falta es
**probarlo con cuentas reales** (no hay cuentas de suscripción en esta máquina).

| Pieza | Estado |
|---|---|
| Protocolo `auth_*` del sidecar + guardas | hecho |
| `pi_auth_list` (oneshot) y `pi_auth_login/answer/cancel/logout` (fire-and-forget) | hecho |
| Pestaña **Proveedores** (42, filtro, estado real, conectar/desconectar) | hecho |
| Diálogo de login (`secret`, `text`, `select`, `manual_code`, `auth_url`, `device_code`, `info`, `progress`) | hecho, sin probar con cuentas reales |
| Compositor desactivado y Ajustes bloqueado durante un login | hecho |
| Recarga de modelos/thinking y `model_changed` | hecho |
| Comprobar la clave **antes de guardarla** (D-L10 b, revisado) | hecho: `auth_check_key` → `auth_key_checked`; si falla, no se escribe nada |
| Los 4 proveedores conversacionales con cuenta real | **sin probar** |

**Decisiones tomadas** (las recomendadas de §10): D-L1…D-L9 como estaban;
**D-L10 (a) + (b), revisado en la revisión 3**: guardar **no** valida por sí solo,
pero el botón principal de un prompt `secret` es **PROBAR Y GUARDAR**: hace una
petición mínima (`maxTokens: 1`, timeout 30 s) **con la clave candidata** y solo
la guarda si el proveedor responde. Si falla, la pregunta sigue abierta para
corregirla y queda la salida explícita «Guardar sin probar». No hay botón de
probar credenciales ya guardadas (se eliminó: no tiene sentido comprobar algo
que ya está guardado). **D-L11 (a)**
(`agentName` por defecto), **D-L12 (c)** (logout del modelo activo bloqueado),
**D-L13 (b)+(i)** (esperar el refresco ≤ 15 s y tabla de defaults copiada con
comentario de versión), **D-L14 (a)** (operaciones rechazadas durante el login),
**D-L15 (a)** (`loadModels()`/`loadThinking()` por invoke) y **D-L16 (b)** (hook
`useAuthFlow`; `AGENTS.md` actualizado con la excepción).

**Verificación hecha:** `npx tsc --noEmit`, `npm run build`, `cargo check`,
`npm run build-sidecar` y arranque real de la app (el invoke `pi_auth_list`
llega al sidecar y devuelve los 42 proveedores). Además, un driver Node con
`HOME` temporal comprobó 21 casos: catálogo, login de API key (escribe
`auth.json`), estado `stored`, cancelación sin escribir, `openai-codex` sin API
key, logout del modelo activo bloqueado, segundo login rechazado, `new_session`
bloqueado, `auth_answer`/`auth_cancel` con ids ajenos ignorados y ausencia de la
clave en stdout/stderr. **Pendiente:** guion manual de §13 con la UI y capturas.

**Trampa encontrada al implementar:** `auth_answer` no debe borrar el prompt del
mapa antes de resolverlo; el borrado lo hace `settle()` (`pendingPrompts.delete`),
si no la promesa del prompt no se resuelve y el login se queda colgado. Y
`auth_list` necesita un `await getAvailable()` previo para que
`getProviderAuthStatus` no diga «sin configurar» cuando la instantánea de
disponibilidad aún está vacía.

**Trampas de comprobar la clave antes de guardar (revisión 3):**

1. `completeSimple()` **no rechaza** en errores del proveedor: devuelve un
   `AssistantMessage` con `stopReason: "error"` y `errorMessage`. Hay que mirar el
   resultado; si no, una clave inválida (401) se da por buena.
2. Hay que pasar `sessionId: session.sessionId` en las opciones: `opencode-go`
   enruta por sesión (`x-opencode-session`) y sin él responde 400
   `MissingSessionID`.
3. `getAvailable(providerId)` **no actualiza la instantánea** de disponibilidad
   (solo el `getAvailable()` completo), y `getProviderAuthStatus` sale de ella:
   hay que hacer el pase completo antes de leer el estado, o una credencial
   guardada parecerá no configurada.
4. `stopReason: "length"` con `maxTokens: 1` es **éxito** (la respuesta se cortó
   porque pedimos un token). Solo `error`/`aborted` son fallo.
5. La comprobación **no puede usar `setRuntimeApiKey`**: el `login` en curso ya
   tiene la cola de credenciales del proveedor ocupada esperando la respuesta al
   prompt, y `setRuntimeApiKey` también se encola en ella → **interbloqueo**. Se
   usa el override `apiKey` de la propia petición (`completeSimple(..., { apiKey })`):
   no toca `auth.json`, no toca la cola y no requiere credencial previa.
6. El modelo sale de `rt.getModels(provider)` (catálogo en caché, sin red ni
   credenciales), no de `getAvailable()`, que depende de que el proveedor esté
   configurado.
7. `canCheckKey` viaja en `auth_started`: es `false` para los 4 conversacionales
   (`amazon-bedrock`, `google-vertex`, `cloudflare-workers-ai`,
   `cloudflare-ai-gateway`), porque necesitan más datos del mismo flujo
   (p. ej. el account ID de Cloudflare y su URL). La UI en esos casos guarda sin
   comprobar y lo dice.
8. Si el proveedor repite la clave **enmascarada** en su error (`****T-99`), no
   se puede redactar (no conocemos el sufijo); el valor completo nunca aparece
   (se añade a `activeLogin.secrets` para `redact`).
9. `auth.json` lo crea el *credential store* vacío (`{}`) al arrancar: «no se
   guardó nada» se comprueba por ausencia de la entrada del proveedor, no por la
   ausencia del fichero.

---

## 1. Objetivo

Poder conectar y desconectar proveedores de modelos desde **Ajustes → Proveedores**,
con los mismos flujos que el CLI de Pi (`/login`, `/logout`): inicio de sesión por
OAuth (suscripciones) y guardado de API keys, con las credenciales en el mismo
`auth.json` que usa el CLI.

No es una función «de imitación»: el SDK expone la orquestación completa; lo que
falta es el **puente bidireccional** (los flujos hacen preguntas) y la UI.

**Hitos:**

- **H1 = L1 + L2**: catálogo, estado, logout y API keys. Ya cubre 41 de 42 proveedores
  y es verificable con claves de prueba. Es el entregable de valor.
- **H2 = L3 + L4**: OAuth y device code. Depende de cuentas de suscripción reales;
  se planifica solo tras revisar H1 (ver D-L5).

---

## 2. Qué ofrece el core (API real, verificada en la versión instalada)

### 2.1 Punto de entrada

```ts
// node_modules/@earendil-works/pi-ai/dist/models.d.ts:182
login(providerId: string, type: "api_key" | "oauth",
      interaction: AuthInteraction, options?: LoginOptions): Promise<Credential>;
logout(providerId: string, options?: AuthOperationOptions): Promise<void>;
```

`ModelRuntime` es lo que ya hay en `session.modelRuntime` (de ahí salen los modelos
del sidebar), así que **el login se ejecuta dentro de nuestro sidecar** sin
instanciar nada nuevo. Métodos útiles:

| Método | Para qué |
|---|---|
| `login(id, type, interaction, options)` | ejecuta el flujo, **persiste** la credencial y sincroniza el catálogo local (sin red). Puede lanzar `CredentialSynchronizationError`: en ese caso **la credencial sí quedó guardada** |
| `logout(id)` | borra la credencial guardada. Mismo `CredentialSynchronizationError` posible |
| `listCredentials()` | `{ providerId, type }[]` → quién tiene credencial |
| `getProviders()` | catálogo de proveedores con su `auth` (qué métodos admite) |
| `getProviderAuthStatus(id)` | `AuthStatus` síncrono: `{ configured, source?, label? }` (ver §5) |
| `hasConfiguredAuth(id)` | booleano síncrono: ¿hay algún método de acceso configurado? |
| `isUsingOAuth(id)` / `isUsingSubscription(id)` | distintivos de la UI |
| `checkAuth(id)` | comprueba **presencia** de credenciales, **no** su validez |
| `getAvailable()` / `getAvailableSnapshot()` | modelos usables (solo proveedores con credenciales) |
| `refresh({ providers, signal, allowNetwork?, force? })` | recarga catálogos. El CLI lo llama con `providers` y `signal` |

`CredentialSynchronizationError` se exporta desde el índice del paquete
(`dist/index.d.ts:15`).

### 2.2 Contrato de interacción

```ts
// pi-ai/dist/auth/types.d.ts
interface AuthInteraction {
  signal?: AbortSignal;            // cancela el flujo completo
  prompt(prompt: AuthPrompt): Promise<string>;
  notify(event: AuthEvent): void;
}
```

**Prompts** (`prompt()` resuelve a string; en `select`, el `id` de la opción):

| `type` | Campos | Ejemplo real | UI |
|---|---|---|---|
| `secret` | `message`, `placeholder?` | `"Enter Anthropic API key"` (`dist/auth/helpers.js:12`) | input enmascarado |
| `text` | `message`, `placeholder?` | datos sueltos (p. ej. cuenta de Cloudflare) | input normal |
| `select` | `message`, `options[{id,label,description?}]` | Anthropic: *Browser login (default)* / *Copy code login (headless)* (`dist/auth/oauth/anthropic.js:240-241`) | lista de opciones |
| `manual_code` | `message`, `placeholder?` | pegar URL final cuando no hay callback | input + botón pegar |

Cada prompt puede traer `signal`: **el propio flujo puede abortarlo** cuando el
callback del navegador gana la carrera (`waitForCallbackOrManualInput`). La UI debe
permitir que un prompt desaparezca solo. Un prompt puede llegar **ya abortado**:
hay que comprobarlo antes de registrarlo (ver §7).

**Eventos** (`notify()`, no bloquean):

| `type` | Campos | Qué hace la UI |
|---|---|---|
| `auth_url` | `url`, `instructions?` | **abrir navegador** (`pi_open_url`) + URL copiable + instrucciones |
| `device_code` | `userCode`, `verificationUri`, `intervalSeconds?`, `expiresInSeconds?`, `openBrowserOnConfirm?`, `copyCodeOnConfirm?` | tarjeta con el código, copiar, abrir URL, «esperando…» |
| `info` | `message`, `links[]` | aviso con enlaces (también se usa para avisos no fatales, p. ej. catálogo no actualizado) |
| `progress` | `message` | línea de estado / spinner |

**Opciones de login** (`LoginOptions`): `getDeviceId()` y `agentName`. El CLI pasa
`getDeviceId: () => settingsManager.getOrCreateDeviceId()`; conviene hacer lo mismo
(D-L9). `agentName` **cambia la identidad que se envía al proveedor** (ver D-L11).

### 2.3 Definición de cada proveedor

```ts
interface ProviderAuth { apiKey?: ApiKeyAuth; oauth?: OAuthAuth }
interface ApiKeyAuth { name; login?(interaction): Promise<ApiKeyCredential>; check?; resolve }
interface OAuthAuth  { name; isSubscription?; loginLabel?; login(interaction, options?); refresh(); toAuth() }
```

`ApiKeyAuth.login` presente = se puede pedir la clave desde la UI; ausente =
solo credenciales de ambiente (ningún proveedor actual está en ese caso).

**`login` no valida la clave.** `envApiKeyAuth.login` (`pi-ai/dist/auth/helpers.js:7`)
pide el secreto y devuelve `{ type: "api_key", key }`. No hace ninguna petición al
proveedor. Un error de clave solo aparece en la primera petición del modelo.

---

## 3. Inventario de proveedores (medido con la versión instalada)

Medido instanciando `ModelRuntime.create({ authPath: <tmp>, modelsPath: null,
refreshOnCreate: false, allowModelNetwork: false })` y leyendo `getProviders()`.
**42 proveedores**: **41 admiten API key**, **9 admiten OAuth**.

| `providerId` | Nombre OAuth | Suscripción | API key |
|---|---|---|---|
| `anthropic` | Anthropic (Claude Pro/Max) | sí | sí |
| `openai` | OpenAI (ChatGPT subscription) | sí | sí |
| `openai-codex` | OpenAI Codex (legacy) | sí | **no (solo OAuth)** |
| `github-copilot` | GitHub Copilot | sí | sí |
| `xai` | xAI (Grok/X subscription) | sí | sí |
| `kimi-coding` | Kimi For Coding | sí | sí |
| `meta` | Meta (Muse subscription) | sí | sí |
| `openrouter` | OpenRouter OAuth | no (API OAuth) | sí |
| `radius` | Radius | no | sí |

Resto (solo API key, 33 proveedores): `amazon-bedrock`, `ant-ling`, `azure`,
`baseten`, `cerebras`, `cloudflare-ai-gateway`, `cloudflare-workers-ai`, `deepseek`,
`fireworks`, `google`, `google-vertex`, `groq`, `huggingface`, `minimax`,
`minimax-cn`, `mistral`, `moonshotai`, `moonshotai-cn`, `nvidia`, `opencode`,
`opencode-go`, `qwen-token-plan`, `qwen-token-plan-cn`,
`qwen-token-plan-individual`, `together`, `typesafe`, `vercel-ai-gateway`, `xiaomi`,
`xiaomi-token-plan-ams`, `xiaomi-token-plan-cn`, `xiaomi-token-plan-sgp`, `zai`,
`zai-coding-cn`.

> `opencode-go` (el proveedor que usa hoy la app) resuelve por `OPENCODE_API_KEY`
> o credencial guardada; por eso sus modelos aparecen sin haber hecho login.

### 3.1 Forma del diálogo de API key (medida)

Medido invocando `apiKey.login` con un `interaction` de prueba que responde con un
valor ficticio y corta a los 5 pasos:

| Grupo | Nº | Prompts | Proveedores |
|---|---|---|---|
| Un solo `secret` | **37** | `secret` | el resto de API key |
| Conversacional | 4 | `select`+`secret` · `secret`+`text` · `secret`+`text`+`text` | `amazon-bedrock`, `google-vertex`, `cloudflare-workers-ai`, `cloudflare-ai-gateway` |
| Sin API key | 1 | — | `openai-codex` |

> El número de prompts puede variar según la opción elegida en `select`
> (las respuestas eran ficticias). La aceptación de los 4 conversacionales exige
> cuenta real.

---

## 4. Cómo se comportan los flujos (lo que condiciona el diseño)

1. **Servidor de callback loopback en el proceso Node** (el sidecar), nunca en la
   webview. Cada proveedor tiene su política de puertos:
   - **Anthropic** `127.0.0.1:53692/callback`: si falla, puerto 0 (aleatorio); si
     también falla, se continúa con pegar la URL (`anthropic.js:127-129`).
   - **OpenAI** (`openai-chatgpt.js:20`, `openai-codex.js:281`) `:1455/auth/callback`:
     si el puerto está ocupado, **solo** se puede pegar la URL
     (comentario en `openai-codex.js:277`). No hay puerto libre.
   - **Radius** `:1456` (`radius.js:17`). Comportamiento ante puerto ocupado: no verificado.

   La app **no elige puertos**; el flujo se encarga y cae a `manual_code`.
2. **El flujo no abre el navegador**: solo emite `auth_url`. El CLI lo abre en su
   capa de UI (`login-dialog.js`, `showAuth` → `openBrowser`). En nuestra app eso es
   `pi_open_url` desde el frontend.
3. **Device code** (Copilot, xAI, Meta, Kimi, OpenAI/Codex en algunos casos): emite
   `device_code` y después hace *polling* interno; el usuario solo tiene que
   autorizar en el navegador.
4. **Selección previa de método**: `handleLoginCommand` decide entre OAuth y API key
   según lo que admita el proveedor (`interactive-mode.js`,
   `getLoginProviderOptions` ~4893 / `showLoginAuthTypeSelector` ~4980). Si un
   proveedor ofrece los dos, hay que preguntar; si solo uno, ir directo.
5. **Refresco del catálogo tras login** (corregido en la revisión 2):
   - El CLI llama a `refresh({providers:[id], signal})` con `void` (sin esperar) y
     **timeout de 15 s** (`interactive-mode.js` ~5190-5210).
   - Si el catálogo actual **no tiene modelo por defecto** del proveedor, el CLI
     **espera** a ese refresco antes de elegir modelo (`deferSelection`). Motivo que
     da el propio CLI: «Dynamic catalogs may be empty until the first authenticated
     network refresh».
   - `login()` ya sincroniza el proveedor en local (`model-runtime.js:404-420`,
     `models.refresh({ allowNetwork: false, providers })` + disponibilidad). Lo que
     aporta el paso de red es el catálogo dinámico.
6. **El login no valida la clave** (nuevo). Ver §2.3. Por tanto cualquier criterio
   «clave incorrecta → error» exige una decisión explícita (D-L10).
7. **Modelo por defecto del proveedor**: la tabla `defaultModelPerProvider` vive en
   `dist/core/model-resolver.js:10` y **no** se reexporta desde el índice del
   paquete. El `exports` de `package.json` solo permite `.` y `./rpc-entry`, así que
   el sidecar no puede importarla (D-L13).

---

## 5. Dónde viven las credenciales

- Fichero **`~/.pi/agent/auth.json`** (`getAuthPath()` en `dist/config.d.ts:122`),
  formato `{ "<providerId>": Credential }` con `type: "api_key" | "oauth"`.
- Escrituras con **lock de fichero** entre procesos (`FileAuthStorageBackend`): la
  app y el CLI pueden escribir sin pisarse.
- **Consecuencia buena**: lo que se conecte en la app aparece en `pi` y viceversa.
- `setRuntimeApiKey()` **no persiste** (capa en memoria: `runtime-credentials.d.ts`).
  Para guardar una API key hay que pasar por `login(..., "api_key", interaction)`.
- `logout()` solo borra la **credencial guardada**: no desactiva variables de entorno
  ni `models.json`, ni revoca el token en el proveedor. Tras un logout, el proveedor
  puede seguir configurado (ver tabla).

**Fuentes de `AuthStatus.source`** (todas las que tiene el tipo; antes solo se
contemplaban dos):

| `source` | Significado | Cómo lo pinta la UI |
|---|---|---|
| `stored` | credencial en `auth.json` | ● con **Desconectar** |
| `environment` | variable de entorno (p. ej. `OPENCODE_API_KEY`) | ◐ sin Desconectar |
| `runtime` | `setRuntimeApiKey`, solo en memoria | ◐ «sesión», sin Desconectar (no se persiste) |
| `models_json_key` / `models_json_command` | clave en `models.json` | ◐ sin Desconectar (editar `models.json` está fuera de alcance) |
| `fallback` | proveedor de extensión con `apiKey` | ◐ |
| `configured: false` | nada | ○ |

---

## 6. Diseño del protocolo del sidecar

Los flujos son conversaciones largas (minutos), así que **no** encajan en el patrón
actual de `oneshot` por comando. Se añaden mensajes con identificador propio; el
resto del protocolo queda igual.

Hay **dos identificadores** y no se mezclan:

- `authId`: un inicio de sesión. Solo hay uno activo a la vez.
- `promptId`: una pregunta dentro de ese inicio de sesión.

### 6.1 Mensajes UI → sidecar

| Mensaje | Payload | Notas |
|---|---|---|
| `auth_list` | — | → `auth_providers` |
| `auth_login` | `{ provider, authType: "oauth"\|"api_key" }` | → `auth_rejected` o `auth_started` … `auth_done` |
| `auth_answer` | `{ authId, promptId, value }` | ambos ids deben casar con un prompt vivo; si no, se ignora |
| `auth_cancel` | `{ authId }` | aborta el flujo; `auth_done{cancelled:true}`. `authId` es **opcional** (solo hay un login activo): sin él se cancela el que haya. La ✕ y `Esc` lo envían sin `authId`, y el sidecar lo ignoraba al comparar con `NaN` (bug corregido) |
| `auth_logout` | `{ provider }` | → `auth_logged_out` o `auth_rejected` |
| `auth_check_key` | `{ authId, promptId, provider, key }` | **D-L10 (b)**: comprueba la clave **antes de guardarla** (petición mínima con `apiKey` como override); no escribe en `auth.json` |

### 6.2 Mensajes sidecar → UI

| Mensaje | Payload | Notas |
|---|---|---|
| `auth_providers` | `providers[{ id, name, oauth?:{name,subscription,loginLabel?}, apiKey?:{name}, status:{configured,source?,label?}, credentialType? }]` | una sola llamada para pintar la lista |
| `auth_started` | `{ authId, provider, providerName, authType }` | abre el diálogo |
| `auth_rejected` | `{ provider, error }` | guardas previas al flujo: **no** hay `authId` ni diálogo |
| `auth_prompt` | `{ authId, promptId, provider, kind: "text"\|"secret"\|"select"\|"manual_code", message, placeholder?, options? }` | la UI responde con `auth_answer` |
| `auth_prompt_closed` | `{ authId, promptId }` | el prompt se cerró solo (`prompt.signal` o cancelación); la UI lo cierra |
| `auth_event` | `{ authId, provider, event: { type, … } }` | `auth_url` / `device_code` / `info` / `progress` |
| `auth_done` | `{ authId, provider, ok, cancelled?, saved?, error?, credentialType?, status? }` | **nunca** usar `error` para esto |
| `auth_logged_out` | `{ provider, status }` | tras `logout`; `status` es el estado real después (puede seguir configurado por entorno) |
| `auth_key_checked` | `{ authId, promptId, provider, ok, error?, model?, latencyMs? }` | resultado de `auth_check_key`; si `ok`, la UI envía `auth_answer` y se guarda |

Campos de `auth_done`:

- `cancelled: true` → cierre voluntario. **No** se muestra como error ni se compara
  con texto.
- `saved: true` con `ok: false` → la credencial **se guardó**, pero el catálogo no
  se pudo sincronizar (`CredentialSynchronizationError`). La UI lo dice así y no
  pide volver a introducir la clave.

### 6.3 Guardas del puente (importantes)

1. **No emitir `error` para fallos de auth.** `take_pending` (`lib.rs:297-317`)
   entrega cualquier `error` al comando pendiente más antiguo (`pending_ready`,
   luego modelo, lista de modelos…). Un login fallido robaría el `oneshot` de otro
   comando. El `catch` genérico del `switch` del sidecar (`piBridge.ts`) emite
   `error`, así que **el código de auth captura sus propios errores** y responde con
   `auth_rejected` o `auth_done`.
2. **Ids propios**: `authId` y `promptId` con un contador monótono compartido.
   `auth_answer` valida que el `promptId` pertenezca al `authId` indicado; si no, se
   ignora sin registrar el valor.
3. **Redacción de secretos**:
   - `auth_answer.value` nunca se registra en el sidecar ni en Rust.
   - Si la respuesta a un prompt `secret` aparece en un mensaje de error (algunos
     proveedores lo repiten), se sustituye por `•••` **antes** de emitir `auth_done`.
   - `pi_auth_answer` (Rust) sigue el patrón de `pi_send_prompt`: registrar solo la
     longitud, nunca el valor (`lib.rs:409`). `send_line` no loguea stdin hoy;
     mantenerlo así.
4. **Agente ocupado**: rechazar `auth_login` y `auth_logout` si `busy`
   (`auth_rejected`), mismo criterio que `set_model` / `set_thinking`.
5. **Login activo = sesión congelada** (D-L14). Mientras haya un `authId` activo, se
   rechazan `prompt`, `set_model`, `set_thinking`, `new_session`, `open_session` y
   `pi_init`. La UI deshabilita el compositor con un motivo visible. Así el modelo y
   el runtime capturados al empezar siguen siendo los correctos.
6. **Runtime capturado**: el login usa `session.modelRuntime` y
   `session.settingsManager` leídos **al empezar**. Nunca leer la variable global
   `session` tras un `await`.
7. **Cierre**: `shutdown` y el cierre de stdin cancelan el login activo
   (`activeLogin.controller.abort()`). Si no, `maybeExit()` esperaría a
   `inFlight === 0` con el login colgado.
8. **Coherencia de sesión**: el login no toca el transcript; solo cambia credenciales,
   catálogo y, si hace falta, el modelo de la sesión (D-L6).

---

## 7. Diseño del sidecar (`src/backend/piBridge.ts`)

Los comandos se procesan en un IIFE por línea sin `await` en el lector de stdin
(`piBridge.ts` ~340-345). Por eso un `auth_login` que dura minutos **no bloquea** los
`auth_answer` que llegan después. Eso es lo que hace viable el diseño.

> Pseudocódigo: los `case` van dentro del `switch` existente. `return` equivale a
> `break` en el IIFE.

Estado añadido:

```ts
let authSeq = 0;                                   // authId y promptId comparten contador
type PendingPrompt = { authId: number; kind: string;
                       resolve: (v: string) => void; reject: (e: Error) => void };
const pendingPrompts = new Map<number, PendingPrompt>();     // clave: promptId
let activeLogin: { authId: number; provider: string;
                   controller: AbortController; secrets: string[] } | null = null;
```

Puente de interacción:

```ts
function authInteraction(login: NonNullable<typeof activeLogin>): AuthInteraction {
  return {
    signal: login.controller.signal,
    prompt(p) {
      if (login.controller.signal.aborted) return Promise.reject(new Error("Inicio de sesión cancelado"));
      if (p.signal?.aborted) return Promise.reject(new Error("Paso cancelado"));   // addEventListener NO dispara si ya estaba abortada
      const promptId = ++authSeq;
      return new Promise<string>((resolve, reject) => {
        const close = (reason: string) => {
          if (pendingPrompts.delete(promptId)) {
            out({ type: "auth_prompt_closed", authId: login.authId, promptId });
            reject(new Error(reason));
          }
        };
        pendingPrompts.set(promptId, { authId: login.authId, kind: p.type, resolve, reject });
        out({ type: "auth_prompt", authId: login.authId, promptId, provider: login.provider,
              kind: p.type, message: p.message,
              placeholder: "placeholder" in p ? p.placeholder : undefined,
              options: p.type === "select"
                ? p.options.map(o => ({ id: o.id, label: o.label, description: o.description })) : undefined });
        p.signal?.addEventListener("abort", () => close("Paso cancelado"), { once: true });
        // Cancelar el flujo rechaza sus prompts vivos (en la implementación, quitar este listener al resolver).
        login.controller.signal.addEventListener("abort", () => close("Inicio de sesión cancelado"), { once: true });
      });
    },
    notify(event) {
      out({ type: "auth_event", authId: login.authId, provider: login.provider, event });
    },
  };
}
```

**`auth_login`:**

```ts
const provider = String(cmd.provider);
const authType = cmd.authType === "oauth" ? "oauth" : "api_key";
const rejected = (error: string) => out({ type: "auth_rejected", provider, error });

if (!session) return rejected("La sesión todavía no está lista.");
if (busy) return rejected("No se puede iniciar sesión mientras el agente está ocupado.");
if (activeLogin) return rejected("Ya hay un inicio de sesión en curso.");

const s = session;                                 // capturados al empezar (guarda 6)
const runtime = s.modelRuntime;
const settings = s.settingsManager;
const info = runtime.getProvider(provider);
const supported = authType === "oauth" ? !!info?.auth?.oauth : !!info?.auth?.apiKey?.login;
if (!info || !supported) return rejected("Este proveedor no admite ese método de acceso.");

const login = { authId: ++authSeq, provider, controller: new AbortController(), secrets: [] as string[] };
activeLogin = login;
out({ type: "auth_started", authId: login.authId, provider, providerName: info.name, authType });

try {
  const cred = await runtime.login(provider, authType, authInteraction(login), {
    getDeviceId: () => settings.getOrCreateDeviceId(),   // D-L9
    // agentName: omitido por defecto (D-L11)
  });

  // D-L13 (b): esperar el catálogo, máx. 15 s, cancelable.
  const r = await runtime.refresh({ providers: [provider],
    signal: AbortSignal.any([login.controller.signal, AbortSignal.timeout(15_000)]) });
  if (r.aborted || r.errors.has(provider))
    out({ type: "auth_event", authId: login.authId, provider,
          event: { type: "info", message: "No se pudo actualizar el catálogo; se usan modelos en caché." } });

  await chooseModel(s, runtime, provider);           // D-L6 / D-L12 / D-L13
  out({ type: "auth_done", authId: login.authId, provider, ok: true,
        credentialType: cred.type, status: runtime.getProviderAuthStatus(provider) });
} catch (err) {
  const msg = redact(String((err as Error)?.message ?? err), login.secrets);
  if (login.controller.signal.aborted)
    out({ type: "auth_done", authId: login.authId, provider, ok: false, cancelled: true });
  else if (err instanceof CredentialSynchronizationError)
    out({ type: "auth_done", authId: login.authId, provider, ok: false, saved: true, error: msg });
  else
    out({ type: "auth_done", authId: login.authId, provider, ok: false, error: msg });
} finally {
  activeLogin = null;
  for (const [id, p] of pendingPrompts) if (p.authId === login.authId) pendingPrompts.delete(id);
}
```

Lo que hace `chooseModel` (D-L6 b, D-L12, D-L13):

```ts
async function chooseModel(s: AgentSession, runtime: ModelRuntime, provider: string) {
  const cur = s.model;
  const usable = runtime.getAvailableSnapshot();
  if (cur && usable.some(m => m.provider === cur.provider && m.id === cur.id)) return; // conservar si sigue disponible
  const candidates = usable.filter(m => m.provider === provider);
  const pick = candidates.find(m => m.id === DEFAULT_MODEL[provider]) ?? candidates[0];
  if (!pick) {
    out({ type: "auth_event", authId: ..., provider,
          event: { type: "info", message: "Sin modelos disponibles para este proveedor." } });
    return;
  }
  await s.setModel(pick);                          // solo la sesión (D-L6): no toca los defaults
  out({ type: "model_changed", provider: pick.provider, id: pick.id, thinkingLevel: s.thinkingLevel });
}
```

`DEFAULT_MODEL` es una **copia** de `defaultModelPerProvider` (D-L13), con el
comentario «copiado de pi-coding-agent 1.5.0, `dist/core/model-resolver.js:10`».

**`auth_answer`** (sin registrar `value`):

```ts
const pid = Number(cmd.promptId), aid = Number(cmd.authId);
const p = pendingPrompts.get(pid);
if (!p || p.authId !== aid) break;                 // cerrado o de otro flujo: ignorar
pendingPrompts.delete(pid);
const value = String(cmd.value ?? "");
if (p.kind === "secret" && value) activeLogin?.secrets.push(value);   // para redactar errores
p.resolve(value);
```

**`auth_cancel`:**

```ts
if (activeLogin && activeLogin.authId === Number(cmd.authId)) activeLogin.controller.abort();
```

**`auth_list`:**

```ts
if (!session) throw new Error("La sesión todavía no está lista.");   // no emite error: ver guarda 1
const rt = session.modelRuntime;
const creds = new Map((await rt.listCredentials()).map(c => [c.providerId, c.type]));
out({ type: "auth_providers", providers: rt.getProviders().map(p => ({
  id: p.id, name: p.name,
  oauth: p.auth?.oauth ? { name: p.auth.oauth.name, subscription: rt.isUsingSubscription(p.id),
                           loginLabel: p.auth.oauth.loginLabel } : undefined,
  apiKey: p.auth?.apiKey ? { name: p.auth.apiKey.name } : undefined,
  status: rt.getProviderAuthStatus(p.id),
  credentialType: creds.get(p.id),
}))});
```

Nota: el `throw` de arriba debe capturarse y responder con `auth_rejected`, no caer en el `catch` genérico que emite `error` (guarda 1).

**`auth_logout`** (D-L12 c):

```ts
const provider = String(cmd.provider);
const rejected = (error: string) => out({ type: "auth_rejected", provider, error });
if (!session) return rejected("La sesión todavía no está lista.");
if (busy) return rejected("No se puede desconectar mientras el agente está ocupado.");
if (activeLogin) return rejected("Hay un inicio de sesión en curso.");
const s = session;
if (s.model?.provider === provider)
  return rejected(`Cambia de modelo antes de desconectar ${provider}.`);
try {
  await s.modelRuntime.logout(provider);
  out({ type: "auth_logged_out", provider, status: s.modelRuntime.getProviderAuthStatus(provider) });
} catch (err) {
  rejected(String((err as Error)?.message ?? err));
}
```

Después la UI recarga `loadModels()` (D-L15). Si el logout no deja el proveedor sin
configurar (hay variable de entorno), el `status` lo refleja y no hay que suponer ○.

**Guardas en `prompt`, `set_model`, `set_thinking`, `new_session`, `open_session`,
`pi_init`** (guarda 5): al inicio de cada una, `if (activeLogin) throw …` con un
mensaje claro. Esos comandos ya emiten `error` en su `catch`, así que se comportan
como cualquier otro rechazo.

**`shutdown` y `rl.on("close")`**: además de `disposeSession()`, llamar a
`activeLogin?.controller.abort()`.

**Función `redact`**:

```ts
const redact = (text: string, secrets: string[]) =>
  secrets.reduce((t, s) => (s ? t.split(s).join("•••") : t), text);
```

---

## 8. Diseño de la UI

### 8.1 Sitio

`SettingsDialog` pasa a tener dos pestañas: **General** (tamaño de fuente, como
ahora) y **Proveedores**. La entrada del menú `⋮` → *Ajustes* no cambia.

El estado del login vive en un hook `useAuthFlow` y en un componente
`ProvidersPanel` que escucha los `auth_*` (D-L16). `App` solo recibe
`onAuthChanged` para recargar modelos.

### 8.2 Lista de proveedores

```
AJUSTES // PI
[ GENERAL ] [ PROVEEDORES ]
🔎 filtrar…

● Anthropic        Claude Pro/Max · API key     [Desconectar]
○ DeepSeek         API key                      [Conectar]
○ OpenAI           ChatGPT · API key            [Conectar]
○ OpenAI Codex     solo cuenta (sin API key)    [Conectar]
◐ OpenCode Go      entorno: OPENCODE_API_KEY    (sin botón)

ESC cerrar · ↑↓ moverse · ENTER conectar
```

- El estado sale de `status` (tabla de §5), no de una deducción de la UI.
- Un proveedor **solo OAuth** (`openai-codex`) no muestra «API key».
- Al pulsar **Conectar** en un proveedor con ambos métodos: diálogo de elección
  (*Iniciar sesión con cuenta* / *Usar una API key*), usando `loginLabel` cuando
  exista. Con un solo método, directo.
- Con el agente ocupado o con una sesión sin `ready`, el botón se deshabilita con
  tooltip que explica el motivo.

### 8.3 Diálogo de login

Reutiliza piezas ya existentes (`Dropdown` propio, estilos de `SettingsDialog`):

- **Cabecera**: nombre del proveedor + tipo de flujo + botón ✕/`Esc` (= `auth_cancel`).
  Tras cancelar, el diálogo espera a `auth_done` antes de permitir otra acción.
- **`progress`** / espera: spinner + texto del evento.
- **`auth_url`**: URL en caja mono, botones **Abrir** (`pi_open_url`) y **Copiar**
  (`copyToClipboard`), instrucciones en ámbar.
- **`device_code`**: código grande y copiable, URL de verificación, cuenta atrás con
  `expiresInSeconds`, botón **Abrir**.
- **`select`**: lista de opciones con `description` opcional.
- **`secret`**: input enmascarado, sin autocompletar, sin registro en consola.
- **`manual_code`**: input + pegar del portapapeles.
- **`info`**: avisos no fatales (catálogo no actualizado, sin modelos).
- **Resultado**:
  - `ok: true` → «CONECTADO: X» en la barra del compositor, y `loadModels()` +
    `loadThinking()` (D-L15).
  - `saved: true` → «GUARDADA, pero el catálogo no se sincronizó» con el error.
    No pedir la clave otra vez.
  - `cancelled: true` → cierre sin mensaje.
  - Error → mensaje legible en el propio diálogo, con el botón para reintentar.
- **Clave guardada sin verificar** (D-L10): el estado de la lista muestra «guardada,
  sin verificar» hasta que haya una respuesta correcta del proveedor.

### 8.4 Detalles de UX que no se pueden olvidar

- Un prompt puede **cerrarse solo** (`auth_prompt_closed`): no dejar el diálogo
  bloqueado esperando input.
- Mientras hay un login activo, el **compositor queda deshabilitado** con el motivo
  visible (guarda 5, D-L14).
- **Esc y clic fuera** (D-L16): hoy `SettingsDialog` escucha `Escape` en `window` y
  cierra con mousedown fuera de su panel (`SettingsDialog.tsx`). Con un diálogo de
  login encima, Esc cerraría los dos y el clic dentro del login cerraría Ajustes.
  Solución: el diálogo de login es modal de primer nivel, consume el Esc
  (`stopImmediatePropagation`) y mientras está abierto Ajustes no escucha ni cierra.
- `z-index`: login `z-[90]`, por encima de Ajustes (`z-[80]`), del menú `⋮` (`z-[70]`) y
  de los desplegables (`z-[60]`).
- Si llega `bridge_exited` con un login activo, cerrar el diálogo con un mensaje
  «El motor se reinició; vuelve a intentarlo» (el sidecar no sobrevive a `pi_init`).
- Si el usuario cierra la ventana con un login activo, se envía `auth_cancel` antes
  de salir.

---

## 9. Fases

### L1 — Catálogo y estado (S)

- Protocolo `auth_list` / `auth_providers` y `auth_logout` / `auth_logged_out`.
- Pestaña **Proveedores** con la lista completa, filtro y estado (tabla de §5).
- **Aceptación**:
  - Se ven los 42 proveedores. `openai-codex` aparece sin botón de API key.
  - Los configurados por entorno aparecen con ◐ y sin botón de desconectar.
  - Desconectar un proveedor con credencial guardada deja el estado que devuelve
    `getProviderAuthStatus` (○ si no queda entorno ni `models.json`; ◐ si lo hay).
    Los modelos se recargan.
  - Desconectar el proveedor del modelo activo queda bloqueado con un mensaje
    (D-L12 c).
  - Con el agente ocupado, el logout se rechaza con mensaje.

### L2 — API keys (M) → **hito H1 con L1**

- Diálogo de login con `secret` / `text` / `select`.
- `auth_answer`, `auth_prompt`, `auth_prompt_closed`, `auth_done`, `auth_rejected`.
- Cubre **41 proveedores con API key**: 37 con un único `secret` y 4 conversacionales
  (Anexo A). `openai-codex` queda fuera de este hito.
- **Aceptación** (corregida: `login` no valida la clave):
  - Guardar una clave de prueba en `deepseek` escribe `auth.json` con
    `{"type":"api_key","key":…}` y sus modelos aparecen sin reiniciar.
  - La clave se muestra como **«guardada, sin verificar»**, no como válida (D-L10 a).
  - Una clave inválida no se detecta al guardar. Su error aparece en el **primer uso**
    del modelo, legible y sin dejar nada colgado. Con D-L10 (b), «Probar» lo detecta
    antes.
  - Cancelar a mitad no escribe nada en `auth.json`.
  - Un error que contenga la clave la muestra redactada.
  - `grep` de la clave en `/tmp/pi-harness-dev.log` da cero coincidencias.
  - Los 4 conversacionales funcionan de punta a punta con su cuenta real. Sin cuenta,
    quedan fuera de la aceptación y se marcan como «pendiente de prueba».

### L3 — OAuth con URL (M) → **H2**

- `auth_event` con `auth_url` + apertura del navegador vía `pi_open_url`.
- `manual_code` para pegar la URL final.
- Política de puertos por proveedor (§4.1): no hay «puerto libre» en OpenAI.
- Orden del refresco (D-L13): esperar el catálogo antes de elegir modelo.
- **Aceptación**: login real con un proveedor de suscripción; el callback local
  completa el flujo; si se corta el callback, pegar la URL funciona; con el puerto
  1455 ocupado, OpenAI cae a pegar la URL; tras conectar, los modelos del proveedor
  aparecen y se elige el modelo por defecto.

### L4 — Device code y pulido (M) → **H2**

- Tarjeta de `device_code` con copia y cuenta atrás (Copilot, xAI, Meta, Kimi, OpenAI).
- Cancelación con `Esc` y rechazo con agente ocupado (ya en L1-L2).
- Aviso de «logout no revoca ni toca variables de entorno».
- Pila de modales (Esc y clic fuera) y `bridge_exited` durante un login.
- **Aceptación**: device flow completo en Linux y macOS; cancelar libera el puerto de
  callback; dos logins seguidos no se interfieren; cambiar de sesión durante un login
  está rechazado; Esc en el login no cierra Ajustes.

---

## 10. Decisiones

### 10.1 Decisiones previas (actualizadas)

| ID | Decisión | Opciones | Recomendación |
|---|---|---|---|
| D-L1 | Cómo exponer el flujo | (a) eventos con `authId` (b) `oneshot` por comando en Rust | (a): el login dura minutos y es conversacional |
| D-L2 | Errores de login | (a) `error` genérico (b) `auth_done{ok:false}` / `auth_rejected` | (b): `error` lo consume el comando pendiente más antiguo |
| D-L3 | Abrir el navegador | (a) frontend con `pi_open_url` (b) sidecar con `xdg-open`/`open` | (a): ya existe, validado y multiplataforma |
| D-L4 | Navegación de la UI | (a) pestañas en `SettingsDialog` (b) diálogo propio desde el menú | (a): no crece el menú `⋮` |
| D-L5 | Alcance del MVP | (a) solo API keys (b) API keys + OAuth | **(b) en dos hitos**: H1 = L1+L2, revisión, después H2 = L3+L4. OAuth no se puede probar sin cuentas reales |
| D-L6 | Modelo tras conectar | (a) dejar el actual (b) cambiar al por defecto si el actual ya no está disponible | **(b)**, con una diferencia respecto al CLI: **solo la sesión**, no se persiste (`setModel` sin `persist`). La app no toca los defaults (AGENTS.md) |
| D-L7 | Mostrar proveedores sin credenciales | (a) todos (b) solo OAuth + los de API key usados | (a) con filtro: es una pantalla de configuración |
| D-L8 | Secretos | (a) input enmascarado + nunca logear (b) además, guardar en el portapapeles | (a), más la redacción de errores de §6.3 |
| D-L9 | Device id | (a) `settingsManager.getOrCreateDeviceId()` (b) propio | (a) |

### 10.2 Decisiones nuevas (revisión 2)

| ID | Decisión | Opciones | Recomendación |
|---|---|---|---|
| **D-L10** | **Validación de la clave** | (a) guardar sin validar y marcarla «sin verificar»; el error aparece en el primer uso (b) botón **Probar** con una petición mínima (coste y latencia; depende de la red) (c) validar siempre antes de guardar (una petición por conexión; algunos proveedores no tienen un endpoint barato) | **(a) en H1**; (b) como mejora opcional con el coste avisado en la UI. Nunca (c) por defecto. `checkAuth` solo comprueba presencia |
| **D-L11** | **`agentName`** (identidad frente al proveedor) | (a) el valor por defecto de pi (b) `"PI // HARNESS"` | **(a)**. Con (b) el nombre viaja a OpenAI (`agent_name_hint`, `openai-chatgpt.js:207`) y al originator de Codex (`openai-codex.js`). Cambiar la identidad sin comprobar el efecto en el proveedor no compensa |
| **D-L12** | **Modelo activo al desconectar su proveedor** | (a) dejarlo y avisar al enviar (b) cambiar automáticamente a otro modelo configurado (c) bloquear el logout hasta cambiar de modelo | **(c)**: explícito, sin cambios silenciosos de modelo. Es un clic extra y evita que el siguiente prompt falle sin explicación |
| **D-L13** | **Refresco y modelo por defecto tras login** | (a) como el CLI: elegir modelo de inmediato si hay uno en el catálogo, esperar solo si no lo hay (b) esperar siempre el refresco, máx. 15 s, con progreso visible. Y para la tabla de defaults: (i) copiar `defaultModelPerProvider` con comentario de versión (ii) heurística (primer modelo del proveedor) | **(b)** para el refresco: sin carrera y la UI ya muestra espera. **(i)** para la tabla: la copia se revisa al subir el SDK. La heurística (ii) elige modelos menos adecuados |
| **D-L14** | **Operaciones durante un login activo** | (a) rechazar `prompt`, `set_model`, `set_thinking`, `new_session`, `open_session`, `pi_init` y logout del mismo proveedor (b) cancelar el login cuando el usuario cambia de sesión | **(a)**: no hay cancelaciones implícitas ni estados a medias. El compositor queda deshabilitado con motivo visible |
| **D-L15** | **Cómo se recargan los modelos en la UI** | (a) `loadModels()` / `loadThinking()` (invoke) tras `auth_done`, `auth_logged_out` y `model_changed` (b) nuevo evento `models` con listener | **(a)**: la app ya lo hace así (`App.tsx:199`). El plan anterior suponía que `models` llegaba por el bus; no es así |
| **D-L16** | **Dónde vive el estado de login** | (a) en `App.tsx` (b) hook `useAuthFlow` + `ProvidersPanel`; `App` recibe solo `onAuthChanged` | **(b)**. AGENTS.md pide estado centralizado en `App`, pero el estado de login es transitorio y local al diálogo. Si se acepta, **actualizar AGENTS.md** para que no contradiga la arquitectura |

**Notas sobre las decisiones nuevas:**

- **D-L10**: el fallo de diseño era aceptar «clave incorrecta → error» como criterio
  sin que el SDK lo haga. El plan ahora lo dice y deja la elección abierta.
- **D-L11**: el valor por defecto mantiene el comportamiento del CLI frente a los
  proveedores. Cambiarlo es una decisión frente a terceros, no un detalle de UI.
- **D-L13**: `defaultModelPerProvider` no es importable (§4.7). La copia tiene un
  coste de mantenimiento y se anota en el riesgo correspondiente.
- **D-L14**: sin esta regla, un `set_model` o un `prompt` durante el login podría
  cambiar el modelo que el login está a punto de elegir.

---

## 11. Riesgos

| Riesgo | Mitigación |
|---|---|
| Robo del `oneshot` de otro comando por un `error` | todo el login va por `auth_*`; nunca `error`; `catch` propio en cada `case` de auth |
| Diálogo colgado esperando un prompt que el flujo ya cerró | `auth_prompt_closed`; cancelación en el propio diálogo; comprobar `signal.aborted` antes de registrar |
| Señal de prompt ya abortada: el `addEventListener` no dispara | comprobación explícita antes de registrar el prompt (§7) |
| Cancelación que deja prompts vivos | `controller.signal` rechaza los prompts del `authId`; `finally` limpia el mapa |
| Login a la vez que otro login | un `activeLogin`; segundo `auth_login` rechazado |
| Clave en los logs del puente | no registrar valores de `auth_answer`; redactar errores con el valor de cada prompt `secret` |
| **Clave guardada sin verificar** (login no valida) | estado «sin verificar» en la UI; error legible en el primer uso; «Probar» opcional (D-L10) |
| Credencial guardada pero catálogo sin sincronizar (`CredentialSynchronizationError`) | `auth_done{saved:true}`: la UI lo dice y no pide la clave otra vez |
| Sesión o modelo cambian durante el login | guardas de §6.3 (5 y 6): runtime capturado y operaciones rechazadas (D-L14) |
| Selección de modelo antes de tener catálogo | esperar el refresco (D-L13 b) con cancelación |
| Copia de `defaultModelPerProvider` desfasada al subir el SDK | comentario con la versión en el código; revisar en cada actualización de `pi-coding-agent` |
| Catálogo vacío tras conectar | `refresh` con timeout 15 s y fallback al catálogo cacheado, con aviso `info` |
| Puertos de callback ocupados | política por proveedor (§4.1): Anthropic → puerto 0 → pegar URL; OpenAI → pegar URL |
| Confusión «he desconectado y sigue funcionando» | `status` real tras logout; aviso de que no toca entorno ni `models.json` |
| Esc cierra Ajustes y el login a la vez | pila de modales: el login consume Esc (§8.4) |
| Cancelación deja procesos/HTTP vivos | `controller.abort()` + `callback.close()` interno de los flujos; `shutdown` cancela el login |
| Identidad frente al proveedor cambiada sin querer | `agentName` por defecto (D-L11) |
| macOS: redirección al navegador con app no firmada | no afecta (la webview no navega; se abre el navegador del sistema) |

---

## 12. Fuera de alcance

- Editar `models.json` (proveedores personalizados) desde la UI.
- Credenciales de nube ambiente (AWS profile, ADC) más allá de mostrarlas como
  «configurado por entorno».
- MCP (`/mcp`): tiene su propio OAuth en `mcp-auth.json`; plan aparte.
- Multi-cuenta por proveedor: el core guarda **una** credencial por `providerId`.
- Revocar tokens en el proveedor al desconectar.
- Validar la clave contra el proveedor al guardar (salvo D-L10 b, que es opcional).
- Cambiar los defaults de modelo de la app (`persist`).
- API key para `openai-codex`: el proveedor no la admite.

---

## 13. Verificación

Para cada fase:

- `npx tsc --noEmit`, `npm run build`, `cargo check` (aunque no se toque Rust),
  `npm run build-sidecar` y **reiniciar la app** (el sidecar no se recarga en caliente).
- Log en vivo: `nohup npm run tauri-dev > /tmp/pi-harness-dev.log 2>&1 &` — buscar
  `auth_prompt`, `auth_event`, `auth_done` y comprobar que **no** aparece ningún
  valor de clave (`grep` con la clave de prueba: cero coincidencias).
- Comparar con `~/.pi/agent/auth.json`: entrada creada con `type: api_key` u `oauth`,
  y `pi` en terminal ve el mismo proveedor.
- Inventario de §3 reproducible: `ModelRuntime.create({ authPath: <tmp>,
  modelsPath: null, refreshOnCreate: false, allowModelNetwork: false })` +
  `getProviders()` sobre un fichero temporal, nunca sobre el `auth.json` real.
- Guion manual mínimo:
  1. Conectar `deepseek` con clave de prueba → «sin verificar», modelos sin reiniciar,
     primer uso con clave inválida muestra error legible.
  2. Cancelar a mitad de un prompt `secret` → `auth.json` sin cambios.
  3. Conectar un proveedor de suscripción (navegador + callback) — H2.
  4. Repetir el 3 cortando el callback y pegando la URL (flujo `manual_code`) — H2.
  5. Device flow (Copilot) con cuenta de prueba — H2.
  6. Desconectar con variable de entorno presente → estado ◐, no ○.
  7. Desconectar el proveedor del modelo activo → bloqueado con mensaje (D-L12 c).
  8. Intentar conectar con el agente ocupado → rechazo con mensaje.
  9. Durante un login: enviar prompt, cambiar de sesión y abrir Ajustes con Esc →
     todo rechazado o consumido por el login; nada se cierra a la vez.
  10. Capturas de ventana por portal (ver `AGENTS.md`) de la pestaña y del diálogo en
      ambos temas; borrar las de prueba.
- Sin tests automatizados: la verificación de las guardas de §6.3 y §7 (señal ya
  abortada, cancelación de prompts, redacción) se hace por revisión de código y con
  el guion anterior.

---

## 14. Referencias (rutas exactas de esta versión)

**SDK**

- `node_modules/@earendil-works/pi-ai/dist/models.d.ts:182` — `login`/`logout`.
- `node_modules/@earendil-works/pi-ai/dist/models.js:357` — `login` (llama a
  `method.login` y después persiste).
- `node_modules/@earendil-works/pi-ai/dist/auth/types.d.ts` — `AuthPrompt`,
  `AuthEvent`, `AuthInteraction`, `ApiKeyAuth`, `OAuthAuth`, `LoginOptions`.
- `node_modules/@earendil-works/pi-ai/dist/auth/helpers.js:7` — `envApiKeyAuth`
  (`login` en la línea 12: prompt `secret`, sin validación).
- `node_modules/@earendil-works/pi-ai/dist/auth/oauth/anthropic.js:17,116-129` —
  puerto 53692, fallback a puerto 0 y luego a pegar URL.
- `node_modules/@earendil-works/pi-ai/dist/auth/oauth/openai-chatgpt.js:20,207` —
  puerto 1455 y `agent_name_hint`.
- `node_modules/@earendil-works/pi-ai/dist/auth/oauth/openai-codex.js:22,276-281` —
  puerto 1455 compartido con el CLI de Codex; sin `apiKey`.
- `node_modules/@earendil-works/pi-ai/dist/auth/oauth/radius.js:17` — puerto 1456.
- `node_modules/@earendil-works/pi-ai/dist/auth/oauth/callback-server.js` —
  `server.listen` y su rechazo; `waitForCallbackOrManualInput`.
- `node_modules/@earendil-works/pi-coding-agent/dist/index.d.ts:15` — exporta
  `ModelRuntime` y `CredentialSynchronizationError`.
- `node_modules/@earendil-works/pi-coding-agent/dist/core/model-runtime.js:404-420` —
  `synchronizeCredentialState` (refresh local + disponibilidad).
- `node_modules/@earendil-works/pi-coding-agent/dist/core/model-runtime.js:577-590` —
  `login` / `logout` del runtime.
- `node_modules/@earendil-works/pi-coding-agent/dist/core/model-resolver.js:10` —
  `defaultModelPerProvider` (**no** exportado por el índice).
- `node_modules/@earendil-works/pi-coding-agent/dist/core/provider-composer.d.ts:64-68` —
  tipo `AuthStatus` y sus `source`.
- `node_modules/@earendil-works/pi-coding-agent/dist/core/sdk.js:75` — `ModelRuntime`
  por sesión si no se pasa uno (`createAgentSession` no lo pasa).
- `node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.d.ts:225` —
  `settingsManager` en `AgentSession`.
- `node_modules/@earendil-works/pi-coding-agent/dist/core/runtime-credentials.d.ts` —
  por qué `setRuntimeApiKey` no persiste.
- `node_modules/@earendil-works/pi-coding-agent/dist/core/settings-manager.d.ts:189` —
  `getOrCreateDeviceId()`.
- `node_modules/@earendil-works/pi-coding-agent/dist/config.d.ts:122` — `getAuthPath()`.
- `node_modules/@earendil-works/pi-coding-agent/package.json` — `exports` solo
  `.` y `./rpc-entry`.

**CLI (implementación de referencia de `/login`)**

- `dist/modes/interactive/interactive-mode.js`:
  - `getLoginProviderOptions` (~4893), `handleLoginCommand` (~4940),
    `startProviderLogin` (~4969), `showLoginAuthTypeSelector` (~4980),
  - `completeProviderAuthentication` (~5122): `deferSelection` y refresco con
    `void` + 15 s (~5190-5210),
  - `loginProvider` (~5343), `showLoginDialog` (~5356).
- `dist/modes/interactive/components/login-dialog.js` — `showAuth` abre el navegador
  en la capa de UI.

**Nuestro código afectado**

- `src/backend/piBridge.ts` — protocolo y estado del sidecar; lector de stdin sin
  `await` (~340-345); `catch` genérico que emite `error`; `shutdown` (~457).
- `src-tauri/src/lib.rs` — `take_pending` (297-317); log de stdout `[bridge] <-`
  (274-276); patrón de `pi_send_prompt` que solo loguea longitud (409); `send_line`
  sin log (238-242).
- `src/App.tsx` — `loadModels()` por invoke (199); eventos que consume el bus
  (240-342: no incluye `models` ni `model_changed`).
- `src/components/SettingsDialog.tsx` — `Escape` en `window` y cierre por mousedown
  fuera de `panelRef`; `z-[80]`.
- `src/components/Dropdown.tsx`, `src/lib/pi.ts`, `src/types.ts` — select propio,
  envoltorios de `invoke`, tipos.

---

## 15. Anexo A — Variante mínima: solo API keys (sin OAuth)

Esta variante **no estaba detallada** en el cuerpo del plan (allí las API keys son
la fase L2 dentro del diseño completo). Se documenta aparte porque es una opción
legítima de «parar antes» y porque tiene una trampa: **no basta con un campo de
texto** para todos los proveedores.

### A.1 Qué se puede ahorrar y qué no

| Pieza | ¿Se evita? |
|---|---|
| `auth_url`, apertura del navegador (`pi_open_url`) | sí |
| `device_code`, `manual_code`, `progress` | sí |
| Servidores de callback y sus puertos | sí (los levanta el flujo OAuth) |
| `auth_prompt` / `auth_answer` | **no del todo**: 4 proveedores piden varios datos |

Medido sobre la versión instalada (§3.1):

| Proveedor | `apiKey.login` | Diálogo que exige |
|---|---|---|
| 37 de 42 (p. ej. `anthropic`, `openai`, `deepseek`, `groq`, `mistral`, `zai`, `opencode-go`, `xai`, …) | `envApiKeyAuth` (`pi-ai/dist/auth/helpers.js:7`) o equivalente | **un** `secret` |
| `cloudflare-workers-ai` | custom (`dist/providers/cloudflare-auth.js:38`) | `secret` + `text` (account ID) |
| `cloudflare-ai-gateway` | custom (`:58`) | `secret` + `text` + `text` |
| `amazon-bedrock` | custom (`dist/providers/amazon-bedrock.js:11`) | `select` + (`secret` \| `text` \| Enter) + `info` |
| `google-vertex` | custom (`dist/providers/google-vertex.js:12`) | `select` + `secret`/ruta de fichero |
| `openai-codex` | **sin** `apiKey` (solo OAuth) | — no ofrecer API key |

> `setRuntimeApiKey()` **no sirve** para esto: es una capa en memoria que no escribe
> en `auth.json` (§5).

### A.2 Nivel A1 — un solo campo de clave (~80 líneas)

Pensado para «conectar DeepSeek/Groq/OpenAI/Anthropic y poco más», aceptando que los
4 proveedores conversacionales queden fuera.

**Protocolo**

| UI → sidecar | Payload |
|---|---|
| `auth_set_key` | `{ provider, key }` |
| `auth_logout` | `{ provider }` |

| sidecar → UI | Payload |
|---|---|
| `auth_done` | `{ provider, ok, error?, saved?, credentialType? }` |
| `auth_logged_out` | `{ provider, status }` |

A1 usa el mismo `auth_done` que L2 (sin `authId` porque no hay prompts vivos; la
UI no necesita correlacionar).

**Sidecar**: se sintetiza la interacción (el resto del flujo lo pone el core):

```ts
const interaction: AuthInteraction = {
  signal: AbortSignal.timeout(60_000),
  prompt: async (p) => {
    if (p.type !== "secret") throw new Error("Este proveedor requiere el flujo completo.");  // guarda
    return key;
  },
  notify: () => {},                                  // los flujos de API key no emiten eventos
};
await runtime.login(provider, "api_key", interaction,
  { getDeviceId: () => settingsManager.getOrCreateDeviceId() });   // runtime y settings capturados
```

**Lista de exclusiones**: **lista negra** de los 4 conversacionales, no lista blanca.
Con lista blanca, un proveedor nuevo quedaría fuera en silencio; con lista negra
entra al flujo genérico, y la guarda `p.type !== "secret"` lo rechaza con un mensaje
claro.

**UI**: input `type="password"` + botón *Guardar*. En la lista, los 4
conversacionales aparecen deshabilitados con «requiere el flujo completo» (L2).

**Riesgo de A1**: si un proveedor hiciera varios prompts, la guarda rechaza cualquier
prompt que no sea `secret`. Sin esa guarda, la clave se devolvería como respuesta a
un `select` o a un `text`.

### A.3 Nivel A2 — API keys con el canal de prompts (recomendado si se quiere ya)

Es **exactamente L2** del plan completo: `auth_prompt` / `auth_answer` /
`auth_prompt_closed` / `auth_done` y un diálogo con `secret`, `text` y `select`.

- Cubre 41 de 42 proveedores (todos con API key).
- Deja el 70 % del trabajo hecho para L3 (OAuth): al añadir `auth_event` con
  `auth_url` + `pi_open_url` y `manual_code`, el sistema queda completo.
- **No** necesita `auth_cancel` para API keys (son flujos de segundos), pero incluirlo
  desde el principio evita rehacer el diálogo en L3.

### A.4 Comparación

| | A1 (campo único) | A2 (= L2, = H1) | Plan completo (L1–L4) |
|---|---|---|---|
| Proveedores cubiertos | 37 de 42 (4 conversacionales deshabilitados) | 41 de 42 | 41 de 42 con API key + OAuth en 9 (incluye `openai-codex`) |
| Sidecar | ~80 líneas | ~150 líneas | ~250 líneas |
| UI | ~60 líneas | ~180 líneas | ~350 líneas |
| Se tira al pasar a OAuth | sí (se sustituye el input por el diálogo) | no | — |

### A.5 Aceptación de la variante

- Guardar una clave de prueba de un proveedor estándar: sus modelos aparecen sin
  reiniciar y `auth.json` contiene `{"type":"api_key","key":"…"}`.
- La clave se muestra como **«guardada, sin verificar»** (D-L10 a). No se afirma que
  sea válida.
- Una clave inválida no se detecta al guardar; el error aparece en el primer uso del
  modelo, legible y sin dejar la UI colgada.
- En A1, los 4 proveedores conversacionales aparecen deshabilitados con explicación,
  y un proveedor nuevo que pida más de un dato se rechaza con el mensaje de la guarda.
- Nunca se registra la clave en el log del puente ni en el historial del chat.

---

## 16. Cambios respecto a la revisión 1

**Hechos corregidos (comprobados contra el código instalado):**

- `openai-codex` no admite API key: 41 de 42 proveedores, no 42 (§3).
- Proveedores con un único `secret`: 37, no 38. Afecta a §3.1, L2, A.1 y A.2.
- `login()` no valida la clave: los criterios de aceptación de L2 y A.5 se reescriben (§2.3, §4.6, §9, A.5).
- El frontend no consume `models` ni `model_changed` del bus; se recarga con
  `loadModels()` / `loadThinking()` (§8.3, D-L15).
- El refresco de catálogo del CLI es `void` + 15 s, pero **espera** cuando no hay
  modelo por defecto en el catálogo (§4.5, D-L13).
- Puertos: Anthropic → puerto 0 → pegar URL; OpenAI → solo pegar URL. Ya no se
  generaliza «puerto libre» (§4.1, riesgos).
- `defaultModelPerProvider` no es importable: el `exports` del paquete lo impide (§4.7, D-L13).
- `source` de `AuthStatus` tiene seis valores, no dos (§5).
- Logout con variable de entorno no deja ○ (§5, §9 L1).

**Defectos de diseño corregidos:**

- Señal de prompt ya abortada: `addEventListener` no dispara (§7).
- Cancelar el flujo no rechazaba los prompts vivos (§6.3, §7).
- Ids mezclados (`authId` / `promptId`) (§6).
- Runtime y sesión leídos tras `await` (§6.3 guarda 6, §7).
- `CredentialSynchronizationError` deja la credencial guardada: nuevo `saved` en `auth_done` (§6.2).
- Cancelación como texto (`error: "cancelado"`): ahora `cancelled: true` (§6.2).
- Lista blanca de A1 sustituida por lista negra + guarda de tipo de prompt (A.2).
- `shutdown` no cancelaba el login (§6.3 guarda 7).
- Esc de Ajustes y del login se disparaban a la vez (§8.4).
- Un `error` emitido por el `catch` genérico rompe `take_pending` (§6.3 guarda 1).

**Decisiones nuevas:** D-L10 a D-L16 (§10.2). D-L5 y D-L6 actualizadas.

**Riesgos nuevos:** clave sin verificar, credencial guardada sin sincronizar, sesión
que cambia durante el login, copia desfasada de los defaults, Esc, identidad
(`agentName`). Ver §11.

**Pendiente de decidir por el usuario:** D-L10 (validación), D-L11 (`agentName`),
D-L12 (modelo al desconectar), D-L13 (refresco y tabla de defaults), D-L14 (operaciones
durante el login), D-L15 y D-L16 (recarga y ubicación del estado). Las recomendaciones
están en §10.2.
