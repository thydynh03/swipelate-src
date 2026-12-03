// Settings → Account: sign in to Swipelate with an emailed code, see the plan,
// upgrade to Pro. Translation stays free; Pro is only for AI rewriting.
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Account as AccountInfo, LANGUAGES, Settings as Config } from "./types";
import { useT } from "./i18n";

type Props = {
  config: Config;
  t: ReturnType<typeof useT>;
  applyPreferences?: (patch: Partial<Config>) => Promise<unknown>;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function Account({ config, t, applyPreferences }: Props) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const requestSeq = useRef(0);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [account, setAccount] = useState<AccountInfo | null>(null);

  const signedIn = !!config.account_email;
  const emailValid = EMAIL_RE.test(email.trim());

  const refresh = async () => {
    const seq = ++requestSeq.current;
    setError("");
    try {
      const fresh = await invoke<AccountInfo>("account_me");
      if (seq !== requestSeq.current) return;
      setAccount(fresh);
    } catch (e) {
      if (seq !== requestSeq.current) return;
      setError(String(e));
    }
  };

  useEffect(() => {
    if (signedIn) {
      void refresh();
    } else {
      requestSeq.current += 1;
      setAccount(null);
    }
    return () => {
      requestSeq.current += 1;
    };
  }, [config.account_email]);

  const run = async (work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(String(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const sendCode = () =>
    run(async () => {
      await invoke("account_start", { email });
      setSent(true);
    });

  const verify = () =>
    run(async () => {
      const signed = await invoke<AccountInfo>("account_verify", { email, code });
      setAccount(signed);
      setSent(false);
      setCode("");
      if (signed.signed_out) setNote(t.account_signed_out(signed.signed_out));
    });

  const checkout = (plan: "month" | "year" | "topup") =>
    run(async () => {
      await invoke("account_checkout", { plan });
      setNote(t.account_checkout_opened);
    });

  const logout = () =>
    run(async () => {
      // Invalidate any in-flight refresh() so it cannot restore the signed-out account.
      requestSeq.current += 1;
      setAccount(null);
      setNote("");
      await invoke("account_logout");
    });

  const [promo, setPromo] = useState("");
  const redeem = () =>
    run(async () => {
      const updated = await invoke<AccountInfo>("account_redeem", { code: promo });
      setAccount(updated);
      setPromo("");
      setNote(t.account_promo_done);
    });

  const preferences = (upload: boolean) =>
    run(async () => {
      const remote = await invoke<{ target_language: string | null; excluded_apps: string[] | null }>(
        "account_preferences", { upload },
      );
      if (upload) {
        setNote(t.account_prefs_uploaded);
        return;
      }
      const patch: Partial<Config> = {};
      if (remote.target_language && LANGUAGES.some(([code]) => code === remote.target_language)) {
        patch.primary_lang = remote.target_language;
        if (remote.target_language === config.secondary_lang && remote.target_language !== config.primary_lang) {
          patch.secondary_lang = config.primary_lang;
        }
      }
      if (remote.excluded_apps) patch.excluded_apps = remote.excluded_apps;
      if (!Object.keys(patch).length) {
        setNote(t.account_prefs_empty);
        return;
      }
      await applyPreferences?.(patch);
      setNote(t.account_prefs_applied);
    });

  if (!signedIn) {
    return (
      <div className="card-box">
        <h3>
          <span>{t.account_title}</span>
        </h3>
        <p className="hint">{t.account_intro}</p>
        <ul className="plans">
          <li>{t.account_plan_free}</li>
          <li>{t.account_plan_key}</li>
          <li>{t.account_plan_pro}</li>
        </ul>
        <label className="row">
          <span>Email</span>
          <input type="email" value={email} disabled={sent || busy} onChange={(e) => { setEmail(e.target.value); setError(""); }} onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (!busy && !sent && emailValid) void sendCode();
            }
          }} placeholder="ban@congty.com" />
        </label>
        {!sent ? (
          <button className="primary" disabled={busy || !emailValid} onClick={sendCode}>
            {t.account_send_code}
          </button>
        ) : (
          <>
            <p className="hint">{t.account_code_sent(email)}</p>
            <label className="row">
              <span>{t.account_code}</span>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                disabled={busy}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    if (!busy && code.length === 6) void verify();
                  }
                }}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              />
            </label>
            <button className="primary" disabled={busy || code.length !== 6} onClick={verify}>
              {t.account_sign_in}
            </button>
            <button className="link" disabled={busy} onClick={() => {
              setSent(false);
              setCode("");
              setError("");
            }}>
              {t.account_change_email}
            </button>
          </>
        )}
        {error && <p className="error">{error}</p>}
      </div>
    );
  }

  const pro = account?.plan === "pro";
  const grace = !pro && !!account?.grace_until;
  const locale = config.app_language === "en" ? "en-US" : "vi-VN";
  const day = (iso?: string | null) => {
    if (!iso?.trim()) return "";
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(locale);
  };
  const count = (n: number) => n.toLocaleString(config.app_language === "en" ? "en-US" : "vi-VN");
  return (
    <div className="card-box">
      <h3>
        <span>{config.account_email}</span>
        <span className={pro ? "badge-tag success" : "badge-tag"}>{pro ? "Pro" : t.account_free}</span>
      </h3>
      {account && (
        <dl className="account-facts">
          {pro && day(account.pro_until) && (
            <div>
              <dt>{t.account_until}</dt>
              <dd>{day(account.pro_until)}</dd>
            </div>
          )}
          {grace && day(account.grace_until) && (
            <div>
              <dt>{t.account_grace_until}</dt>
              <dd>{day(account.grace_until!)}</dd>
            </div>
          )}
          <div>
            <dt>{pro || grace ? t.account_left_month : t.account_trial_left}</dt>
            <dd>{pro || grace ? `${count(account.remaining)} / ${count(account.monthly_limit)}` : account.trial_left}</dd>
          </div>
          {(pro || grace) && account.daily_limit != null && account.daily_left != null && (
            <div>
              <dt>{t.account_left_today}</dt>
              <dd>{`${count(account.daily_left)} / ${count(account.daily_limit)}`}</dd>
            </div>
          )}
          {pro && day(account.resets_at) && (
            <div>
              <dt>{t.account_resets}</dt>
              <dd>{day(account.resets_at)}</dd>
            </div>
          )}
        </dl>
      )}
      {pro && !!account?.topup && <p className="hint">{t.account_topup_count(count(account.topup))}</p>}
      <p className="hint">{grace ? t.account_grace_hint : pro ? t.account_renew_hint : t.account_upgrade_hint}</p>
      <p className="hint">{t.account_rules}</p>
      {account?.pro_only && !account.pro_only.polish && <p className="hint">{t.account_polish_free}</p>}
      {account?.pro_only?.live && !pro && !grace && <p className="hint">{t.account_live_pro}</p>}
      <div className="account-actions">
        <button className="primary" disabled={busy} onClick={() => checkout("month")}>
          {t.account_buy_month}
        </button>
        <button className="primary" disabled={busy} onClick={() => checkout("year")}>
          {t.account_buy_year}
        </button>
        {pro && (
          <button disabled={busy} title={t.account_topup_hint} onClick={() => checkout("topup")}>
            {t.account_buy_topup}
          </button>
        )}
        <button disabled={busy} onClick={refresh}>
          {t.account_refresh}
        </button>
        <button disabled={busy} onClick={logout}>
          {t.account_sign_out}
        </button>
      </div>
      <label className="row promo">
        <span>{t.account_promo}</span>
        <input value={promo} maxLength={40} onChange={(e) => setPromo(e.target.value)} onKeyDown={(e) => e.key === "Enter" && promo.trim() && redeem()} />
        <button disabled={busy || !promo.trim()} onClick={redeem}>
          {t.account_promo_apply}
        </button>
      </label>
      {applyPreferences && (
        <>
          <p className="hint">{t.account_prefs_help}</p>
          <div className="account-actions">
            <button disabled={busy} onClick={() => preferences(true)}>{t.account_prefs_upload}</button>
            <button disabled={busy} onClick={() => preferences(false)}>{t.account_prefs_download}</button>
          </div>
        </>
      )}
      {note && <p className="hint">{note}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
