import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { usePublication } from "@/hooks/use-publication";
import { AccountProblem } from "@/components/shell/current-user";
import { Dialog } from "@/components/ui/dialog";
import { t } from "@/lib/i18n";
import { TuneFields, type TuneFieldsValue } from "./tune-fields";
import { Review, type Submission, type Payload } from "./review";
interface PublicationProps {
  children: ReactNode;
  filename?: string;
  prepare?: () => Payload;
  onDismiss?: () => void;
  beforeSignIn?: () => Promise<boolean>;
}

export function Publication({
  children,
  filename,
  prepare,
  onDismiss,
  beforeSignIn,
}: PublicationProps) {
  const { user, loading, problem, signIn } = useCurrentUser();
  const locale = useLocale();
  const publication = usePublication(user?.id);
  const { phase, locked, send, busy } = publication;
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [failed, setFailed] = useState(false);
  function review(fields: TuneFieldsValue) {
    if (!prepare || locked) return;
    try {
      setSubmission({ ...prepare(), fields });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  const unknown = phase === "unknown" || (!submission && phase === "committing");
  const title = t(
    locale,
    submission && !unknown ? "reviewTitle" : onDismiss ? "fromStudio" : "uploadMidiCta",
  );
  const content =
    loading || user?.deleting ? (
      <output>{t(locale, loading ? "loading" : "removalPending")}</output>
    ) : problem ? (
      <AccountProblem />
    ) : !user ? (
      <div className="stack">
        <p>{t(locale, onDismiss ? "studioSignInToPublish" : "signInToUpload")}</p>
        <button
          type="button"
          className="primary"
          onClick={async () => {
            if (!beforeSignIn || (await beforeSignIn())) signIn();
            else setFailed(true);
          }}
        >
          {t(locale, "signIn")}
        </button>
        {failed && <p role="alert">{t(locale, "studioSaveFailed")}</p>}
      </div>
    ) : (
      <>
        <div className="stack" hidden={!!submission || unknown}>
          {children}
          {filename && (
            <TuneFields hidden={!prepare} filename={filename} onSubmit={review}>
              {failed && <p role="alert">{t(locale, "publishFailed")}</p>}
              <button type="submit" className="primary">
                {t(locale, "reviewButton")}
              </button>
            </TuneFields>
          )}
          {!submission && !unknown && publication.error && <p role="alert">{publication.error}</p>}
        </div>
        {unknown ? (
          <div className="stack">
            <p role="alert">{t(locale, "uploadUnknown")}</p>
            {publication.memoryOnly && (
              <p className="warn">
                {t(locale, "uploadNotRemembered")}{" "}
                <Link href="/settings?tab=tunes">{t(locale, "tabMyTunes")}</Link>
              </p>
            )}
            <button type="button" className="primary" disabled={busy} onClick={() => void send()}>
              {t(locale, busy ? "loading" : "checkUpload")}
            </button>
          </div>
        ) : (
          submission && (
            <Review
              submission={submission}
              studio={!!onDismiss}
              owner={user.displayName + " @" + user.username}
              publication={publication}
              onBack={() => setSubmission(null)}
            />
          )
        )}
      </>
    );
  return onDismiss ? (
    <Dialog title={title} onDismiss={onDismiss} locked={busy}>
      {content}
    </Dialog>
  ) : (
    <main className="frame subpage" id="body" tabIndex={-1}>
      <div className="narrow stack">
        <h1>{title}</h1>
        {content}
      </div>
    </main>
  );
}
