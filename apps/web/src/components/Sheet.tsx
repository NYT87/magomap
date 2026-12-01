import { type ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";
import { useInertBackground } from "./useInertBackground";

/**
 * A bottom sheet on phones, as the design system's bottom sheet: a native <dialog> opened with
 * showModal(). Esc or a tap on the backdrop closes it, focus returns afterwards.
 * `onEscape`, when given, takes Esc instead (a step back inside the sheet, say).
 */
export function Sheet({
  title,
  onClose,
  onEscape,
  children,
}: {
  title: string;
  onClose: () => void;
  onEscape?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useInertBackground();
  // A new onClose on every render must not re-run the effect below (it would steal focus).
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    ref.current?.focus();
    return () => before?.focus();
  }, []);
  return createPortal(
    <dialog
      ref={ref}
      className="ds-modal ds-sheet ds-sheet--bottom mm-sheet"
      aria-labelledby={id}
      tabIndex={-1}
      // Esc is ours (it may be a step back), so the sheet must not close itself. Focus is always
      // inside a modal dialog, so its keys reach here.
      onCancel={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === "Escape") (escapeRef.current ?? closeRef.current)();
      }}
      // A click on the dialog itself, not its panel, is a click on the backdrop.
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ds-modal__panel">
        <div className="ds-sheet__head">
          <h2 id={id} className="ds-modal__title">
            {title}
          </h2>
          <button
            type="button"
            className="ds-btn ds-btn--ghost ds-btn--icon-only ds-btn--lg"
            onClick={onClose}
          >
            <Icon name="x" size={20} strokeWidth={1.75} />
            <span className="mm-visually-hidden">{t("map.close")}</span>
          </button>
        </div>
        <div className="ds-modal__body">{children}</div>
      </div>
    </dialog>,
    document.body,
  );
}
