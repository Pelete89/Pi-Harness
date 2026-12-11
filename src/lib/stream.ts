/**
 * Intervalo mínimo entre actualizaciones de texto en streaming (ms).
 *
 * Cada token dispara un re-render y un re-parse completo del Markdown del mensaje:
 * medido, ~8 ms por render con 3,4 KB y ~18 ms con 8,5 KB. A 60 tokens/s eso es
 * más del 100 % de un core, así que los deltas se acumulan y se vuelcan cada
 * 100 ms (10 render/s). El texto sigue apareciendo en vivo, con formato.
 *
 * Único dueño (E0b de `docs/plan-estructura-y-optimizacion.md`): los cuatro
 * shells lo importan de aquí en vez de definir su propia copia.
 */
export const STREAM_FLUSH_MS = 100;
