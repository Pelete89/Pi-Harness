# M0 — resultados medidos (runtime MLX)

**Fecha:** 2026-11-21 · **Máquina:** Apple M2 Pro (16 GB, Metal 4) · **Prueba:** entorno desechable en `/tmp/mlx-m0` (uv + venv Python 3.12 + `mlx-lm==0.32.2`), sin cambios en el repo.
**Veredicto: M0 pasa** → se puede abrir M1. El modelo carga, responde en streaming, el razonamiento se separa y `enable_thinking` lo apaga de verdad. Además, **`tool_calls` llega bien parseado** (revalúa D5 en M6).

## Runtime

- `uv` **0.13.9** (aarch64-apple-darwin, 14,5 MB), SHA-256 oficial verificado: `5aeca67f2283f75235de40d0bd9c0a5bbc5fce23b6d48b3bf9fa1b2db08382ca`. Trampa: los enlaces de GitHub release hacen redirect → el fetch necesita `-L` (con `curl -O` a secas quedaron ficheros de 0 bytes).
- Python del sistema: 3.9.6 → rechazado. **Python 3.12.16 gestionado por `uv` ya existía** en `~/.local/share/uv/python/`; en una máquina limpia hará falta `uv python install 3.12`.
- Se instaló `mlx-lm==0.32.2` pero arrastra **`mlx-metal==0.32.4`** (la dependencia es `mlx >= 0.32.2`). Para M2 conviene fijar las dos. Venv: **371 MB**, instalado en ~9 s con caché de wheels.
- Entry point: `<venv>/bin/mlx_lm.server` existe; `python -m mlx_lm.server` está deprecado. `--help` sale con código 0.

## Proceso `mlx_lm.server`

- HTTP puro con `ThreadingHTTPServer` de la stdlib (no `aiohttp`/`flask`); `huggingface_hub` solo para `scan_cache_dir` en `/v1/models`.
- **stdout limpio:** el server no imprime la línea de «listo» en stdout. Va por **stderr** (`logging.info("Starting httpd at 127.0.0.1 on port X...")`). El handshake debe ser por **sondeo de `/v1/models`** (como prevé el plan); medir «listo» por stdout no es posible.
- **Handshake ≠ modelo cargado:** `/v1/models` responde 200 solo con `scan_cache_dir` (RSS al primer 200: ~200 MB). El modelo se carga en el **primer chat** (`load_default()` dentro de `_generate`). Medido: primer 200 en ~1,5 s; primer chat 1 s con caché de páginas caliente; RSS steady **3,45–3,67 GB**. En la UI hay que distinguir «server arriba» de «modelo cargado».
- El server avisa en stderr: «not recommended for production … basic security checks» (§6.4).
- **El flag `--max-kv-size` del plan §1.3 no existe en 0.32.2.** Los reales: `--prompt-cache-size`, `--prompt-cache-bytes`, `--kv-bits`, `--kv-group-size`, `--quantized-kv-start`, `--prefill-step-size`, `--num-draft-tokens`, `--decode-concurrency`, `--prompt-concurrency`, `--chat-template-args` (JSON), `--temp` (default 0.0), `--max-tokens` (default 512).
- `--allowed-origins` = `type=lambda x: x.split(",")` → lista; la comparación de origen es **exacta** (no substring). Default `*`: hay que pasar la lista explícita, como dice el plan.
- El body admite `model` → `model_provider.load` bajo demanda: permite cambiar de modelo **sin reiniciar el proceso** (útil en M4; cuesta una recarga de modelo con `gc` + `mx.clear_cache`).

## Chat

| Prueba | Resultado |
|---|---|
| `GET /v1/models` | `{"object":"list","data":[…]}` (escanea la caché sin cargar) |
| no-stream, thinking ON | `message.reasoning` (no `reasoning_content`); `content` vacío |
| no-stream, thinking OFF | `content` normal, **sin** `reasoning` |
| stream + `include_usage` | `delta.reasoning` separado de `delta.content`; el chunk de `usage` llega con `choices: []` → el parser debe protegerlo (misma trampa que en llama) |
| tools | **funciona**: `finish_reason: tool_calls`, `delta.tool_calls` con `arguments` JSON válido |

- **tok/s:** 40,4 (thinking ON) y 51,3 (thinking OFF). Orden de decenas como esperaba el plan.
- **Trampa confirmada:** `max_tokens` pequeño + thinking ON → `finish_reason: length` con respuesta vacía. El shell no manda `max_tokens` (dejar el default 512) y avisa si llega `length`.

## CORS

- Origin permitido (`tauri://localhost`) → `Access-Control-Allow-Origin: tauri://localhost` + `Vary: Origin`.
- Origin no permitido → sin la cabecera.
- `OPTIONS` preflight → 204 con ACAO solo del origin permitido. Correcto para el webview.

## Consecuencias para M1

1. Handshake por sondeo con tope; la línea de listo está en stderr. Estado de la carga del modelo por separado en el panel del motor.
2. `scripts/fetch-uv.mjs`: fijar uv **0.13.9** con el SHA-256 de arriba y seguir redirects.
3. Fijar también `mlx==0.32.4` en M2 (o documentar el drift).
4. El parser SSE tolerará chunks con `choices: []`.
5. Corregir §1.3 del plan (`--max-kv-size` no existe).
6. D5: las herramientas llegan bien parseadas; pendiente de probar el formato real del modelo en turnos de varios pasos.
