import { useState } from "react";

import { supabase } from "../lib/supabase";
import styles from "./AdminPage.module.css";

// Keep in step with Authentication -> password settings in Supabase, which is
// what actually enforces it; this just catches short passwords early.
export const MIN_PASSWORD = 12;

// "Forgot password?" — emails a reset link that comes back to /admin. The
// message is the same whether or not the email has an account, so the form
// can't be used to find out who's an editor.
export function ForgotPasswordForm({ onBack, onError }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/admin`,
    });
    setBusy(false);
    if (error) return onError(/rate limit/i.test(error.message) ? "Too many emails sent — try again in a while." : error.message);
    setSent(true);
  };

  return (
    <form className={styles.loginCard} onSubmit={submit}>
      <img src="/dabus-icon-128.png" alt="" className={styles.loginIcon} />
      <h1 className={styles.loginTitle}>Reset your password</h1>
      {sent ? (
        <p className={styles.loginSub}>
          If <strong>{email.trim()}</strong> has an account, a reset link is on its way. It works once and expires
          soon, so use it from this device.
        </p>
      ) : (
        <>
          <p className={styles.loginSub}>Enter your email and we'll send you a link to choose a new password.</p>
          <label className={styles.field}>
            <span className={styles.label}>Email</span>
            <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </label>
          <button type="submit" className={`${styles.primaryBtn} ${styles.fullWidth}`} disabled={busy}>
            {busy ? "Sending…" : "Send reset link"}
          </button>
        </>
      )}
      <button type="button" className={styles.linkBtn} onClick={onBack}>
        Back to sign in
      </button>
    </form>
  );
}

// Shown after opening an invite or reset link: the link signed them in, now
// they pick the password they'll use from here on.
export function ChoosePassword({ mode, email, onDone, onError }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);

  const tooShort = password.length < MIN_PASSWORD;
  const mismatch = confirm.length > 0 && confirm !== password;

  const submit = async (e) => {
    e.preventDefault();
    if (tooShort || password !== confirm) return;
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (error) return onError(error.message);
    onDone();
  };

  return (
    <form className={styles.loginCard} onSubmit={submit}>
      <img src="/dabus-icon-128.png" alt="" className={styles.loginIcon} />
      <h1 className={styles.loginTitle}>{mode === "invite" ? "Choose your password" : "Choose a new password"}</h1>
      <p className={styles.loginSub}>
        {mode === "invite" ? "Welcome! " : ""}Use at least {MIN_PASSWORD} characters. A password manager can make and
        remember one for you.
      </p>
      {/* Lets password managers save the new password under the right email. */}
      <input type="email" autoComplete="username" value={email || ""} readOnly hidden />
      <label className={styles.field}>
        <span className={styles.label}>New password</span>
        <input
          type="password"
          autoComplete="new-password"
          minLength={MIN_PASSWORD}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
          required
        />
      </label>
      <label className={styles.field}>
        <span className={styles.label}>Type it again</span>
        <input
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          aria-invalid={mismatch}
          required
        />
        {mismatch && <span className={styles.fieldError}>The two passwords don't match.</span>}
      </label>
      <button
        type="submit"
        className={`${styles.primaryBtn} ${styles.fullWidth}`}
        disabled={busy || tooShort || confirm !== password}
      >
        {busy ? "Saving…" : "Save password"}
      </button>
    </form>
  );
}
