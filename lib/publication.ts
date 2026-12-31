import { MIDI_CONTENT_TYPE, type TuneStatus } from "./validation/schemas";

interface Publication {
  title: string;
  description: string;
  tags: string[];
  status: TuneStatus;
}

export function hasUploadEdits(suggestedTitle: string, fields: Publication, tagDraft: string) {
  return (
    fields.title !== suggestedTitle ||
    fields.description !== "" ||
    fields.tags.length > 0 ||
    tagDraft !== "" ||
    fields.status !== "draft"
  );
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
