import { useEffect, useState } from "react";
import { CheckCircle2, Copy, KeyRound, PlugZap, XCircle } from "lucide-react";
import { Panel } from "./AdminPage";
import { ErrorNote, Toggle } from "./controls";
import { Field, Skeleton, StatusPill } from "../ui/primitives";
import { Button } from "../ui/button";
import { useToast } from "../../toast/context";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/orders";

const GROUPS = [
  { id: "shiprocket", title: "Shiprocket", test: "shiprocket" },
  { id: "indiaPost", title: "India Post", test: "india-post" },
];
const SOURCE_LABELS = { saved: "Saved here", env: "Server env", default: "Default" };
const SOURCE_TONES = { saved: "green", env: "blue", default: "grey" };

// The form keeps every non-secret value as shown; secrets start empty ("leave blank to keep").
function initialDraft(fields) {
  return Object.fromEntries(fields.map((f) => [f.key, f.secret ? "" : f.type === "boolean" ? f.value === true : (f.value ?? "")]));
}

function changesFrom(fields, draft, cleared) {
  const out = {};
  for (const f of fields) {
    if (cleared.has(f.key)) {
      out[f.key] = null;
      continue;
    }
    const v = draft[f.key];
    if (f.secret) {
      if (v) out[f.key] = v;
    } else if (f.type === "boolean") {
      if (v !== (f.value === true)) out[f.key] = v;
    } else if (String(v).trim() !== String(f.value ?? "")) {
      out[f.key] = String(v).trim();
    }
  }
  return out;
}

function StatusLine({ ok, children }) {
  const Icon = ok ? CheckCircle2 : XCircle;
  return (
    <span className="inline-flex items-center gap-1.5 text-sm">
      <Icon className={ok ? "h-4 w-4 text-leaf-800" : "h-4 w-4 text-ink-500"} aria-hidden="true" />
      {children}
    </span>
  );
}

