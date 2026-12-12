// Node module customization hook for scripts/smoke.mjs.
//
// Redirects the '@forge/kvs' specifier to the Map-backed fake in
// smoke-kvs.mjs, and the forge-clients module to the fake in
// smoke-clients.mjs, so src/index.js can be imported and its real
// getRequestStatus handler exercised in plain Node. Every other
// specifier resolves normally. This file imports nothing from Forge
// itself.

export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@forge/kvs') {
    return {
      url: new URL('./smoke-kvs.mjs', import.meta.url).href,
      shortCircuit: true,
    };
  }
  if (specifier.endsWith('lib/forge-clients.js')) {
    return {
      url: new URL('./smoke-clients.mjs', import.meta.url).href,
      shortCircuit: true,
    };
  }
  return nextResolve(specifier, context);
}
