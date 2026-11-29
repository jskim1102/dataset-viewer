export type DatasetStatus = "pending" | "processing" | "ready" | "failed";
export type JobState = "queued" | "running" | "done" | "failed";
export type JobPhase =
  | "uploading"
  | "extracting"
  | "collecting"
  | "parsing"
  | "storing"
  | "deriving"
  | "thumbnailing"
  | "done";
export type UploadSessionState = "open" | "complete" | "aborted";

export interface DatasetRow {
  id: number;
  name: string;
  image_count: number;
  annotation_count: number;
  class_count: number;
  created_at: string;
  status: DatasetStatus;
}

export interface DatasetDetail extends DatasetRow {
  splits: { split: string; image_count: number }[];
}

export interface ImageRow {
  id: number;
  stem: string;
  filename: string;
  split: string | null;
  width: number;
  height: number;
  box_count: number;
  is_modified: boolean;
}

export interface Box {
  id: number;
  class_id: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
}

export interface ClassRow {
  class_id: number;
  name: string;
}

export interface Job {
  job_id: number;
  state: JobState;
  total: number;
  processed: number;
  failed: number;
  phase: string;
}

export interface UploadSession {
  upload_id: number;
  chunk_size: number;
  received: number[];
  size: number;
  state: UploadSessionState;
}

export type IssueKind =
  | "image_without_label"
  | "label_without_image"
  | "broken_label"
  | "rejected_file"
  | "duplicate_skipped"
  | "ignored_file"
  | "class_conflict";

export interface IssueRow {
  kind: IssueKind;
  path: string;
  detail: string;
}

export interface DatasetListItem extends DatasetRow {
  active_job: Job | null;
}

export interface PageResponse<T> {
  items: T[];
  total: number;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let message = `요청 실패 (${response.status})`;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string") {
        message = body.detail;
      }
    } catch {
      // Non-JSON errors retain the status-based message.
    }
    throw new ApiError(response.status, message);
  }
  return (await response.json()) as T;
}

export async function apiGet<T>(path: string): Promise<T> {
  return readJson<T>(await fetch(path));
}

export async function apiPost<T>(path: string): Promise<T> {
  return readJson<T>(
    await fetch(path, {
      method: "POST",
    }),
  );
}

export async function apiPut<T>(
  path: string,
  body: unknown,
): Promise<T> {
  return readJson<T>(
    await fetch(path, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

export async function apiPatch<T>(
  path: string,
  body: unknown,
): Promise<T> {
  return readJson<T>(
    await fetch(path, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

export async function apiDelete(path: string): Promise<void> {
  const response = await fetch(path, { method: "DELETE" });
  if (!response.ok) {
    await readJson<never>(response);
  }
}

export function appHref(path: string): string {
  const target = new URL(path, window.location.origin);
  return `${target.pathname}${target.search}`;
}

export async function getDatasets(): Promise<
  PageResponse<DatasetListItem>
> {
  return apiGet("/api/datasets?offset=0&limit=200");
}

export async function getAllDatasetItems(): Promise<DatasetListItem[]> {
  const items: DatasetListItem[] = [];
  let offset = 0;
  while (true) {
    const page = await apiGet<PageResponse<DatasetListItem>>(
      `/api/datasets?offset=${offset}&limit=200`,
    );
    items.push(...page.items);
    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) {
      return items;
    }
  }
}

export async function renameDataset(
  datasetId: number,
  name: string,
): Promise<{ id: number; name: string }> {
  return apiPatch(`/api/datasets/${datasetId}`, { name });
}

export async function deleteDataset(datasetId: number): Promise<void> {
  return apiDelete(`/api/datasets/${datasetId}`);
}

export async function startDatasetExport(
  datasetId: number,
): Promise<{ job_id: number }> {
  return apiPost(`/api/datasets/${datasetId}/export`);
}

export async function getJob(jobId: number): Promise<Job> {
  return apiGet(`/api/jobs/${jobId}`);
}

export function exportDownloadUrl(jobId: number): string {
  return `/api/exports/${jobId}/download`;
}

export function imageResourceUrl(
  imageId: number,
  kind: "file" | "thumb" = "file",
): string {
  return `/api/images/${imageId}/${kind}`;
}
