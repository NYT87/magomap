import { AlertTriangle, Check, CloudOff, Loader, LogIn } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { accountName } from "../auth/useMe";
import type { RejectedEntry } from "../data/db";
import { currentDb, dbUserId, openDbOrNull } from "../data/db";
import { dismissRejected, useRejected } from "../data/queries";
import { useSyncStatus } from "../data/useSyncStatus";
import { useOnline } from "../import/useOnline";
import { Sheet } from "./Sheet";

const KIND: Record<RejectedEntry["table"], string> = {
  visit_notes: "sync.note",
  links: "sync.link",
  lists: "sync.list",
  places: "sync.place",
  list_items: "sync.membership",
  kakao_adds: "sync.kakaoAdd",
};

/** The text worth keeping from a refused change. */
function textOf(e: RejectedEntry): string {
  const row = (e.row ?? {}) as Record<string, unknown>;
  for (const key of ["body", "url", "name", "title"]) {
    if (typeof row[key] === "string" && row[key]) return row[key] as string;
  }
  return "";
}

/** The changes the server refused, each with what's worth keeping from it. */
export function RejectedSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const rejected = useRejected() ?? [];
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <Sheet title={t("sync.rejectedTitle")} onClose={onClose}>
      <p className="mm-muted">{t("sync.rejectedLead")}</p>
      <p className="mm-muted">{t("sync.dismissHint")}</p>
      <ul className="mm-rejected">
        {rejected.map((e) => {
          const text = textOf(e);
          return (
            <li key={e.mutationId} className="mm-rejected__item">
              <span className="mm-picker__title">
                {e.op === "delete" ? t("sync.deleted") : t(KIND[e.table])}
              </span>
              {text && <p className="mm-entry__body">{text}</p>}
              <span className="mm-entry__actions">
                {text && (
                  <button
                    type="button"
                    className="ds-btn ds-btn--ghost ds-btn--lg"
                    onClick={() =>
                      void navigator.clipboard?.writeText(text).then(() => setCopied(e.mutationId))
                    }
                  >
                    {copied === e.mutationId ? t("sync.copied") : t("sync.copy")}
                  </button>
                )}
                <button
                  type="button"
                  className="ds-btn ds-btn--ghost ds-btn--lg"
                  onClick={() => void dismissRejected(currentDb(), e.mutationId)}
                >
                  {t("sync.dismiss")}
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}

/** One calm line about whether her changes are safe and on the server. */
/** What the sync status says, for the indicator at the top and the Sync page alike. */
export function useSyncSummary(size: number) {
  const { t } = useTranslation();
  const status = useSyncStatus();
  const online = useOnline();
  const n = status.unsynced;

  let tone: "ok" | "busy" | "warn" | "error" = "ok";
  let icon = <Check aria-hidden size={size} strokeWidth={2} />;
  let text = t("sync.synced");
  if (!online || status.state === "offline") {
    tone = "warn";
    icon = <CloudOff aria-hidden size={size} strokeWidth={2} />;
    text = n > 0 ? t("sync.offlineSaved", { count: n }) : t("sync.offline");
  } else if (status.state === "needs_signin") {
    tone = "warn";
    icon = <LogIn aria-hidden size={size} strokeWidth={2} />;
    // Name the account whose data this device holds, so it's clear who should sign in.
    const db = openDbOrNull();
    const name = db ? accountName(dbUserId(db)) : null;
    if (name) {
      text =
        n > 0 ? t("sync.needsSigninAs", { count: n, name }) : t("sync.needsSigninAsNone", { name });
    } else {
      text = n > 0 ? t("sync.needsSignin", { count: n }) : t("sync.needsSigninNone");
    }
  } else if (status.state === "error") {
    tone = "warn";
    icon = <CloudOff aria-hidden size={size} strokeWidth={2} />;
    text = t("sync.error");
  } else if (status.state === "clock_ahead") {
    tone = "warn";
    icon = <AlertTriangle aria-hidden size={size} strokeWidth={2} />;
    text = t("sync.clockAhead");
  } else if (status.state === "syncing" || n > 0) {
    tone = "busy";
    icon = <Loader aria-hidden size={size} strokeWidth={2} />;
    text = t("sync.syncing");
  }

  // The icon's name carries what the dot and the count badge show by colour and shape.
  const counted =
    n > 0 && (!online || status.state === "offline" || status.state === "needs_signin");
  const refused = status.rejected > 0 ? t("sync.rejected", { count: status.rejected }) : "";
  const join = (parts: string[]) =>
    parts.reduce((all, part) => (/[….]$/.test(all) ? `${all} ${part}` : `${all}. ${part}`));
  // The live region speaks the status and refused changes only: the waiting count would be
  // re-announced on every change while syncing. The link's name has all of it.
  const spoken = join([text, ...(refused ? [refused] : [])]);
  const label = join([
    text,
    ...(n > 0 && !counted ? [t("sync.waiting", { count: n })] : []),
    ...(refused ? [refused] : []),
  ]);
  // States that need her, not ones that mend themselves (offline): a stronger signal on the icon.
  const needsHer = ["needs_signin", "error", "clock_ahead"].includes(status.state) && online;
  return { status, tone, icon, text, refused, spoken, label, needsHer, unsynced: n };
}

/** The sync status at the top; it leads to the Sync page, where its actions are. */
export function SyncIndicator({ compact = false }: { compact?: boolean }) {
  const s = useSyncSummary(compact ? 20 : 16);
  const n = s.unsynced;

  if (compact) {
    return (
      <div className="mm-sync mm-sync--compact">
        {/* One live region that stays mounted, so every change of state is announced. */}
        <span className="mm-visually-hidden" role="status">
          {s.spoken}
        </span>
        <Link
          href="/sync"
          className="mm-sync__icon"
          data-tone={s.tone}
          data-attention={s.needsHer || undefined}
          aria-label={s.label}
        >
          {s.icon}
          {s.status.rejected > 0 && <span className="mm-sync__dot" aria-hidden />}
          {n > 0 && (
            <span className="mm-sync__count" aria-hidden>
              {n > 9 ? "9+" : n}
            </span>
          )}
        </Link>
      </div>
    );
  }

  return (
    <div className="mm-sync">
      {/* One live region that stays mounted, so every change of state is announced. */}
      <span className="mm-visually-hidden" role="status">
        {s.spoken}
      </span>
      <Link href="/sync" className="mm-sync__pill" data-tone={s.tone} aria-label={s.label}>
        {s.icon}
        <span aria-hidden>{s.text}</span>
      </Link>
    </div>
  );
}
