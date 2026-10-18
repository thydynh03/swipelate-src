// Settings → Account: sign in to Swipelate with an emailed code, see the plan,
// upgrade to Pro. Translation stays free; Pro is only for AI rewriting.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Account as AccountInfo, Settings as Config } from "./types";
import { useT } from "./i18n";

type Props = {
  config: Config;
  t: ReturnType<typeof useT>;
};

export default function Account({ config, t }: Props) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [account, setAccount] = useState<AccountInfo | null>(null);

  const signedIn = !!config.account_email;

  const refresh = async () => {
    setError("");
    try {
      setAccount(await invoke<AccountInfo>("account_me"));
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => {
    if (signedIn) refresh();
    else setAccount(null);
  }, [config.account_email]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(String(e));
    } finally {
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
      setAccount(await invoke<AccountInfo>("account_verify", { email, code }));
      setSent(false);
      setCode("");
    });

  const checkout = (plan: "month" | "year") =>
    run(async () => {
      await invoke("account_checkout", { plan });
      setNote(t.account_checkout_opened);
    });

  const logout = () => run(() => invoke("account_logout"));

  const [promo, setPromo] = useState("");
  const redeem = () =>
    run(async () => {
      const updated = await invoke<AccountInfo>("account_redeem", { code: promo });
      setAccount(updated);
      setPromo("");
      setNote(t.account_promo_done);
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
          <input type="email" value={email} disabled={sent} onChange={(e) => setEmail(e.target.value)} placeholder="ban@congty.com" />
        </label>
        {!sent ? (
          <button className="primary" disabled={busy || !email.includes("@")} onClick={sendCode}>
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
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              />
            </label>
            <button className="primary" disabled={busy || code.length !== 6} onClick={verify}>
              {t.account_sign_in}
            </button>
            <button className="link" onClick={() => setSent(false)}>
              {t.account_change_email}
            </button>
          </>
        )}
        {error && <p className="error">{error}</p>}
      </div>
    );
  }

  const pro = account?.plan === "pro";
  return (
    <div className="card-box">
      <h3>
        <span>{config.account_email}</span>
        <span className={pro ? "badge-tag success" : "badge-tag"}>{pro ? "Pro" : t.account_free}</span>
      </h3>
      {account && (
        <dl className="account-facts">
          {pro && (
            <div>
              <dt>{t.account_until}</dt>
              <dd>{new Date(account.pro_until).toLocaleDateString(config.app_language === "en" ? "en-GB" : "vi-VN")}</dd>
            </div>
          )}
          <div>
            <dt>{pro ? t.account_left_month : t.account_trial_left}</dt>
            <dd>{pro ? `${account.remaining} / ${account.monthly_limit}` : account.trial_left}</dd>
          </div>
        </dl>
      )}
      <p className="hint">{pro ? t.account_renew_hint : t.account_upgrade_hint}</p>
      <div className="account-actions">
        <button className="primary" disabled={busy} onClick={() => checkout("month")}>
          {t.account_buy_month}
        </button>
        <button className="primary" disabled={busy} onClick={() => checkout("year")}>
          {t.account_buy_year}
        </button>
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
      {note && <p className="hint">{note}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
