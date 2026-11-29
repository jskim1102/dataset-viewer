import type {
  DatasetRow,
  IssueRow,
  Job,
  PageResponse,
  UploadSession,
} from "./client";
import type { CollectedFile } from "../components/DropZone";

const DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024;
const MAX_CHUNK_ATTEMPTS = 3;
const RESUME_PREFIX = "dataset-viewer:upload:";

interface UploadCreated {
  upload_id: number;
  chunk_size: number;
  received: number[];
}

interface JobCreated {
  job_id: number;
}

interface ResumeRecord {
  uploadId: number;
  chunkSize: number;
  jobId?: number;
}

interface PreparedUpload {
  item: CollectedFile;
  resumeKey: string;
  session: UploadSession;
  chunkSize: number;
  jobId?: number;
}

interface ErrorDetail {
  message?: string;
  required_bytes?: number;
  available_bytes?: number;
}

export interface PreparedUploadBatch {
  datasetId: number;
  uploads: PreparedUpload[];
  totalBytes: number;
}

export interface UploadProgress {
  uploadedBytes: number;
  totalBytes: number;
  currentPath: string;
}

export interface UploadCallbacks {
  onTransfer?: (progress: UploadProgress) => void;
}

export class UploadError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly requiredBytes?: number,
    public readonly availableBytes?: number,
  ) {
    super(message);
    this.name = "UploadError";
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

async function responseError(response: Response): Promise<UploadError> {
  let message = `요청 실패 (${response.status})`;
  let requiredBytes: number | undefined;
  let availableBytes: number | undefined;
  try {
    const body = (await response.json()) as { detail?: string | ErrorDetail };
    if (typeof body.detail === "string") {
      message = body.detail;
    } else if (body.detail) {
      message = body.detail.message ?? message;
      requiredBytes = body.detail.required_bytes;
      availableBytes = body.detail.available_bytes;
    }
  } catch {
    // Keep the status-based fallback for non-JSON responses.
  }
  return new UploadError(
    response.status,
    message,
    requiredBytes,
    availableBytes,
  );
}

async function requestJson<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) {
    throw await responseError(response);
  }
  return (await response.json()) as T;
}

async function requestVoid(path: string, init?: RequestInit): Promise<void> {
  const response = await fetch(path, init);
  if (!response.ok) {
    throw await responseError(response);
  }
}

function fingerprint(datasetId: number, item: CollectedFile): string {
  const value = [
    datasetId,
    item.relPath,
    item.file.size,
    item.file.lastModified,
  ].join(":");
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${RESUME_PREFIX}${(hash >>> 0).toString(16)}`;
}

function readResume(key: string): ResumeRecord | null {
  try {
    const value = window.localStorage.getItem(key);
    if (!value) {
      return null;
    }
    const parsed = JSON.parse(value) as Partial<ResumeRecord>;
    return typeof parsed.uploadId === "number"
      ? {
          uploadId: parsed.uploadId,
          chunkSize:
            typeof parsed.chunkSize === "number"
              ? parsed.chunkSize
              : DEFAULT_CHUNK_SIZE,
          jobId: parsed.jobId,
        }
      : null;
  } catch {
    return null;
  }
}

function writeResume(key: string, record: ResumeRecord): void {
  window.localStorage.setItem(key, JSON.stringify(record));
}

function expectedSize(item: CollectedFile): number {
  return item.kind === "zip"
    ? Math.max(item.file.size, item.file.size * 4)
    : item.file.size;
}

async function preflightBatch(
  datasetId: number,
  accepted: readonly CollectedFile[],
): Promise<void> {
  const totalSize = accepted.reduce((sum, item) => sum + item.file.size, 0);
  const largestFileSize = accepted.reduce(
    (largest, item) => Math.max(largest, item.file.size),
    0,
  );
  const expectedExtractedSize = accepted.reduce(
    (sum, item) => sum + expectedSize(item),
    0,
  );
  await requestVoid(
    `/api/datasets/${datasetId}/upload-batches/preflight`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        total_size: totalSize,
        largest_file_size: largestFileSize,
        file_count: accepted.length,
        expected_extracted_size: expectedExtractedSize,
      }),
    },
  );
}

async function createSession(
  datasetId: number,
  item: CollectedFile,
): Promise<UploadCreated> {
  return requestJson<UploadCreated>(`/api/datasets/${datasetId}/uploads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      filename: item.relPath,
      size: item.file.size,
      chunk_size: DEFAULT_CHUNK_SIZE,
      kind: item.kind === "zip" ? "zip" : "file",
      file_count: 1,
      expected_extracted_size: expectedSize(item),
    }),
  });
}

async function getSession(uploadId: number): Promise<UploadSession> {
  return requestJson<UploadSession>(`/api/uploads/${uploadId}`);
}

async function putChunk(
  uploadId: number,
  chunkNumber: number,
  content: Blob,
): Promise<void> {
  let lastError: UploadError | null = null;
  for (let attempt = 1; attempt <= MAX_CHUNK_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(
        `/api/uploads/${uploadId}/chunks/${chunkNumber}`,
        { method: "PUT", body: content },
      );
      if (!response.ok) {
        throw await responseError(response);
      }
      return;
    } catch (error) {
      lastError =
        error instanceof UploadError
          ? error
          : new UploadError(0, "청크 전송 중 네트워크 오류가 발생했습니다.");
      if (
        attempt === MAX_CHUNK_ATTEMPTS ||
        (lastError.status > 0 && lastError.status < 500)
      ) {
        throw lastError;
      }
      await delay(250 * 2 ** (attempt - 1));
    }
  }
  throw lastError ?? new UploadError(0, "청크 전송에 실패했습니다.");
}

