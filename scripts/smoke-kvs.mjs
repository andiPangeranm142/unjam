// Map-backed stand-in for @forge/kvs, used only by scripts/smoke.mjs.
//
// The smoke script runs in plain Node, where the real @forge/kvs cannot
// work (it needs the Forge runtime bridge). The smoke resolve hook
// (smoke-hooks.mjs) redirects the '@forge/kvs' specifier to this file, so
// the real getRequestStatus handler from src/index.js runs against the
// same store that trackRequest writes to, with no Forge import in the
// smoke script itself. This mirrors what the Jest tests do with
// jest.unstable_mockModule('@forge/kvs', ...).

const store = new Map();

export const kvs = {
  async get(key) {
    return store.has(key) ? store.get(key) : undefined;
  },
  async set(key, value) {
    store.set(key, value);
  },
  async delete(key) {
    store.delete(key);
  },
};

// Exposed so the smoke script can assert on the stored records directly.
export const __store = store;
