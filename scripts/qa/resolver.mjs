// Loader mínimo: resuelve imports sin extensión (Vite los resuelve; Node ESM no).
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    if (!specifier.startsWith(".") && !specifier.startsWith("/")) throw error;
    for (const suffix of [".ts", ".tsx", "/index.ts"]) {
      try {
        return await next(specifier + suffix, context);
      } catch {
        // siguiente
      }
    }
    throw error;
  }
}