async function completeBatch(
  datasetId: number,
  uploadIds: readonly number[],
): Promise<JobCreated> {
  return requestJson<JobCreated>(
    `/api/datasets/${datasetId}/upload-batches/complete`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ upload_ids: uploadIds }),
    },
  );
}

export async function createDataset(name: string): Promise<DatasetRow> {
  return requestJson<DatasetRow>("/api/datasets", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
}

export async function prepareUploadBatch(
  datasetId: number,
  collected: readonly CollectedFile[],
): Promise<PreparedUploadBatch> {
  const accepted = collected.filter((item) => item.kind !== "other");
  if (accepted.length === 0) {
    throw new UploadError(422, "업로드할 파일이 없습니다.");
  }
  await preflightBatch(datasetId, accepted);

  const uploads: PreparedUpload[] = [];
  for (const item of accepted) {
    const resumeKey = fingerprint(datasetId, item);
    let resume = readResume(resumeKey);
    let session: UploadSession | null = null;
    if (resume) {
      try {
        session = await getSession(resume.uploadId);
        if (session.size !== item.file.size) {
          session = null;
          resume = null;
          window.localStorage.removeItem(resumeKey);
        }
      } catch (error) {
        if (!(error instanceof UploadError) || error.status !== 404) {
          throw error;
        }
        resume = null;
        window.localStorage.removeItem(resumeKey);
      }
    }

    if (session?.state === "aborted") {
      window.localStorage.removeItem(resumeKey);
      throw new UploadError(
        409,
        `${item.relPath}: 중단된 업로드입니다. 파일을 다시 선택해 처음부터 시작하세요.`,
      );
    }
    if (!session) {
      const created = await createSession(datasetId, item);
      resume = {
        uploadId: created.upload_id,
        chunkSize: created.chunk_size,
      };
      writeResume(resumeKey, resume);
      session = {
        upload_id: created.upload_id,
        chunk_size: created.chunk_size,
        received: created.received,
        size: item.file.size,
        state: "open",
      };
    } else if (resume && resume.chunkSize !== session.chunk_size) {
      resume = {
        ...resume,
        chunkSize: session.chunk_size,
      };
      writeResume(resumeKey, resume);
    }
    uploads.push({
      item,
      resumeKey,
      session,
      chunkSize:
        session.chunk_size ?? resume?.chunkSize ?? DEFAULT_CHUNK_SIZE,
      jobId: resume?.jobId,
    });
  }
  return {
    datasetId,
    uploads,
    totalBytes: accepted.reduce((sum, item) => sum + item.file.size, 0),
  };
}

export async function transferUploadBatch(
  batch: PreparedUploadBatch,
  callbacks: UploadCallbacks = {},
): Promise<number | null> {
  const openUploadIds: number[] = [];
  let completedBytes = 0;
  for (const upload of batch.uploads) {
    if (upload.session.state === "complete") {
      completedBytes += upload.item.file.size;
      callbacks.onTransfer?.({
        uploadedBytes: completedBytes,
        totalBytes: batch.totalBytes,
        currentPath: upload.item.relPath,
      });
      continue;
    }

    const received = new Set(upload.session.received);
    const chunkCount =
      upload.item.file.size === 0
        ? 0
        : Math.ceil(upload.item.file.size / upload.chunkSize);
    for (let chunkNumber = 0; chunkNumber < chunkCount; chunkNumber += 1) {
      const start = chunkNumber * upload.chunkSize;
      const end = Math.min(
        upload.item.file.size,
        start + upload.chunkSize,
      );
      if (!received.has(chunkNumber)) {
        await putChunk(
          upload.session.upload_id,
          chunkNumber,
          upload.item.file.slice(start, end),
        );
      }
      callbacks.onTransfer?.({
        uploadedBytes: completedBytes + end,
        totalBytes: batch.totalBytes,
        currentPath: upload.item.relPath,
      });
    }
    completedBytes += upload.item.file.size;
    openUploadIds.push(upload.session.upload_id);
  }

  if (openUploadIds.length === 0) {
    return batch.uploads.find((upload) => upload.jobId !== undefined)?.jobId ??
      null;
  }
  const created = await completeBatch(batch.datasetId, openUploadIds);
  for (const upload of batch.uploads) {
    if (openUploadIds.includes(upload.session.upload_id)) {
      writeResume(upload.resumeKey, {
        uploadId: upload.session.upload_id,
        chunkSize: upload.chunkSize,
        jobId: created.job_id,
      });
    }
  }
  return created.job_id;
}

export async function pollJob(
  jobId: number,
  onJob: (job: Job) => void,
): Promise<Job> {
  while (true) {
    const job = await requestJson<Job>(`/api/jobs/${jobId}`);
    onJob(job);
    if (job.state === "done" || job.state === "failed") {
      return job;
    }
    await delay(1000);
  }
}

export async function getAllIssues(datasetId: number): Promise<IssueRow[]> {
  const items: IssueRow[] = [];
  let total = 1;
  while (items.length < total) {
    const page = await requestJson<PageResponse<IssueRow>>(
      `/api/datasets/${datasetId}/issues?offset=${items.length}&limit=1000`,
    );
    total = page.total;
    items.push(...page.items);
    if (page.items.length === 0) {
      break;
    }
  }
  return items;
}
