import Link from "next/link";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AccountProblem } from "@/components/shell/current-user";
import { Dialog } from "@/components/ui/dialog";
import { preventRepeatEnter } from "@/components/ui/panel-activation";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import {
  usePublication,
  type usePublicationDraft,
  usePublicationExit,
} from "@/hooks/use-publication";
import { t, type MessageKey } from "@/lib/i18n";
import { Review, type Payload, type Submission } from "./review";
import { TuneFields, type TuneFieldsValue } from "./tune-fields";

interface PublicationProps {
  draft: ReturnType<typeof usePublicationDraft>;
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
  const { accountId } = props.draft;
  if (!accountId && (loading || problem || user?.deleting)) {
    return (
      <Dialog
        title={t(locale, props.beforeSignIn ? "fromStudio" : "uploadMidiCta")}
        deferCloseEnter
        onDismiss={props.onDismiss}
      >
        {problem ? (
          <AccountProblem inModal />
        ) : (
          <output>{t(locale, loading ? "loading" : "removalPending")}</output>
        )}
      </Dialog>
    );
  }
  if (!accountId) {
    return (
      <Dialog title={t(locale, "uploadLogin")} deferCloseEnter onDismiss={props.onDismiss}>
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
      key={accountId}
      {...props}
      accountId={accountId}
      owner={user ? user.displayName + " @" + user.username : undefined}
    />
  );
}

function SubmissionDialog({
  accountId,
  draft: { setDraftOwner },
  owner,
  filename,
  preview,
  children,
  prepare,
  beforeSignIn,
  onDismiss,
}: PublicationProps & { accountId: string; owner?: string }) {
  const publication = usePublication(accountId);
  const locale = useLocale();
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [failed, setFailed] = useState(false);
  const { phase, busy, locked, memoryOnly, send, error } = publication;
  useLayoutEffect(() => {
    if (locked) return;
    setDraftOwner(accountId);
    return () => setDraftOwner(undefined);
  }, [accountId, locked, setDraftOwner]);
  const studio = !!beforeSignIn;
  const checking = phase === "unknown" || (!submission && phase === "committing");
  const [edited, setEdited] = useState(false);
  const keepEditing = useRef<HTMLButtonElement>(null);
  const accountProblem = useRef<HTMLDivElement>(null);
  const confirmExit = phase === "idle" && (studio ? edited : filename !== undefined);
  const exit = usePublicationExit(confirmExit, busy, studio, onDismiss);

  function review(fields: TuneFieldsValue) {
    if (!owner || !prepare || locked) return;
    try {
      setSubmission({ fields, ...prepare() });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }

  // 遷移を待つ間に破棄ボタンの下の投稿ボタンを押せないようにする。
  if (exit.leaving) return null;
  if (phase === "complete") {
    const status = submission?.fields.status;
    return (
      <Dialog title={t(locale, "uploadResult")} deferCloseEnter onDismiss={onDismiss}>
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
  if (owner) {
    if (checking) heading = "checkUpload";
    else if (submission) heading = "reviewTitle";
    else if (preview) heading = "previewOriginal";
  }

  return (
    <Dialog
      title={t(locale, heading)}
      onDismiss={exit.dismiss}
      deferCloseEnter
      locked={busy}
      initialFocus={owner ? undefined : accountProblem}
    >
      <TuneFields
        suspended={!owner}
        filename={filename}
        ready={!!prepare}
        hidden={!!submission || !!preview || checking}
        onEditedChange={studio ? setEdited : undefined}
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
      {!owner ? (
        <div ref={accountProblem} tabIndex={-1}>
          <AccountProblem inModal />
        </div>
      ) : checking ? (
        <>
          <p role="alert">{t(locale, "uploadUnknown")}</p>
          {memoryOnly && (
            <p role="alert">
              {t(locale, "uploadNotRemembered")}{" "}
              <Link href="/settings?tab=tunes">{t(locale, "tabMyTunes")}</Link>
            </p>
          )}
          <button
            type="button"
            className="primary"
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
            onKeyDown={preventRepeatEnter}
            onClick={() => {
              if (!busy) void send();
            }}
          >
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
      {exit.confirming && (
        <Dialog
          title={t(locale, "discardUpload")}
          onDismiss={exit.resume}
          initialFocus={keepEditing}
        >
          <p>{t(locale, studio ? "discardStudioUploadHint" : "discardUploadHint")}</p>
          <div className="actions">
            <button ref={keepEditing} type="button" className="primary grow" onClick={exit.resume}>
              {t(locale, "keepEditing")}
            </button>
            <button type="button" className="minor danger" onClick={exit.discard}>
              {t(locale, "discard")}
            </button>
          </div>
        </Dialog>
      )}
    </Dialog>
  );
}
