import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Download, UserPlus } from "lucide-react";
import { AdminPage, Panel } from "../../components/admin/AdminPage";
import { DataTable, ErrorNote, FilterSelect, Pager, SearchInput } from "../../components/admin/controls";
import { UserPanel } from "../../components/admin/UserDetail";
import { useUrlParams } from "../../lib/admin";
import { Dialog } from "../../components/ui/Dialog";
import { Field, Skeleton, StatusPill } from "../../components/ui/primitives";
import { Button } from "../../components/ui/button";
import { useToast } from "../../toast/context";
import { api } from "../../lib/api";
import { downloadExcel, today } from "../../lib/exporters";
import { formatDate } from "../../lib/orders";
import { formatPaise } from "../../lib/cn";
import { ROLE_LABEL, ROLE_TONE, statusOf } from "../../lib/users";

function NewUserForm({ onCreated }) {
  const [v, setV] = useState({ name: "", email: "", phone: "", role: "customer" });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const bind = (k) => ({ value: v[k], onChange: (e) => setV((s) => ({ ...s, [k]: e.target.value })), error: errors[k] });
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setErrors({});
    try {
      const { user } = await api("/api/admin/users", { method: "POST", body: { name: v.name, email: v.email, role: v.role, ...(v.phone.trim() ? { phone: v.phone.trim() } : {}) } });
      onCreated(user);
    } catch (err) {
      setErrors(err.fieldErrors);
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <form aria-label="New user" onSubmit={submit} className="flex flex-col gap-4 p-5">
      <Field label="Full name" required {...bind("name")} />
      <Field label="Email" type="email" required {...bind("email")} />
      <Field label="Mobile (optional)" inputMode="numeric" maxLength={10} {...bind("phone")} />
      <FilterSelect label="Role" value={v.role} onChange={(role) => setV((s) => ({ ...s, role }))} options={Object.entries(ROLE_LABEL)} />
      <p className="text-sm text-ink-500">We’ll email them a link to choose their own password. Staff and admins confirm every sign-in with an emailed code.</p>
      <ErrorNote>{error}</ErrorNote>
      <Button type="submit" variant="brown" size="sm" disabled={busy}>
        Create account
      </Button>
    </form>
  );
}

async function exportUsers({ role, status, q }) {
  const users = [];
  for (let page = 1; page <= 100; page += 1) {
    const qs = new URLSearchParams({ page: String(page), limit: "100", ...(role ? { role } : {}), ...(status ? { status } : {}), ...(q ? { q } : {}) });
    const d = await api(`/api/admin/users?${qs}`);
    users.push(...d.users);
    if (page >= d.pages) break;
  }
  await downloadExcel(
    `manushyam-users-${today()}.xlsx`,
    [
      { header: "Name", value: (u) => u.name, width: 26 },
      { header: "Email", value: (u) => u.email, width: 32 },
      { header: "Mobile", value: (u) => u.phone, width: 14 },
      { header: "Role", value: (u) => ROLE_LABEL[u.role], width: 11 },
      { header: "Status", value: (u) => statusOf(u).label, width: 11 },
      { header: "Orders", value: (u) => u.orders, type: Number, width: 9 },
      { header: "Spent (₹)", value: (u) => u.spent / 100, type: Number, format: "#,##0.00", width: 13 },
      { header: "Joined", value: (u) => new Date(u.createdAt), type: Date, format: "dd/mm/yyyy", width: 12 },
      { header: "Last sign-in", value: (u) => (u.lastLoginAt ? new Date(u.lastLoginAt) : null), type: Date, format: "dd/mm/yyyy", width: 13 },
    ],
    users
  );
  return users.length;
}

