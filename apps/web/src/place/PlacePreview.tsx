import { ExternalLink, Phone, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { readPreview } from "../data/placePreview";
import { useLayout } from "../layout/useLayout";
import { useMapStage } from "../map/MapStage";
import { kakaoLinks, openKakaoPlace } from "./kakaoLinks";

/**
 * A place found on the map, before it's saved: what it is, and a + to add it to a list, which
 * opens the map's list picker for it (saving it there opens its own page).
 */
export function PlacePreview() {
  const { t } = useTranslation();
  const layout = useLayout();
  const { setFocus, saveFound } = useMapStage();
  const [found] = useState(readPreview);
  const place = found?.result;

  // On desktop the map, beside the panel, centres on the place.
  useEffect(() => {
    if (layout === "desktop" && place) setFocus({ lat: place.lat, lng: place.lng });
  }, [layout, place, setFocus]);

  useEffect(() => {
    document.title = place ? `${place.title} – ${t("app.name")}` : t("app.name");
  }, [place, t]);

  if (!found || !place) return <p className="mm-muted">{t("place.previewGone")}</p>;

  const links =
    place.provider === "kakao"
      ? kakaoLinks(place.externalId, { title: place.title, lat: place.lat, lng: place.lng })
      : null;
  const category = place.category?.split(" > ").at(-1) ?? null;

  return (
    <div className="mm-screen mm-place">
      <header className="mm-place__head">
        <h1 className="mm-screen__title">{place.title}</h1>
        {category && <p className="mm-muted">{category}</p>}
        {(place.roadAddress || place.address) && (
          <p className="mm-place__address">{place.roadAddress ?? place.address}</p>
        )}
        {links && (
          <a
            className="ds-btn ds-btn--ghost ds-btn--icon-only ds-btn--lg mm-place__kakao"
            href={layout === "phone" ? links.app : links.web}
            target={layout === "phone" ? undefined : "_blank"}
            rel="noopener noreferrer"
            aria-label={t("place.openKakao")}
            title={t("place.openKakao")}
            onClick={(e) => {
              if (layout !== "phone") return;
              e.preventDefault();
              openKakaoPlace(links);
            }}
          >
            <ExternalLink aria-hidden size={20} strokeWidth={1.75} />
          </a>
        )}
        {place.phone && (
          <div className="mm-place__actions">
            <a className="ds-btn ds-btn--ghost ds-btn--lg" href={`tel:${place.phone}`}>
              <Phone aria-hidden size={18} strokeWidth={1.75} />
              {t("place.call")}
            </a>
          </div>
        )}
      </header>
      <section className="mm-section" aria-labelledby="preview-lists-title">
        <div className="mm-section__head">
          <h2 id="preview-lists-title" className="mm-section__title">
            {t("place.lists")}
          </h2>
          <button
            type="button"
            className="ds-btn ds-btn--ghost ds-btn--icon-only ds-btn--lg"
            aria-label={t("place.addToList")}
            title={t("place.addToList")}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              saveFound.current?.(found, { x: r.left, y: r.bottom });
            }}
          >
            <Plus aria-hidden size={20} strokeWidth={1.75} />
          </button>
        </div>
        <p className="mm-muted">{t("place.previewUnsaved")}</p>
      </section>
    </div>
  );
}
