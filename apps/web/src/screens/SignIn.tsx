import { type FormEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../api/client";
import { useConfig } from "../auth/useConfig";
import { REMOVE_RESULT } from "../data/db";

export function SignIn() {
  const { t } = useTranslation();
  const config = useConfig();
  const [userId, setUserId] = useState("");
  const [name, setName] = useState("");
  const [failed, setFailed] = useState(false);
  // How "remove my data" went at sign-out, read once. It's put into the (already present)
  // status region after the first render, so screen readers announce it.
  const [removal] = useState(() => {
    try {
      const result = sessionStorage.getItem(REMOVE_RESULT);
      sessionStorage.removeItem(REMOVE_RESULT);
      return result;
    } catch {
      return null;
    }
  });
  const [announced, setAnnounced] = useState<string | null>(null);
  useEffect(() => {
    if (removal === "removed") setAnnounced("signin.removed");
    else if (removal === "kept") setAnnounced("signin.removeKept");
  }, [removal]);

  const devLogin = async (e: FormEvent) => {
    e.preventDefault();
    setFailed(false);
    try {
      await apiFetch("/api/auth/dev", {
        method: "POST",
        body: JSON.stringify({ kakaoUserId: userId.trim(), nickname: name.trim() || undefined }),
      });
      window.location.assign("/");
    } catch {
      setFailed(true);
    }
  };

  return (
    <main className="mm-welcome">
      <div className="mm-welcome__inner">
        <img src="/icons/favicon.svg" alt="" width={64} height={64} className="mm-welcome__mark" />
        <h1 className="mm-welcome__title">{t("signin.title")}</h1>
        <p className="mm-welcome__lead">{t("signin.lead")}</p>
        <p className={announced ? "ds-alert" : "mm-visually-hidden"} role="status">
          {announced ? t(announced) : ""}
        </p>
        <a
          className="ds-btn ds-btn--primary ds-btn--lg mm-button--wide"
          href="/api/auth/kakao/start"
        >
          {t("signin.kakao")}
        </a>
        {/* Another person on this device: Kakao would otherwise reuse the browser's Kakao login. */}
        <a
          className="ds-btn ds-btn--ghost ds-btn--lg mm-welcome__alt"
          href="/api/auth/kakao/start?account=other"
        >
          {t("signin.otherAccount")}
        </a>
        {config?.devLoginEnabled && (
          <form className="mm-card mm-stack" onSubmit={devLogin}>
            <h2 className="mm-h4">{t("signin.devTitle")}</h2>
            <label className="ds-field">
              <span className="ds-field__label">{t("signin.devUser")}</span>
              <input
                className="ds-control"
                value={userId}
                required
                onChange={(e) => setUserId(e.target.value)}
              />
            </label>
            <label className="ds-field">
              <span className="ds-field__label">{t("signin.devName")}</span>
              <input
                className="ds-control"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <button type="submit" className="ds-btn ds-btn--secondary ds-btn--lg">
              {t("signin.devSubmit")}
            </button>
            {failed && (
              <p className="ds-field__error" role="alert">
                {t("signin.devFailed")}
              </p>
            )}
          </form>
        )}
      </div>
    </main>
  );
}
