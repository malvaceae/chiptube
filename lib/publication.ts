import type { TuneStatus } from "./validation/schemas";

interface Publication {
  title: string;
  description: string;
  tags: string[];
  status: TuneStatus;
}

interface PublicationApi {
  requestUpload(input: {
    accountId: string;
    fileSize: number;
    contentType: "audio/midi";
  }): Promise<{ uploadId: string; uploadHandle: { getUrl(): string } }>;
  create(input: Publication & { uploadId: string }): Promise<{ id: string }>;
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
  const contentType = "audio/midi";
  const { uploadId, uploadHandle } = await api.requestUpload({
    accountId,
    fileSize: file.size,
    contentType,
  });
  try {
    signal.throwIfAborted();
    // FileBucketのuploadはAbortSignalを受け付けない。
    const response = await fetch(uploadHandle.getUrl(), {
      method: "PUT",
      body: file,
      headers: { "Content-Type": contentType },
      signal,
      credentials: "omit",
    });
    if (!response.ok) throw new Error("MIDI upload failed");
    signal.throwIfAborted();
    onCommit(uploadId);
    return (await api.create({ ...fields, uploadId })).id;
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
