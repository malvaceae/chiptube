import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { RollLayout } from "./roll-layout";
import { Logo } from "@/components/shell/logo";
import { useLocale } from "@/hooks/use-preferences";
import { formatBarUnit } from "@/lib/format";
import { t } from "@/lib/i18n";
import { DEFAULT_LEAD_NAME, DEFAULT_PROJECT_TITLE } from "@/lib/studio/project";

// 非表示の単位と操作名で、言語やフォントに応じた幅を実際の操作欄と揃える。
function TransportSkeleton() {
  const locale = useLocale();
  return (
    <div className="tools line" aria-hidden="true" inert>
      <div className="line pack">
        <span className="desktop">
          <span className="ib placeholder" />
        </span>
        <span className="ib primary placeholder" />
        <span className="ib rec placeholder" />
        <span className="ib placeholder" />
      </div>
      <div className="metrics">
        <div className="clockSlot">
          <div>
            <span className="metricSpace clockField">
              <span className="mono fieldSpace stamp" />
            </span>
          </div>
        </div>
        <div className="numbers">
          <div className="where">
            <span className="metricSpace">
              <span className="mono fieldSpace" />
              {t(locale, "metricBar")}
            </span>
            <span className="metricSpace">
              <span className="mono fieldSpace beat" />
              {t(locale, "metricBeat")}
            </span>
          </div>
          <span className="metricSpace tempoField">
            <span className="mono fieldSpace bpm" />
            <span>BPM</span>
          </span>
          <span className="meter mono" />
          <span className="metricSpace totalField">
            {t(locale, "totalPrefix")}
            <span className="mono fieldSpace" />
            {formatBarUnit(locale)}
          </span>
        </div>
      </div>
      <div className="grow" />
      <span className="minor midiIn placeholder">{t(locale, "midiInput")}</span>
      <span className="ib smProject placeholder" />
    </div>
  );
}

function TrackSkeleton() {
  return (
    <div className="rack" aria-hidden="true" inert>
      <div className="line rackTitle">
        <strong className="bone" />
        <span className="ib small placeholder" />
      </div>
      <div className="rackScroll">
        {[0, 1, 2].map((row) => (
          <div className="strip" key={row}>
            <div className="line">
              <span className="partBtn placeholder">
                <span className="id" />
                <strong className="bone" />
              </span>
              <span className="ms placeholder" />
              <span className="ms placeholder" />
            </div>
            <div className="line mixLevel">
              <span className="bone grow" />
              <span className="ib small placeholder" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function StudioSkeleton({ focusTarget }: { focusTarget: RefObject<string | null> }) {
  const locale = useLocale();
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setWaiting(true), 300);
    return () => window.clearTimeout(timer);
  }, []);
  // 復元完了からDOMの差し替えまでにフォーカスが移ることがある。
  useLayoutEffect(
    () => () => {
      const active = document.activeElement;
      focusTarget.current = active?.matches(".workTop .logo")
        ? ".workTop .logo"
        : active?.matches("main.workspace")
          ? "main.workspace"
          : null;
    },
    [focusTarget],
  );
  return (
    <>
      <header className="workTop line">
        <Logo />
        <div className="project line grow" aria-hidden="true" inert>
          <span className="projname placeholder">
            <b className="bone">{DEFAULT_PROJECT_TITLE}</b>
            <span style={{ width: 15 }} />
          </span>
          <span className="saved">
            <span className="bone">{t(locale, "studioUnsaved")}</span>
          </span>
        </div>
        <div className="outputs line" aria-hidden="true" inert>
          <span className="txtBtn placeholder">{t(locale, "importMid")}</span>
          <span className="minor placeholder">{t(locale, "exportMid")}</span>
          <span className="primary placeholder">{t(locale, "navUpload")}</span>
        </div>
        <span aria-hidden="true" className="ib expandRoll placeholder" />
        <span aria-hidden="true" className="ib smProject placeholder" />
        <span aria-hidden="true" className="user placeholder" />
      </header>
      <main id="body" tabIndex={-1} className="workspace">
        <div className="roll">
          <RollLayout
            controls={
              <>
                <TransportSkeleton />
                <TrackSkeleton />
                <div className="pTools line" aria-hidden="true" inert>
                  <span className="pickPart placeholder">
                    <i className="swatch" />
                    <strong>{DEFAULT_LEAD_NAME}</strong>
                    <span style={{ width: 14 }} />
                  </span>
                  <div className="line octave">
                    <span className="ib small placeholder" />
                    <span className="mono bone" />
                    <span className="ib small placeholder" />
                  </div>
                  <div className="grow" />
                  <span className="chip desktop placeholder">{t(locale, "ghost")}</span>
                  <span className="chip snapValue placeholder">
                    <span className="desktop">{t(locale, "grid")}</span>
                    <span className="mono" />
                  </span>
                  <div className="line pack history">
                    <span className="ib small placeholder" />
                    <span className="desktop">
                      <span className="ib small placeholder" />
                    </span>
                  </div>
                  <span className="ib small editTrigger placeholder" />
                </div>
              </>
            }
            matrix={
              <div className="matrix pendingRoll" tabIndex={-1}>
                <section className="paper" aria-label={t(locale, "roll")} aria-busy="true">
                  <div className="ruler" aria-hidden="true" />
                  <div className="keys" aria-hidden="true" />
                  <div className="notes" aria-hidden="true" />
                </section>
                <output>{waiting && t(locale, "studioLoading")}</output>
              </div>
            }
          >
            <div className="velocity" aria-hidden="true">
              <b />
              <span className="bone" />
            </div>
            <div className="footline line" aria-hidden="true" inert>
              <span className="dim">{t(locale, "placeNote")}</span>
              <span className="chip placeholder">{t(locale, "soundLevels")}</span>
              <span className="guideBtn placeholder">{t(locale, "howTo")}</span>
            </div>
          </RollLayout>
        </div>
      </main>
    </>
  );
}
