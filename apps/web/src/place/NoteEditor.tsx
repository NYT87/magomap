import { LIMITS } from "@magomap/domain/limits";
import { useLiveQuery } from "dexie-react-hooks";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { currentDb } from "../data/db";
import { addVisitNote, clearDraft, editVisitNote, saveDraft } from "../data/writes";
import { registerBeforeUpdate } from "../update/beforeUpdate";

/** Today in the device's own time zone, as YYYY-MM-DD. */
export function localToday(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

interface Props {
  placeId: string;
  /** Editing an existing note; otherwise a new one. */
  note?: { id: string; visitedOn: string | null; body: string };
  onDone: () => void;
}

/**
 * Writing a visit note. What's typed is kept as a draft half a second after typing stops, and at
 * once when the app is hidden or the editor closes, so a phone that discards the app mid-sentence
 * gives it back.
 */
export function NoteEditor(props: Props) {
  const key = props.note ? `edit:${props.note.id}` : `new:${props.placeId}`;
  // Another place or note starts a fresh editor: the old one keeps its own draft on the way out.
  return <Editor key={key} draftKey={key} {...props} />;
}

function Editor({ placeId, note, onDone, draftKey: key }: Props & { draftKey: string }) {
  const { t } = useTranslation();
  // The account this editor was opened in: its draft never lands in another account's database.
  const [db] = useState(currentDb);
  const draft = useLiveQuery(() => db.drafts.get(key), [db, key], null);
  const [visitedOn, setVisitedOn] = useState(note ? (note.visitedOn ?? "") : localToday());
  const [body, setBody] = useState(note?.body ?? "");
  const [restored, setRestored] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const touched = useRef(false);
  const unsaved = useRef<{ visitedOn: string | null; body: string } | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const dateId = useId();
  const bodyId = useId();
  const errorId = useId();

  useEffect(() => {
    textarea.current?.focus();
  }, []);

  // Bring back an unsaved draft once it has loaded (unless typing already started).
  useEffect(() => {
    if (draft && !touched.current) {
      setVisitedOn(draft.visitedOn ?? "");
      setBody(draft.body);
      setRestored(true);
    }
  }, [draft]);

  // Keeps what's typed; resolves when it is kept. A database closed under it (deleted in another
  // tab) has nowhere to keep it.
  const flush = useCallback((): Promise<void> => {
    const value = unsaved.current;
    if (!value) return Promise.resolve();
    unsaved.current = null;
    return saveDraft(key, value, db).catch(() => {});
  }, [key, db]);

  // An update reloads the app: keep the half-typed note first.
  useEffect(() => registerBeforeUpdate(flush), [flush]);

  useEffect(() => {
    if (!touched.current) return;
    unsaved.current = { visitedOn: visitedOn || null, body };
    const timer = setTimeout(() => void flush(), 500);
    return () => clearTimeout(timer);
  }, [visitedOn, body, flush]);

  // Hidden (switching apps, locking the phone) or closing: keep what's typed right away.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void flush();
    };
    const onPageHide = () => void flush();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      void flush();
    };
  }, [flush]);

  const tooLong = body.length > LIMITS.noteBody;
  const save = async () => {
    if (!body.trim() || tooLong) return;
    setSaving(true);
    setFailed(false);
    try {
      const value = { visitedOn: visitedOn || null, body: body.trim() };
      if (note) await editVisitNote(note.id, value);
      else await addVisitNote(placeId, value);
      unsaved.current = null;
      await clearDraft(key, db);
      onDone();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const discard = async () => {
    unsaved.current = null;
    await clearDraft(key, db);
    onDone();
  };

  return (
    <form
      className="mm-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {restored && <p className="mm-muted">{t("place.draftRestored")}</p>}
      <label className="ds-field" htmlFor={dateId}>
        <span className="ds-field__label">{t("place.date")}</span>
      </label>
      <input
        id={dateId}
        className="ds-control mm-input--date"
        type="date"
        value={visitedOn}
        max={localToday()}
        onChange={(e) => {
          touched.current = true;
          setVisitedOn(e.target.value);
        }}
      />
      <label className="ds-field" htmlFor={bodyId}>
        <span className="ds-field__label">{t("place.note")}</span>
      </label>
      <textarea
        ref={textarea}
        id={bodyId}
        className="ds-control ds-control--area mm-editor__body"
        rows={6}
        value={body}
        required
        aria-invalid={tooLong || undefined}
        aria-describedby={tooLong || failed ? errorId : undefined}
        onChange={(e) => {
          touched.current = true;
          setBody(e.target.value);
        }}
      />
      {(tooLong || failed) && (
        <p className="ds-field__error" role="alert" id={errorId}>
          {tooLong ? t("place.tooLong") : t("place.saveFailed")}
        </p>
      )}
      <p className="mm-muted">{t("place.draftKept")}</p>
      <div className="mm-editor__actions">
        {(restored || body.trim().length > 0) && (
          <button
            type="button"
            className="ds-btn ds-btn--danger-outline ds-btn--lg mm-editor__discard"
            onClick={() => void discard()}
          >
            {t("place.discardDraft")}
          </button>
        )}
        <button type="button" className="ds-btn ds-btn--ghost ds-btn--lg" onClick={onDone}>
          {t("place.close")}
        </button>
        <button
          type="submit"
          className="ds-btn ds-btn--primary ds-btn--lg"
          disabled={saving || !body.trim() || tooLong}
        >
          {t("place.saveNote")}
        </button>
      </div>
    </form>
  );
}