function SettingField({ field, value, onChange, cleared, onClear, onGenerate, error }) {
  const source = (
    <StatusPill tone={SOURCE_TONES[field.source]} className="ml-2 align-middle text-[10px]">
      {SOURCE_LABELS[field.source]}
    </StatusPill>
  );
  const clear = field.source === "saved" && (
    <button type="button" onClick={onClear} className="text-xs font-semibold text-gold-700" aria-pressed={cleared}>
      {cleared ? "Will use the server env — undo" : "Use server env instead"}
    </button>
  );
  if (field.type === "boolean") {
    return (
      <div className="flex flex-col gap-1">
        <Toggle checked={Boolean(value)} onChange={onChange} label={field.label} />
        <span className="text-xs text-ink-500">
          {field.help} {source}
        </span>
        {clear}
      </div>
    );
  }
  if (field.type === "select") {
    return (
      <div className="flex flex-col gap-2">
        <label htmlFor={`int-${field.key}`} className="text-sm font-medium text-cocoa-900">
          {field.label}
          {source}
        </label>
        <select id={`int-${field.key}`} value={value} onChange={(e) => onChange(e.target.value)} className="h-[52px] rounded-md border border-sand-400 bg-white px-3 text-sm">
          {field.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        {field.help && <span className="text-xs text-ink-500">{field.help}</span>}
        {clear}
      </div>
    );
  }
  const type = field.secret ? "password" : field.type === "email" ? "email" : field.type === "url" ? "url" : "text";
  const placeholder = field.secret ? (field.isSet ? "•••••••• (set — leave blank to keep)" : "Not set") : field.optional ? "Optional" : "";
  return (
    <div className="flex flex-col gap-1">
      <Field
        id={`int-${field.key}`}
        label={
          <>
            {field.label}
            {source}
          </>
        }
        type={type}
        value={value}
        placeholder={placeholder}
        autoComplete={field.secret ? "new-password" : "off"}
        spellCheck={false}
        inputMode={field.type === "number" || field.type === "pincode" ? "numeric" : undefined}
        onChange={(e) => onChange(e.target.value)}
        hint={field.help ?? undefined}
        error={error}
      />
      <span className="flex flex-wrap gap-3">
        {field.generate && (
          <button type="button" onClick={onGenerate} className="inline-flex items-center gap-1 text-xs font-semibold text-gold-700">
            <KeyRound className="h-3.5 w-3.5" aria-hidden="true" /> Generate a token
          </button>
        )}
        {clear}
      </span>
    </div>
  );
}

// Admin → Settings → Integrations: Shiprocket and India Post credentials and options.
// Saved values override the server environment and apply within a minute on every API instance.
export function IntegrationSettings() {
  const { toast } = useToast();
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState({});
  const [cleared, setCleared] = useState(() => new Set());
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});
  const [busy, setBusy] = useState("");
  const [tests, setTests] = useState({});
  const [showAdvanced, setShowAdvanced] = useState(false);

  const load = (d) => {
    setData(d);
    setDraft(initialDraft(d.fields));
    setCleared(new Set());
  };

  useEffect(() => {
    api("/api/admin/integrations")
      .then(load)
      .catch((err) => setError(err.message));
  }, []);

  if (!data) return error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-96" />;

  async function save(groupId) {
    const fields = data.fields.filter((f) => f.group === groupId);
    const values = changesFrom(fields, draft, cleared);
    if (!Object.keys(values).length) {
      toast({ message: "Nothing to save." });
      return;
    }
    setBusy(`save-${groupId}`);
    setError("");
    setFieldErrors({});
    try {
      const d = await api("/api/admin/integrations", { method: "PUT", body: { values } });
      // Keep unsaved edits in the other section.
      const other = Object.fromEntries(Object.entries(draft).filter(([k]) => !fields.some((f) => f.key === k)));
      setData(d);
      setDraft({ ...initialDraft(d.fields), ...other });
      setCleared(new Set());
      toast({ message: "Saved. The change applies straight away." });
    } catch (err) {
      setError(err.message);
      setFieldErrors(Object.fromEntries((err.details ?? []).map((x) => [x.path, x.message])));
    } finally {
      setBusy("");
    }
  }

  async function test(group) {
    setBusy(`test-${group.id}`);
    setTests((t) => ({ ...t, [group.id]: null }));
    try {
      const res = await api(`/api/admin/integrations/${group.test}/test`, { method: "POST" });
      setTests((t) => ({ ...t, [group.id]: res }));
    } catch (err) {
      setTests((t) => ({ ...t, [group.id]: { ok: false, message: err.message } }));
    } finally {
      setBusy("");
    }
  }

  async function generate(key) {
    try {
      const { token } = await api("/api/admin/integrations/webhook-token", { method: "POST" });
      setDraft((d) => ({ ...d, [key]: token }));
      await navigator.clipboard?.writeText(token).catch(() => {});
      toast({ message: "Token generated and copied. Paste it into Shiprocket, then save here." });
    } catch (err) {
      setError(err.message);
    }
  }

  const copy = async (text) => {
    await navigator.clipboard?.writeText(text).catch(() => {});
    toast({ message: "Copied." });
  };

  const st = data.status;
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-ink-700">
        Values saved here override the server environment (BE/.env) and apply within a minute without a restart. Passwords and tokens are stored encrypted and are never shown again.
        {!data.encryption.dedicatedKey && " Tip: set SETTINGS_ENCRYPTION_KEY on the server so rotating the JWT secret doesn’t require re-entering them."}
      </p>
      <ErrorNote>{error}</ErrorNote>
      {GROUPS.map((group) => {
        const fields = data.fields.filter((f) => f.group === group.id && (showAdvanced || !f.advanced));
        const result = tests[group.id];
        return (
          <Panel
            key={group.id}
            title={group.title}
            actions={
              group.id === "shiprocket" ? (
                <span className="flex flex-wrap gap-3">
                  <StatusLine ok={st.shiprocket.configured}>{st.shiprocket.configured ? "Connected" : "Not set up"}</StatusLine>
                  <StatusLine ok={st.shiprocket.webhook}>Webhook token</StatusLine>
                </span>
              ) : (
                <span className="flex flex-wrap gap-3">
                  <StatusLine ok={st.indiaPost.enabled}>{st.indiaPost.enabled ? "On" : "Off"}</StatusLine>
                  <StatusLine ok={st.indiaPost.api}>Contract API</StatusLine>
                </span>
              )
            }
          >
            <form
              aria-label={`${group.title} settings`}
              className="flex flex-col gap-5 p-5"
              onSubmit={(e) => {
                e.preventDefault();
                save(group.id);
              }}
            >
              {group.id === "shiprocket" && (
                <div className="flex flex-col gap-1 rounded-md border border-sand-400 bg-cream-50 p-3 text-sm">
                  <span className="text-ink-700">Tracking webhook URL (Shiprocket → Settings → API → Webhooks):</span>
                  <span className="flex items-center gap-2">
                    <code className="break-all font-mono text-xs">{data.webhooks.shiprocket}</code>
                    <button type="button" onClick={() => copy(data.webhooks.shiprocket)} className="text-gold-700" aria-label="Copy the Shiprocket webhook URL">
                      <Copy className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </span>
                </div>
              )}
              <div className="grid gap-5 md:grid-cols-2">
                {fields.map((f) => (
                  <SettingField
                    key={f.key}
                    field={f}
                    value={draft[f.key]}
                    error={fieldErrors[f.key]}
                    cleared={cleared.has(f.key)}
                    onChange={(v) => setDraft((d) => ({ ...d, [f.key]: v }))}
                    onClear={() =>
                      setCleared((c) => {
                        const n = new Set(c);
                        if (n.has(f.key)) n.delete(f.key);
                        else n.add(f.key);
                        return n;
                      })
                    }
                    onGenerate={() => generate(f.key)}
                  />
                ))}
              </div>
              {group.id === "indiaPost" && (
                <button type="button" onClick={() => setShowAdvanced((s) => !s)} className="self-start text-xs font-semibold text-gold-700">
                  {showAdvanced ? "Hide API addresses" : "Show API addresses"}
                </button>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" size="sm" variant="brown" disabled={Boolean(busy)}>
                  {busy === `save-${group.id}` ? "Saving…" : `Save ${group.title}`}
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => test(group)} className="gap-1.5">
                  <PlugZap className="h-3.5 w-3.5" aria-hidden="true" />
                  {busy === `test-${group.id}` ? "Testing…" : "Test connection"}
                </Button>
                <span className="text-xs text-ink-500">Save first — the test uses the saved settings.</span>
              </div>
              {result && (
                <div role="status" className={result.ok ? "rounded-md border border-leaf-800/30 bg-cream-50 px-3 py-2 text-sm" : "rounded-md border border-danger-600/30 bg-danger-50 px-3 py-2 text-sm text-danger-600"}>
                  <p>{result.message}</p>
                  {result.pickupLocations?.length > 0 && <p className="text-xs text-ink-500">Pickup addresses in Shiprocket: {result.pickupLocations.join(", ")}</p>}
                  {result.serviceability && !result.serviceability.ok && <p className="text-xs">Serviceability check failed: {result.serviceability.message}</p>}
                </div>
              )}
            </form>
          </Panel>
        );
      })}
      {data.updatedAt && <p className="text-xs text-ink-500">Last saved {formatDateTime(data.updatedAt)}.</p>}
    </div>
  );
}
