import { useEffect, useRef, useState } from "react";

import { supabase } from "../lib/supabase";
import styles from "./AdminPage.module.css";

// Two-step sign-in for the admin account (supabase/0004_admin_two_step.sql).
// After the password, the admin enters a 6-digit code from an authenticator
// app; until then the database grants the account nothing. Supabase emits a
// new session once a code is accepted, and AdminPage re-checks from there.

const friendlyError = (err) =>
  /invalid|expired/i.test(err.message) ? "That code didn't work. Wait for a new one in the app and try again." : err.message;

// "data:image/svg+xml;..." is returned as-is; bare SVG markup becomes one.
const qrSrc = (qr) => (qr.startsWith("data:") ? qr : `data:image/svg+xml;utf-8,${encodeURIComponent(qr)}`);

function CodeField({ value, onChange, autoFocus }) {
  return (
    <label className={styles.field}>
      <span className={styles.label}>6-digit code</span>
      <input
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))}
        autoFocus={autoFocus}
        required
      />
    </label>
  );
}

// Already set up: just ask for the current code.
export function VerifyCode({ factorId, onError }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
    setBusy(false);
    if (error) {
      setCode("");
      onError(friendlyError(error));
    }
  };

  return (
    <form className={styles.loginCard} onSubmit={submit}>
      <h1 className={styles.loginTitle}>Enter your code</h1>
      <p className={styles.loginSub}>Open your authenticator app and enter the code for Where DaBus Stay Admin.</p>
      <CodeField value={code} onChange={setCode} autoFocus />
      <button type="submit" className={`${styles.primaryBtn} ${styles.fullWidth}`} disabled={busy || code.length !== 6}>
        {busy ? "Checking…" : "Continue"}
      </button>
    </form>
  );
}

// First time: register an authenticator app, then confirm it with a code.
export function SetUpTwoStep({ onError }) {
  const [enrollment, setEnrollment] = useState(null); // { id, qr, secret }
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    // Once per mount (StrictMode re-runs effects in dev; refs survive that).
    if (started.current) return;
    started.current = true;
    (async () => {
      // A setup abandoned earlier leaves an unconfirmed authenticator behind;
      // clear it so this one starts clean.
      const { data: list } = await supabase.auth.mfa.listFactors();
      for (const f of list?.all || []) {
        if (f.factor_type === "totp" && f.status === "unverified") await supabase.auth.mfa.unenroll({ factorId: f.id });
      }
      const { data, error } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        // The name shown in the authenticator app. Without it Supabase uses
        // the project's Site URL, which reads as "localhost:3000" by default.
        issuer: "WhereDaBusStay Admin",
        friendlyName: `Admin ${new Date().toISOString().slice(0, 16).replace("T", " ")}`,
      });
      if (error) return onError(`Couldn't start setup: ${error.message}`);
      setEnrollment({ id: data.id, qr: qrSrc(data.totp.qr_code), secret: data.totp.secret });
    })();
  }, [onError]);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: enrollment.id, code });
    setBusy(false);
    if (error) {
      setCode("");
      onError(friendlyError(error));
    }
  };

  return (
    <form className={styles.loginCard} onSubmit={submit}>
      <h1 className={styles.loginTitle}>Set up two-step sign-in</h1>
      <p className={styles.loginSub}>
        The admin account needs a code from an authenticator app (Google Authenticator, 1Password, Authy…) as well as
        your password. Scan this with the app, then enter the code it shows.
      </p>
      {enrollment ? (
        <>
          <img src={enrollment.qr} alt="QR code to scan with your authenticator app" className={styles.qr} />
          {showSecret ? (
            <code className={styles.secret}>{enrollment.secret}</code>
          ) : (
            <button type="button" className={styles.linkBtn} onClick={() => setShowSecret(true)}>
              Can't scan? Show the setup key
            </button>
          )}
          <CodeField value={code} onChange={setCode} />
          <button type="submit" className={`${styles.primaryBtn} ${styles.fullWidth}`} disabled={busy || code.length !== 6}>
            {busy ? "Checking…" : "Turn on two-step sign-in"}
          </button>
        </>
      ) : (
        <p className={styles.empty}>Preparing…</p>
      )}
    </form>
  );
}
