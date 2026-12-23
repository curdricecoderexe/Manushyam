import { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { useAuth } from "../../auth/context";
import { Field } from "../../components/ui/primitives";
import { Button } from "../../components/ui/button";
import { Seo } from "../../components/Seo";
import { OtpStep } from "./OtpStep";

// Team sign-in at /admin-login#<ADMIN_LOGIN_KEY>. The key sits in the URL fragment, so the browser never sends
// it to a server, a Referer header or analytics; only this page reads it and posts it with the credentials.
// The API checks it (a wrong key answers 404); without a plausible key this page is just a 404.
const KEY_SHAPE = /^[A-Za-z0-9_-]{32,128}$/;

export default function AdminLogin() {
  const { adminLogin, verifyLogin } = useAuth();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const key = hash.slice(1);
  const [form, setForm] = useState({ email: "", password: "" });
  const [errors, setErrors] = useState({});
  const [challenge, setChallenge] = useState(null);
  const [busy, setBusy] = useState(false);

  if (!KEY_SHAPE.test(key)) return <Navigate to="/not-found" replace />;

  const done = () => navigate("/admin", { replace: true });

  async function submit(e) {
    e.preventDefault();
    const next = {};
    if (!/^\S+@\S+\.\S+$/.test(form.email)) next.email = "Enter a valid email address";
    if (!form.password) next.password = "Enter your password";
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      const data = await adminLogin({ key, ...form });
      if (data.otpRequired) setChallenge(data);
      else done();
    } catch (err) {
      // A wrong key looks like any other failed sign-in.
      setErrors(err.status === 404 ? { form: "Email or password is incorrect." } : { form: err.message, ...err.fieldErrors });
    } finally {
      setBusy(false);
    }
  }

  if (challenge) {
    return (
      <OtpStep
        challengeId={challenge.challengeId}
        email={challenge.email}
        onBack={() => setChallenge(null)}
        onVerify={async (code) => {
          await verifyLogin({ challengeId: challenge.challengeId, code });
          done();
        }}
      />
    );
  }

  return (
    <>
      <Seo title="Team sign in" noindex />
      <form onSubmit={submit} noValidate className="flex flex-col gap-5">
        <div>
          <h1 className="mb-1.5 text-[32px] leading-tight">Team sign in</h1>
          <p className="text-ink-500">For ManushyaM staff and admins.</p>
        </div>
        {errors.form && <p role="alert" className="rounded-md border border-danger-600/30 bg-danger-50 px-4 py-3 text-sm text-danger-600">{errors.form}</p>}
        <Field label="Email" type="email" autoComplete="username" value={form.email} error={errors.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <Field label="Password" type="password" autoComplete="current-password" value={form.password} error={errors.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        <Button type="submit" variant="brown" size="lg" disabled={busy}>
          {busy ? "Checking…" : "Continue"}
        </Button>
        <p className="text-center text-[13px] text-ink-500">We’ll email a 6-digit code to verify it’s you.</p>
      </form>
    </>
  );
}
