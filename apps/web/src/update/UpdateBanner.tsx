import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../components/Icon";
import { useAppUpdate } from "./useAppUpdate";

/** A new version is waiting: say so, once, and let her choose when. Quiet otherwise. */
export function UpdateBanner() {
  const { t } = useTranslation();
  const { waiting, updating, dismissed, update, dismiss } = useAppUpdate();
  const slot = useRef<HTMLDivElement>(null);
  const shown = waiting && !dismissed;
  return (
    // tabIndex -1: focus can rest here when "Later" removes the buttons, instead of falling to <body>.
    <div className="mm-update-slot" ref={slot} tabIndex={-1}>
      <div className={shown ? "ds-toast mm-update" : undefined}>
        {shown && <Icon name="refresh-cw" className="ds-toast__icon" size={16} strokeWidth={2} />}
        {/* Always present, so the message is announced when it appears. Only the message: the
            buttons sit outside the live region. */}
        <span role="status" className={shown ? "ds-toast__text" : undefined}>
          {shown && (updating ? t("update.updating") : t("update.ready"))}
        </span>
        {shown && (
          <>
            <button
              type="button"
              className="ds-btn ds-btn--secondary ds-btn--lg"
              aria-disabled={updating || undefined}
              onClick={() => void update()}
            >
              {updating ? t("update.updating") : t("update.now")}
            </button>
            <button
              type="button"
              className="ds-btn ds-btn--ghost ds-btn--lg"
              onClick={() => {
                slot.current?.focus();
                dismiss();
              }}
            >
              {t("update.later")}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
