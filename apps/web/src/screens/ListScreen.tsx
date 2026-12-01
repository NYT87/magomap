import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation } from "wouter";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { kakaoTargets, SAVED_GROUP, sectionOf, useLibrary, useListPlaces } from "../data/queries";
import { useListArrival } from "../data/useSyncStatus";
import { deleteList, editList } from "../data/writes";
import { DuplicateDialog } from "../lists/DuplicateDialog";
import { ListForm } from "../lists/ListForm";

/** One list's places in order; Kakao lists are read-only, own lists can be edited or deleted. */
export function ListScreen({ id }: { id: string }) {
  const { t } = useTranslation();
  const [, navigate] = useLocation();
  const rows = useListPlaces(id);
  const lib = useLibrary();
  const meta = useMemo(() => {
    if (!lib) return undefined;
    const list = lib.lists.find((l) => l.id === id);
    return list
      ? {
          list,
          section: sectionOf(list, lib.roles),
          // Her own Kakao list: places can be added to it from here (they go to Kakao Map).
          addable: kakaoTargets(lib).some((l) => l.id === id),
        }
      : null;
  }, [lib, id]);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const arrival = useListArrival();
  if (rows === undefined || meta === undefined) return null;
  const saved = id === SAVED_GROUP;
  if (!saved && !meta) return <p className="mm-muted">{t("lists.notFound")}</p>;
  const list = meta?.list;
  const own = meta?.section === "mine";

  return (
    <div className="mm-screen">
      <header className="mm-place__head">
        <h1 className="mm-screen__title">{saved ? t("picker.saved") : list?.name}</h1>
        {list?.ownerName && !own && (
          <p className="mm-muted">{t("picker.by", { name: list.ownerName })}</p>
        )}
        {list && !own && (
          <p className="ds-alert">{t(meta?.addable ? "lists.readOnlyOwn" : "lists.readOnly")}</p>
        )}
        {list && (
          <div className="mm-place__actions">
            {own && (
              <button
                type="button"
                className="ds-btn ds-btn--secondary ds-btn--lg"
                onClick={() => setEditing(true)}
              >
                {t("lists.edit")}
              </button>
            )}
            <button
              type="button"
              className="ds-btn ds-btn--secondary ds-btn--lg"
              // A Kakao list whose places are still arriving would copy only what is here so far.
              disabled={list.provider != null && arrival != null}
              onClick={() => setDuplicating(true)}
            >
              {t("lists.duplicate.open")}
            </button>
            {own && (
              <button
                type="button"
                className="ds-btn ds-btn--danger-outline ds-btn--lg"
                onClick={() => setDeleting(true)}
              >
                {t("lists.delete")}
              </button>
            )}
          </div>
        )}
      </header>
      {rows.length === 0 ? (
        <p className="mm-muted">
          {list?.provider != null && arrival
            ? arrival === "unknown"
              ? ""
              : t(arrival === "downloading" ? "lists.downloading" : "lists.downloadWaiting")
            : t("lists.empty")}
        </p>
      ) : (
        <ul className="mm-places__list">
          {rows.map(({ place, item, pending }) => (
            <li key={place.id}>
              <Link
                href={`/places/${encodeURIComponent(place.id)}`}
                className="mm-place-row"
                data-removed={item?.removedAtProvider != null || undefined}
              >
                <span className="mm-place-row__title">{place.title}</span>
                <span className="mm-muted">{place.roadAddress ?? place.address ?? ""}</span>
                {item?.removedAtProvider != null && (
                  <span className="mm-moved-hint">{t("lists.removed")}</span>
                )}
                {pending && (
                  <span
                    className="mm-pending-hint"
                    data-failed={pending.failed != null || undefined}
                  >
                    {pending.failed === "list_missing"
                      ? `${t("place.pendingListMissing")} ${t("place.pendingOpenToCancel")}`
                      : pending.failed === "cant_send"
                        ? `${t("place.pendingCantSend")} ${t("place.pendingOpenToCancel")}`
                        : t("place.pendingKakao")}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {duplicating && list && <DuplicateDialog list={list} onClose={() => setDuplicating(false)} />}
      {editing && list && (
        <ConfirmDialog title={t("lists.edit")} role="dialog" onCancel={() => setEditing(false)}>
          <ListForm
            initial={{ name: list.name, color: list.color }}
            submitLabel={t("lists.save")}
            onCancel={() => setEditing(false)}
            onSubmit={(v) => void editList(list.id, v).then(() => setEditing(false))}
          />
        </ConfirmDialog>
      )}
      {deleting && list && (
        <ConfirmDialog
          title={t("lists.deleteTitle", { name: list.name })}
          onCancel={() => setDeleting(false)}
          actions={
            <>
              <button
                type="button"
                className="ds-btn ds-btn--secondary ds-btn--lg"
                onClick={() => setDeleting(false)}
              >
                {t("lists.cancel")}
              </button>
              <button
                type="button"
                className="ds-btn ds-btn--danger ds-btn--lg"
                onClick={() => void deleteList(list.id).then(() => navigate("/lists"))}
              >
                {t("lists.delete")}
              </button>
            </>
          }
        >
          <p>{t("lists.deleteBody")}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
