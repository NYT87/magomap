import type { Me } from "@magomap/domain";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../components/Icon";
import { RejectedSheet, useSyncSummary } from "../components/SyncIndicator";
import { useLayout } from "../layout/useLayout";
import { KakaoMapSyncSection } from "./KakaoMapSyncSection";

/** Sync: how this device's sync is doing, what to do about it, and syncing from Kakao Map. */
export function SyncScreen({ me }: { me: Me }) {
  const { t } = useTranslation();
  const layout = useLayout();
  const s = useSyncSummary(16);
  const [refusedOpen, setRefusedOpen] = useState(false);
  const refusedButton = useRef<HTMLButtonElement>(null);

  return (
    <div className="mm-screen mm-sync-page">
      {layout === "desktop" && <h1 className="mm-screen__title">{t("sync.title")}</h1>}
      <section className="mm-card mm-stack">
        <p className="mm-sync__pill" data-tone={s.tone} role="status">
          {s.icon}
          <span>{s.text}</span>
        </p>
        {s.status.state === "needs_signin" && (
          <a href="/api/auth/kakao/start" className="mm-sync__pill mm-sync__pill--action">
            <Icon name="log-in" size={16} strokeWidth={2} />
            {t("sync.signIn")}
          </a>
        )}
        {s.status.rejected > 0 && (
          <button
            ref={refusedButton}
            type="button"
            className="mm-sync__pill"
            data-tone="error"
            onClick={() => setRefusedOpen(true)}
          >
            <Icon name="triangle-exclamation-point" size={16} strokeWidth={2} />
            {s.refused}
          </button>
        )}
      </section>
      <KakaoMapSyncSection me={me} />
      {refusedOpen && (
        <RejectedSheet
          onClose={() => {
            setRefusedOpen(false);
            refusedButton.current?.focus();
          }}
        />
      )}
    </div>
  );
}
