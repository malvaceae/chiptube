import { MIDI_CONTENT_TYPE, type TuneStatus } from "./validation/schemas";

interface Publication {
  title: string;
  description: string;
  tags: string[];
  status: TuneStatus;
}

export function hasTuneEdits(base: Publication, fields: Publication, tagDraft: string) {
  return (
    fields.title !== base.title ||
    fields.description !== base.description ||
    fields.status !== base.status ||
    tagDraft !== "" ||
    fields.tags.length !== base.tags.length ||
    fields.tags.some((tag, i) => tag !== base.tags[i])
  );
}

export function hasUploadEdits(suggestedTitle: string, fields: Publication, tagDraft: string) {
  return hasTuneEdits(
    { title: suggestedTitle, description: "", tags: [], status: "draft" },
    fields,
    tagDraft,
  );
}

export function preventRepeatPress({ view, detail, clientX, clientY, timeStamp }: MouseEvent) {
  if (!view || !detail) return;
  // 400ms間隔の連打を含め、480ms空けた操作は通す。連打でも最初の2間隔で打ち切る。
  const interval = 450;
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const end = () => controller.abort();
  let last = timeStamp;
  let pressed = false;
  function guard(event: MouseEvent) {
    if (event.type === "pointerdown") {
      if (
        event.button !== 0 ||
        event.timeStamp - last >= interval ||
        event.timeStamp - timeStamp >= 2 * interval ||
        Math.hypot(event.clientX - clientX, event.clientY - clientY) > 12
      )
        return end();
      last = event.timeStamp;
      pressed = true;
    } else {
      if (!pressed || !event.detail || event.button !== 0) return;
      pressed = false;
    }
    event.preventDefault();
    event.stopPropagation();
  }
  view.addEventListener("pointerdown", guard, options);
  view.addEventListener("click", guard, options);
  for (const type of ["keydown", "wheel", "pointercancel"])
    view.addEventListener(type, end, { ...options, passive: true });
  // 期限直前に止めた押下に対応するclickまで受け取る。
  setTimeout(end, 3 * interval);
}

interface PublicationApi {
  requestUpload(
    accountId: string,
    input: { fileSize: number },
  ): Promise<{ uploadId: string; uploadHandle: { getUrl(): string } }>;
  create(accountId: string, input: Publication & { uploadId: string }): Promise<{ id: string }>;
  cancelUpload(accountId: string, uploadId: string): Promise<{ id: string | null }>;
}

export class UnknownPublication extends Error {
  constructor(
    readonly uploadId: string,
    cause?: unknown,
  ) {
    super("Publication status unknown", { cause });
  }
}

export async function publish(
  api: PublicationApi,
  accountId: string,
  file: Blob,
  fields: Publication,
  signal: AbortSignal,
  onCommit: (uploadId: string) => void,
) {
  signal.throwIfAborted();
  const { uploadId, uploadHandle } = await api.requestUpload(accountId, { fileSize: file.size });
  try {
    signal.throwIfAborted();
    // FileBucketのuploadはAbortSignalを受け付けない。
    const response = await fetch(uploadHandle.getUrl(), {
      method: "PUT",
      body: file,
      headers: { "Content-Type": MIDI_CONTENT_TYPE },
      signal,
      credentials: "omit",
    });
    if (!response.ok) throw new Error("MIDI upload failed");
    signal.throwIfAborted();
    onCommit(uploadId);
    return (await api.create(accountId, { ...fields, uploadId })).id;
  } catch (error) {
    try {
      // 確定応答を失った場合も、同じ受付の取消結果で成功と未確定を区別できる。
      const result = await api.cancelUpload(accountId, uploadId);
      if (result.id) return result.id;
    } catch (cancelError) {
      if (!signal.aborted) throw new UnknownPublication(uploadId, cancelError);
    }
    throw error;
  }
}
