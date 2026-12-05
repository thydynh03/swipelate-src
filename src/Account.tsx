// Settings → Account: sign in to Swipelate with an emailed code, see the plan,
// upgrade to Pro right inside the app via SePay VietQR (with browser fallback),
// and submit refund requests with QR image or bank details.
import { ChangeEvent, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Account as AccountInfo,
  CheckoutSession,
  LANGUAGES,
  MyPayments,
  OrderStatus,
  RefundRequestItem,
  Settings as Config,
} from "./types";
import { useT } from "./i18n";

type Props = {
  config: Config;
  t: ReturnType<typeof useT>;
  applyPreferences?: (patch: Partial<Config>) => Promise<unknown>;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_QR_DATA_URL_LEN = 430_000;

async function compressQrFile(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
    throw new Error("INVALID_TYPE");
  }
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("READ_FAILED"));
    reader.readAsDataURL(file);
  });
  if (rawDataUrl.length <= 220_000) return rawDataUrl;

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("DECODE_FAILED"));
    el.src = rawDataUrl;
  });
  const maxDim = 640;
  const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
  const width = Math.max(1, Math.round((img.width || 1) * scale));
  const height = Math.max(1, Math.round((img.height || 1) * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return rawDataUrl;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  for (const quality of [0.88, 0.76, 0.62]) {
    const out = canvas.toDataURL("image/jpeg", quality);
    if (out.length <= MAX_QR_DATA_URL_LEN) return out;
  }
  return canvas.toDataURL("image/jpeg", 0.5);
}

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

  // In-app SePay VietQR checkout state
  const [activePay, setActivePay] = useState<CheckoutSession | null>(null);
  const [payStatus, setPayStatus] = useState<"pending" | "paid">("pending");
  const [payNote, setPayNote] = useState("");
  const [payChecking, setPayChecking] = useState(false);
  const [qrBroken, setQrBroken] = useState(false);
  const [qrRetrying, setQrRetrying] = useState(false);
  const [copiedKey, setCopiedKey] = useState("");

  // Refund request state
  const [myPayments, setMyPayments] = useState<MyPayments>({ payments: [], refunds: [] });
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundPaymentId, setRefundPaymentId] = useState<string>("");
  const [refundOrderRef, setRefundOrderRef] = useState("");
  const [refundBank, setRefundBank] = useState("");
  const [refundAccount, setRefundAccount] = useState("");
  const [refundHolder, setRefundHolder] = useState("");
  const [refundReason, setRefundReason] = useState("");
  const [refundQr, setRefundQr] = useState("");
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundError, setRefundError] = useState("");
  const [refundNote, setRefundNote] = useState("");

  const signedIn = !!config.account_email;
  const emailValid = EMAIL_RE.test(email.trim());

  const loadPayments = async () => {
    try {
      const data = await invoke<Partial<MyPayments> | null | undefined>("account_my_payments");
      if (data && typeof data === "object") {
        setMyPayments({
          payments: Array.isArray(data.payments) ? data.payments : [],
          refunds: Array.isArray(data.refunds) ? data.refunds : [],
        });
      }
    } catch {
      // Non-fatal: older servers may not expose /billing/my-payments yet.
    }
  };

  const refresh = async () => {
    const seq = ++requestSeq.current;
    setError("");
    try {
      const fresh = await invoke<AccountInfo>("account_me");
      if (seq !== requestSeq.current) return;
      setAccount(fresh);
      void loadPayments();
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
      setActivePay(null);
      setRefundOpen(false);
      setMyPayments({ payments: [], refunds: [] });
    }
    return () => {
      requestSeq.current += 1;
    };
  }, [config.account_email]);

  const checkOrderStatus = async (orderCode: string, manual: boolean) => {
    if (!orderCode) return;
    if (manual) {
      setPayChecking(true);
      setPayNote(t.pay_checking);
    }
    try {
      const st = await invoke<OrderStatus>("account_order_status", { orderCode });
      if (st.status === "paid") {
        setPayStatus("paid");
        setPayNote(t.pay_done_msg);
        await refresh();
      } else if (manual) {
        setPayNote(t.pay_not_yet);
      }
    } catch (e) {
      if (manual) setPayNote(String(e));
    } finally {
      if (manual) setPayChecking(false);
    }
  };

  // Poll every 4 seconds while an in-app SePay order is waiting for transfer.
  useEffect(() => {
    if (!activePay || activePay.provider !== "sepay" || payStatus === "paid") return;
    let cancelled = false;
    let polls = 0;
    const maxPolls = 225;
    const timer = window.setInterval(() => {
      if (cancelled || document.visibilityState === "hidden") return;
      polls += 1;
      if (polls > maxPolls) {
        window.clearInterval(timer);
        return;
      }
      void checkOrderStatus(activePay.order_code, false);
    }, 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activePay?.order_code, activePay?.provider, payStatus]);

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
      void loadPayments();
    });

  const checkout = (plan: "month" | "year" | "topup") =>
    run(async () => {
      setNote("");
      const session = await invoke<CheckoutSession>("account_checkout", { plan });
      if (session.provider === "sepay") {
        setActivePay(session);
        setPayStatus("pending");
        setPayNote(t.pay_auto_poll);
        setQrBroken(!session.qr_data_url);
      } else {
        setActivePay(null);
        setNote(t.account_checkout_opened);
      }
    });

  const retryQr = async () => {
    if (!activePay?.qr_url || qrRetrying) return;
    setQrRetrying(true);
    try {
      const dataUrl = await invoke<string>("account_fetch_qr", { qrUrl: activePay.qr_url });
      setActivePay((prev) => (prev ? { ...prev, qr_data_url: dataUrl } : prev));
      setQrBroken(false);
    } catch {
      setQrBroken(true);
    } finally {
      setQrRetrying(false);
    }
  };

  const openPayInBrowser = async () => {
    if (!activePay?.url) return;
    try {
      await invoke("account_open_checkout_url", { url: activePay.url });
    } catch (e) {
      setError(String(e));
    }
  };

  const copyField = async (key: string, value: string) => {
    if (!value) return;
    try {
      await invoke("copy_text", { text: value });
    } catch {
      try {
        await navigator.clipboard.writeText(value);
      } catch {
        return;
      }
    }
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((cur) => (cur === key ? "" : cur)), 1600);
  };

  const logout = () =>
    run(async () => {
      // Invalidate any in-flight refresh() so it cannot restore the signed-out account.
      requestSeq.current += 1;
      setAccount(null);
      setActivePay(null);
      setRefundOpen(false);
      setMyPayments({ payments: [], refunds: [] });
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

  const onQrFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    setRefundError("");
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const dataUrl = await compressQrFile(file);
      if (dataUrl.length > MAX_QR_DATA_URL_LEN) {
        setRefundError(t.refund_qr_invalid);
        return;
      }
      setRefundQr(dataUrl);
    } catch {
      setRefundError(t.refund_qr_invalid);
    }
  };

  const submitRefund = async () => {
    if (refundBusy) return;
    setRefundError("");
    setRefundNote("");
    const reason = refundReason.trim();
    if ([...reason].length < 10) {
      setRefundError(t.refund_need_reason);
      return;
    }
    const hasManual = Boolean(refundBank.trim() && refundAccount.trim() && refundHolder.trim());
    if (!refundQr && !hasManual) {
      setRefundError(t.refund_need_payout);
      return;
    }
    setRefundBusy(true);
    try {
      const created = await invoke<RefundRequestItem>("account_request_refund", {
        input: {
          payment_id: refundPaymentId ? Number(refundPaymentId) : null,
          order_ref: refundOrderRef.trim(),
          reason,
          bank_name: refundBank.trim(),
          bank_account: refundAccount.trim(),
          bank_holder: refundHolder.trim(),
          qr_image: refundQr,
        },
      });
      setMyPayments((prev) => ({ ...prev, refunds: [created, ...prev.refunds] }));
      setRefundPaymentId("");
      setRefundOrderRef("");
      setRefundReason("");
      setRefundQr("");
      setRefundNote(t.refund_sent);
    } catch (e) {
      setRefundError(String(e));
    } finally {
      setRefundBusy(false);
    }
  };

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
          <input
            type="email"
            value={email}
            disabled={sent || busy}
            onChange={(e) => {
              setEmail(e.target.value);
              setError("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!busy && !sent && emailValid) void sendCode();
              }
            }}
            placeholder="ban@congty.com"
          />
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
            <button
              className="link"
              disabled={busy}
              onClick={() => {
                setSent(false);
                setCode("");
                setError("");
              }}
            >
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
  const isEn = config.app_language === "en";
  const locale = isEn ? "en-US" : "vi-VN";
  const day = (iso?: string | null) => {
    if (!iso?.trim()) return "";
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(locale);
  };
  const dayMs = (ms?: number | null) => {
    if (!ms) return "";
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(locale);
  };
  const count = (n: number) => n.toLocaleString(locale);
  const formatVnd = (n: number) => `${n.toLocaleString(locale)}${isEn ? " VND" : " đ"}`;
  const refundStatusText = (status: string) =>
    status === "approved"
      ? t.refund_status_approved
      : status === "completed"
        ? t.refund_status_completed
        : status === "rejected"
          ? t.refund_status_rejected
          : t.refund_status_pending;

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
        <button
          disabled={busy}
          onClick={() => {
            const next = !refundOpen;
            setRefundOpen(next);
            if (next) void loadPayments();
          }}
        >
          {t.refund_toggle}
          {myPayments.refunds.length > 0 ? ` (${myPayments.refunds.length})` : ""}
        </button>
        <button disabled={busy} onClick={logout}>
          {t.account_sign_out}
        </button>
      </div>

      {/* In-app SePay VietQR payment panel */}
      {activePay && activePay.provider === "sepay" && (
        <section className="pay-panel" aria-live="polite">
          <div className="pay-head">
            <div className="pay-head-left">
              <strong>{t.pay_title}</strong>
              <span className={payStatus === "paid" ? "badge-tag success" : "badge-tag"}>
                {payStatus === "paid" ? t.pay_paid : t.pay_waiting}
              </span>
            </div>
            <button className="link" type="button" onClick={() => setActivePay(null)}>
              {t.pay_close}
            </button>
          </div>

          {payStatus === "paid" ? (
            <p className="pay-done-banner">{t.pay_done_msg}</p>
          ) : (
            <div className="pay-grid">
              <div className="pay-qr-col">
                {activePay.qr_data_url && !qrBroken ? (
                  <div className="pay-qr-wrap">
                    <img
                      src={activePay.qr_data_url}
                      alt="VietQR"
                      onError={() => setQrBroken(true)}
                    />
                  </div>
                ) : (
                  <div className="pay-qr-fallback">
                    <p>{t.pay_qr_failed}</p>
                    <div className="pay-qr-fallback-actions">
                      <button type="button" disabled={qrRetrying} onClick={retryQr}>
                        {t.pay_qr_retry}
                      </button>
                      <button className="primary" type="button" onClick={openPayInBrowser}>
                        {t.pay_open_web_btn}
                      </button>
                    </div>
                  </div>
                )}
                <button className="link pay-web-link" type="button" onClick={openPayInBrowser}>
                  {t.pay_open_web}
                </button>
              </div>

              <div className="pay-info">
                <dl className="pay-facts">
                  <div>
                    <dt>{t.pay_bank}</dt>
                    <dd>{activePay.bank}</dd>
                  </div>
                  <div>
                    <dt>{t.pay_account}</dt>
                    <dd className="pay-copy-row">
                      <span>{activePay.account}</span>
                      <button type="button" className="pay-copy" onClick={() => copyField("acc", activePay.account)}>
                        {copiedKey === "acc" ? t.pay_copied : t.pay_copy}
                      </button>
                    </dd>
                  </div>
                  <div>
                    <dt>{t.pay_holder}</dt>
                    <dd>{activePay.holder}</dd>
                  </div>
                  <div>
                    <dt>{t.pay_amount}</dt>
                    <dd className="pay-copy-row">
                      <strong>{formatVnd(activePay.amount)}</strong>
                      <button type="button" className="pay-copy" onClick={() => copyField("amt", String(activePay.amount))}>
                        {copiedKey === "amt" ? t.pay_copied : t.pay_copy}
                      </button>
                    </dd>
                  </div>
                  <div>
                    <dt>{t.pay_memo}</dt>
                    <dd className="pay-copy-row">
                      <code className="pay-code">{activePay.order_code}</code>
                      <button type="button" className="pay-copy" onClick={() => copyField("memo", activePay.order_code)}>
                        {copiedKey === "memo" ? t.pay_copied : t.pay_copy}
                      </button>
                    </dd>
                  </div>
                </dl>
                <p className="pay-warn">{t.pay_warn}</p>
                <div className="pay-actions">
                  <button
                    className="primary"
                    type="button"
                    disabled={payChecking}
                    onClick={() => void checkOrderStatus(activePay.order_code, true)}
                  >
                    {payChecking ? t.pay_checking : t.pay_check}
                  </button>
                  <span className="hint">{payNote}</span>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Refund request form & user's submitted refund requests */}
      {refundOpen && (
        <section className="refund-panel">
          <div className="pay-head">
            <strong>{t.refund_title}</strong>
            <button className="link" type="button" onClick={() => setRefundOpen(false)}>
              {t.pay_close}
            </button>
          </div>
          <p className="hint">{t.refund_intro}</p>

          <div className="refund-form">
            <label className="refund-field">
              <span>{t.refund_order}</span>
              <select
                value={refundPaymentId}
                disabled={refundBusy}
                onChange={(e) => {
                  const val = e.target.value;
                  setRefundPaymentId(val);
                  const chosen = myPayments.payments.find((p) => String(p.id) === val);
                  if (chosen) setRefundOrderRef(chosen.provider_ref);
                }}
              >
                <option value="">{t.refund_order_manual}</option>
                {myPayments.payments.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {`${p.provider_ref} · ${p.plan} · ${formatVnd(p.amount)}${p.paid_at ? ` · ${dayMs(p.paid_at)}` : ""}`}
                  </option>
                ))}
              </select>
            </label>

            {!refundPaymentId && (
              <label className="refund-field">
                <span>{t.refund_order_code}</span>
                <input
                  value={refundOrderRef}
                  maxLength={40}
                  disabled={refundBusy}
                  placeholder="SWP..."
                  onChange={(e) => setRefundOrderRef(e.target.value)}
                />
              </label>
            )}

            <div className="refund-field">
              <span>{t.refund_qr_label}</span>
              <div className="refund-qr-upload">
                <label className="refund-file-btn">
                  <span>{t.refund_qr_pick}</span>
                  <input type="file" accept="image/png,image/jpeg,image/webp" disabled={refundBusy} onChange={onQrFileChange} />
                </label>
                {refundQr && (
                  <button className="link" type="button" disabled={refundBusy} onClick={() => setRefundQr("")}>
                    {t.refund_qr_remove}
                  </button>
                )}
              </div>
              {refundQr && (
                <div className="refund-qr-preview">
                  <img src={refundQr} alt="QR" />
                </div>
              )}
              <span className="hint">{t.refund_qr_hint}</span>
            </div>

            <div className="refund-bank-grid">
              <label className="refund-field">
                <span>{t.refund_bank}</span>
                <input
                  value={refundBank}
                  maxLength={80}
                  disabled={refundBusy}
                  placeholder="MBBank / Vietcombank…"
                  onChange={(e) => setRefundBank(e.target.value)}
                />
              </label>
              <label className="refund-field">
                <span>{t.refund_account}</span>
                <input
                  value={refundAccount}
                  maxLength={40}
                  disabled={refundBusy}
                  placeholder="0123456789"
                  onChange={(e) => setRefundAccount(e.target.value)}
                />
              </label>
              <label className="refund-field">
                <span>{t.refund_holder}</span>
                <input
                  value={refundHolder}
                  maxLength={100}
                  disabled={refundBusy}
                  placeholder="NGUYEN VAN A"
                  onChange={(e) => setRefundHolder(e.target.value)}
                />
              </label>
            </div>

            <label className="refund-field">
              <span>{t.refund_reason}</span>
              <textarea
                rows={3}
                maxLength={1000}
                disabled={refundBusy}
                value={refundReason}
                placeholder={t.refund_reason_ph}
                onChange={(e) => setRefundReason(e.target.value)}
              />
            </label>

            <div className="pay-actions">
              <button className="primary" type="button" disabled={refundBusy} onClick={() => void submitRefund()}>
                {t.refund_submit}
              </button>
              {refundNote && <span className="hint">{refundNote}</span>}
            </div>
            {refundError && <p className="error">{refundError}</p>}
          </div>

          {myPayments.refunds.length > 0 && (
            <div className="refund-history">
              <h4>{t.refund_history}</h4>
              <ul>
                {myPayments.refunds.map((item, idx) => (
                  <li key={item.id ?? idx} className="refund-item">
                    <div className="refund-item-head">
                      <span>
                        <strong>{item.order_ref || `#${item.id ?? ""}`}</strong>
                        {item.created_at ? ` · ${dayMs(item.created_at)}` : ""}
                        {item.has_qr ? ` · ${t.refund_has_qr}` : ""}
                      </span>
                      <span className={`badge-tag${item.status === "completed" ? " success" : ""}`}>
                        {refundStatusText(item.status)}
                      </span>
                    </div>
                    <p className="refund-item-reason">{item.reason}</p>
                    {item.admin_note && <p className="hint">{item.admin_note}</p>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      <label className="row promo">
        <span>{t.account_promo}</span>
        <input
          value={promo}
          maxLength={40}
          onChange={(e) => setPromo(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && promo.trim() && redeem()}
        />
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