export default function Users() {
  const { toast } = useToast();
  const { get, setParam } = useUrlParams();
  const q = get("q");
  const role = get("role");
  const status = get("status");
  const page = Number(get("page", "1"));
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState(null);
  const [creating, setCreating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const commitQ = useCallback((v) => setParam("q", v), [setParam]);

  useEffect(() => {
    let cancelled = false;
    const qs = new URLSearchParams({ page: String(page), ...(q ? { q } : {}), ...(role ? { role } : {}), ...(status ? { status } : {}) });
    api(`/api/admin/users?${qs}`)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        setError("");
      })
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [q, role, status, page, reloadKey]);

  async function onExport() {
    setExporting(true);
    try {
      toast({ message: `Exported ${await exportUsers({ role, status, q })} accounts.` });
    } catch (err) {
      toast({ message: err.message || "Export failed.", tone: "error" });
    } finally {
      setExporting(false);
    }
  }

  const opened = data?.users.find((u) => u.id === openId);
  return (
    <AdminPage
      title="Users"
      subtitle={data ? `${data.counts.customer ?? 0} customers · ${data.counts.staff ?? 0} staff · ${data.counts.admin ?? 0} admins` : undefined}
      actions={
        <>
          <Button variant="outline" size="sm" onClick={onExport} disabled={exporting}>
            <Download className="h-4 w-4" aria-hidden="true" /> {exporting ? "Exporting…" : "Export to Excel"}
          </Button>
          <Button variant="brown" size="sm" onClick={() => setCreating(true)}>
            <UserPlus className="h-4 w-4" aria-hidden="true" /> New user
          </Button>
        </>
      }
    >
      <div className="flex flex-wrap items-end gap-3">
        <SearchInput id="user-search" label="Search users" value={q} onCommit={commitQ} placeholder="Name, email or mobile" />
        <FilterSelect label="Role" value={role} onChange={(v) => setParam("role", v)} options={[["", "All roles"], ...Object.entries(ROLE_LABEL)]} />
        <FilterSelect
          label="Status"
          value={status}
          onChange={(v) => setParam("status", v)}
          options={[
            ["", "All"],
            ["active", "Active"],
            ["inactive", "Inactive"],
            ["blocked", "Blocked"],
            ["deleted", "Deleted"],
          ]}
        />
      </div>
      <ErrorNote>{error}</ErrorNote>
      <Panel>
        {!data ? (
          <Skeleton className="m-5 h-64" />
        ) : data.users.length === 0 ? (
          <p className="p-8 text-center text-ink-500">No accounts match.</p>
        ) : (
          <DataTable caption="Accounts" head={["Name", "Role", "Status", { label: "Orders", className: "text-right" }, { label: "Spent", className: "text-right" }, "Joined"]}>
            {data.users.map((u) => {
              const st = statusOf(u);
              return (
                <tr key={u.id}>
                  <td>
                    <button type="button" onClick={() => setOpenId(u.id)} className="inline-flex min-h-[32px] min-w-[32px] items-center text-left font-medium text-cocoa-900 hover:text-gold-700">
                      {u.name}
                    </button>
                    <span className="block break-all text-xs text-ink-500">{u.email}</span>
                    <Link to={`/admin/users/${u.id}`} className="mt-0.5 inline-flex min-h-[28px] items-center text-xs font-semibold text-gold-700">
                      Full profile →
                    </Link>
                  </td>
                  <td>
                    <StatusPill tone={ROLE_TONE[u.role]}>{ROLE_LABEL[u.role]}</StatusPill>
                  </td>
                  <td>
                    <StatusPill tone={st.tone}>{st.label}</StatusPill>
                  </td>
                  <td className="text-right tabular-nums">{u.orders}</td>
                  <td className="text-right tabular-nums">{formatPaise(u.spent)}</td>
                  <td className="text-ink-700">{formatDate(u.createdAt)}</td>
                </tr>
              );
            })}
          </DataTable>
        )}
      </Panel>
      {data && <Pager page={data.page} pages={data.pages} onPage={(p) => setParam("page", String(p))} />}

      <Dialog open={Boolean(openId)} onClose={() => setOpenId(null)} title={opened?.name ?? "Account"} side="right" className="admin-scope w-full max-w-[720px] overflow-y-auto">
        {openId && <UserPanel key={openId} userId={openId} onChanged={() => setReloadKey((k) => k + 1)} />}
      </Dialog>
      <Dialog open={creating} onClose={() => setCreating(false)} title="New user" side="right" className="admin-scope">
        {creating && (
          <NewUserForm
            onCreated={(user) => {
              setCreating(false);
              setReloadKey((k) => k + 1);
              toast({ message: `Account created for ${user.email}. We’ve emailed them.` });
            }}
          />
        )}
      </Dialog>
    </AdminPage>
  );
}
