// Holds the validated env for services that need secrets. Set once by createApp().
// Shiprocket settings saved in Admin → Settings → Integrations are layered on top
// (setOverrides); a saved value wins over the server environment. Services call getEnv() per use,
// so a change applies to the next request without a restart.
let base = null;
let overrides = {};
let merged = null;

function setEnv(env) {
  base = env;
  // Saved settings are loaded (again) after the app is created: see Services/integrations.js.
  overrides = {};
  merged = null;
}

function setOverrides(values) {
  overrides = { ...(values ?? {}) };
  merged = null;
}

function getOverrides() {
  return overrides;
}

// The environment exactly as the server started (no saved settings).
function getBaseEnv() {
  if (!base) throw new Error("Environment not initialised — call createApp(env) first");
  return base;
}

function getEnv() {
  if (merged) return merged;
  const env = getBaseEnv();
  if (!Object.keys(overrides).length) {
    merged = env;
    return merged;
  }
  const out = { ...env, ...overrides };
  merged = Object.freeze(out);
  return merged;
}

module.exports = { setEnv, getEnv, getBaseEnv, setOverrides, getOverrides };
