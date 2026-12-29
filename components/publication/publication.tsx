import Link from "next/link";
import { useState, type ReactNode } from "react";
import { AccountProblem } from "@/components/shell/current-user";
import { Dialog } from "@/components/ui/dialog";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { usePublication } from "@/hooks/use-publication";
import { t, type MessageKey } from "@/lib/i18n";
import { Review, type Payload, type Submission } from "./review";
import { TuneFields, type TuneFieldsValue } from "./tune-fields";

interface PublicationProps {
  children: ReactNode;
  filename?: string;
  preview?: ReactNode;
  prepare?: () => Payload;
  onDismiss: () => void;
  beforeSignIn?: () => Promise<string | null>;
}

export function Publication(props: PublicationProps) {
  const { user, loading, problem, signIn } = useCurrentUser();
  const locale = useLocale();
  const [failed, setFailed] = useState(false);
  if (loading || problem || user?.deleting) {
    return (
      <Dialog
        title={t(locale, props.beforeSignIn ? "fromStudio" : "uploadMidiCta")}
        onDismiss={props.onDismiss}
      >
        {problem ? (
          <AccountProblem />
        ) : (
          <output>{t(locale, loading ? "loading" : "removalPending")}</output>
        )}
      </Dialog>
    );
  }
  if (!user) {
    return (
      <Dialog title={t(locale, "uploadLogin")} onDismiss={props.onDismiss}>
        {props.beforeSignIn && (
          <div className="info">
            <strong>{t(locale, "keepProject")}</strong>
            <p>{t(locale, "studioSignInToPublish")}</p>
          </div>
        )}
        {failed && <p role="alert">{t(locale, "studioSaveFailed")}</p>}
        <button
          type="button"
          className="primary"
          onClick={async () => {
            const target = await props.beforeSignIn?.();
            if (target === null) setFailed(true);
            else signIn(target);
          }}
        >
          {t(locale, "resumeUpload")}
        </button>
      </Dialog>
    );
  }
  return (
    <SubmissionDialog
      key={user.id}
      {...props}
      accountId={user.id}
      owner={user.displayName + " @" + user.username}
    />
  );
}

function SubmissionDialog({
  accountId,
  owner,
  filename,
  preview,
  children,
  prepare,
  beforeSignIn,
  onDismiss,
}: PublicationProps & { accountId: string; owner: string }) {
  const publication = usePublication(accountId);
  const locale = useLocale();
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [failed, setFailed] = useState(false);
  const { phase, busy, locked, memoryOnly, send, error } = publication;
  const studio = !!beforeSignIn;
  const checking = phase === "unknown" || (!submission && phase === "committing");

  function review(fields: TuneFieldsValue) {
    if (!prepare || locked) return;
    try {
      setSubmission({ fields, ...prepare() });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }

  if (phase === "complete") {
    const status = submission?.fields.status;
    return (
      <Dialog title={t(locale, "uploadResult")} onDismiss={onDismiss}>
        <div className="info">
          <strong>
            {t(
              locale,
              !status ? "uploaded" : status === "published" ? "uploadedPublic" : "uploadedDraft",
            )}
          </strong>
          <p>{t(locale, "manageUploaded")}</p>
        </div>
        <Link className="primary" href="/settings?tab=tunes" replace={!studio}>
          {t(locale, "goToUploads")}
        </Link>
      </Dialog>
    );
  }
  let heading: MessageKey = studio ? "fromStudio" : "uploadMidiCta";
  if (checking) heading = "checkUpload";
  else if (submission) heading = "reviewTitle";
  else if (preview) heading = "previewOriginal";

  return (
    <Dialog title={t(locale, heading)} onDismiss={onDismiss} locked={busy}>
      <TuneFields
        filename={filename}
        ready={!!prepare}
        hidden={!!submission || !!preview || checking}
        onSubmit={review}
        error={
          failed
            ? "publishFailed"
            : !submission && error && !checking
              ? "uploadNotSaved"
              : undefined
        }
      >
        {children}
      </TuneFields>
      {checking ? (
        <>
          <p role="alert">{t(locale, "uploadUnknown")}</p>
          {memoryOnly && (
            <p role="alert">
              {t(locale, "uploadNotRemembered")}{" "}
              <Link href="/settings?tab=tunes">{t(locale, "tabMyTunes")}</Link>
            </p>
          )}
          <button type="button" className="primary" disabled={busy} onClick={() => void send()}>
            {t(locale, busy ? "loading" : "checkUpload")}
          </button>
        </>
      ) : submission ? (
        <Review
          submission={submission}
          owner={owner}
          studio={studio}
          publication={publication}
          onBack={() => setSubmission(null)}
        />
      ) : (
        preview
      )}
    </Dialog>
  );
}
