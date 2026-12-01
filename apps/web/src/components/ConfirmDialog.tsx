import { type ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useInertBackground } from "./useInertBackground";

interface Props {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  onCancel: () => void;
  /** "dialog" for a form; "alertdialog" (default) for a confirmation. */
  role?: "dialog" | "alertdialog";
  /** On phones, stack the actions full width (for three actions, or long labels). */
  stackActions?: boolean;
}

/**
 * A small modal confirmation, as the design system's modal: a native <dialog> opened with
 * showModal() (above everything, with its backdrop). Focus moves in, Esc cancels, focus returns
 * on close.
 */
export function ConfirmDialog({
  title,
  children,
  actions,
  onCancel,
  role = "alertdialog",
  stackActions = false,
}: Props) {
  const titleId = useId();
  const bodyId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useInertBackground();
  // The latest onCancel, without re-running the focus effect when a parent re-renders.
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    ref.current?.querySelector<HTMLElement>("input, button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      before?.focus();
    };
  }, []);
  return createPortal(
    <dialog
      ref={ref}
      className="ds-modal ds-modal--sm mm-dialog"
      role={role === "alertdialog" ? "alertdialog" : undefined}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      // Esc is handled above, so the parent decides; the dialog must not close itself.
      onCancel={(e) => e.preventDefault()}
    >
      <div className="ds-modal__panel">
        <h2 id={titleId} className="ds-modal__title">
          {title}
        </h2>
        <div className="ds-modal__body mm-dialog__body" id={bodyId}>
          {children}
        </div>
        {actions && (
          <div className={`ds-modal__foot${stackActions ? " mm-dialog__actions--stack" : ""}`}>
            {actions}
          </div>
        )}
      </div>
    </dialog>,
    document.body,
  );
}
