/**
 * Punto de entrada de tipos. Los tipos están separados por motor:
 *
 *   - `./types/ui`   → lo que comparten los dos shells (mensajes, modelos, stats)
 *   - `./types/pi`   → protocolo del sidecar de Pi (`PiEvent`, `ReadyPayload`, `Auth*`)
 *
 * Se reexporta todo para que los imports existentes (`"../types"`) sigan
 * funcionando sin cambios.
 */

export * from "./types/ui";
export * from "./types/pi";
