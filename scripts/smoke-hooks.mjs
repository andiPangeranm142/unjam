// Node module customization hook for scripts/smoke.mjs.
//
// Redirects the '@forge/kvs' specifier to the Map-backed fake in
// smoke-kvs.mjs, so src/index.js can be imported and its real
// getRequestStatus handler exercised in plain Node. Every other specifier
// resolves normally. This file imports nothing from Forge itself.

export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@forge/kvs') {
    return {
      url: new URL('./smoke-kvs.mjs', import.meta.url).href,
      shortCircuit: true,
    };
  }
  return nextResolve(specifier, context);
}
