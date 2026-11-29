import { useEffect, useMemo, useRef, useState } from "react";

import {
  apiGet,
  appHref,
  getAllDatasetItems,
  type DatasetDetail,
  type DatasetListItem,
  type IssueKind,
  type IssueRow,
  type Job,
  type JobPhase,
  type JobState,
} from "../api/client";
import {
  createDataset,
  getAllIssues,
  pollJob,
  prepareUploadBatch,
  transferUploadBatch,
  UploadError,
} from "../api/upload";
import DropZone, {
  type CollectedFile,
} from "../components/DropZone";

const PHASES: readonly { phase: JobPhase; label: string }[] = [
  { phase: "uploading", label: "전송" },
  { phase: "extracting", label: "해제" },
  { phase: "collecting", label: "수집" },
  { phase: "parsing", label: "파싱" },
  { phase: "storing", label: "저장" },
  { phase: "deriving", label: "파생본" },
  { phase: "thumbnailing", label: "썸네일" },
  { phase: "done", label: "완료" },
] as const;

const ISSUE_ORDER: readonly IssueKind[] = [
  "image_without_label",
  "label_without_image",
  "broken_label",
  "rejected_file",
  "duplicate_skipped",
  "ignored_file",
  "class_conflict",
] as const;

const ISSUE_LABEL: Record<IssueKind, string> = {
  image_without_label: "라벨 없는 이미지",
  label_without_image: "이미지 없는 라벨",
  broken_label: "깨진 라벨 줄",
  rejected_file: "거부된 파일",
  duplicate_skipped: "중복 스킵",
  ignored_file: "대상 아닌 파일",
  class_conflict: "클래스 이름 충돌",
};

const ISSUE_HELP: Record<IssueKind, string> = {
  image_without_label: "이미지는 저장됐지만 짝 라벨이 없습니다.",
  label_without_image: "라벨과 같은 묶음·이름의 이미지가 없습니다.",
  broken_label: "형식이나 좌표가 잘못된 라벨 줄을 건너뛰었습니다.",
  rejected_file: "이미지 검증에 실패해 데이터셋에 넣지 않았습니다.",
  duplicate_skipped: "기존 이미지나 같은 입력의 중복을 보존하고 건너뛰었습니다.",
  ignored_file: "지원 대상이 아니어서 변환하지 않고 보고만 합니다.",
  class_conflict: "기존 이름을 유지했으며 새 이름을 확인해야 합니다.",
};

interface CompletionStats {
  images: number;
  annotations: number;
  classes: number;
}

function suggestedNameBase(
  files: readonly CollectedFile[],
  now: Date = new Date(),
): string {
  if (files.length === 1 && files[0].kind === "zip") {
    const filename = files[0].file.name;
    const lastDot = filename.lastIndexOf(".");
    const stem = (lastDot > 0 ? filename.slice(0, lastDot) : filename).trim();
    if (stem) {
      return stem;
    }
  }

  const topFolders = new Set(
    files
      .map((item) => item.relPath.replace(/^\/+/, "").split("/"))
      .filter((parts) => parts.length > 1)
      .map((parts) => parts[0])
      .filter(Boolean),
  );
  const allFilesAreInFolders =
    files.length > 0 &&
    files.every(
      (item) =>
        item.relPath.replace(/^\/+/, "").split("/").length > 1,
    );
  if (allFilesAreInFolders && topFolders.size === 1) {
    return [...topFolders][0];
  }

  const pad = (value: number) => String(value).padStart(2, "0");
  return [
    "upload-",
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    "-",
    pad(now.getHours()),
    pad(now.getMinutes()),
  ].join("");
}

function avoidExistingName(
  suggested: string,
  datasets: readonly DatasetListItem[],
): string {
  const names = new Set(datasets.map((dataset) => dataset.name));
  if (!names.has(suggested)) {
    return suggested;
  }
  let suffix = 2;
  while (names.has(`${suggested}-${suffix}`)) {
    suffix += 1;
  }
  return `${suggested}-${suffix}`;
}

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (minutes === 0) {
    return `${remainder}초`;
  }
  return `${minutes}분 ${String(remainder).padStart(2, "0")}초`;
}

function VirtualIssueList({ items }: { items: readonly IssueRow[] }) {
  const preserveDetail = items.some(
    (issue) => issue.kind === "class_conflict",
  );
  const rowHeight = preserveDetail ? 54 : 34;
  const viewportHeight = 204;
  const [scrollTop, setScrollTop] = useState(0);
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - 4);
  const visibleCount = Math.ceil(viewportHeight / rowHeight) + 8;
  const end = Math.min(items.length, start + visibleCount);

  return (
    <div
      className="issue-virtual-list"
      style={{ height: viewportHeight }}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
    >
      <div
        className="issue-virtual-spacer"
        style={{ height: items.length * rowHeight }}
      >
        {items.slice(start, end).map((issue, offset) => (
          <div
            key={`${issue.kind}-${start + offset}-${issue.path}`}
            className="issue-detail-row"
            style={{
              height: rowHeight,
              transform: `translateY(${(start + offset) * rowHeight}px)`,
            }}
          >
            <span>{issue.path}</span>
            <small
              style={
                issue.kind === "class_conflict"
                  ? {
                      overflow: "visible",
                      textOverflow: "clip",
                      whiteSpace: "normal",
                    }
                  : undefined
              }
            >
              {issue.detail}
            </small>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function Upload() {
  const queryDatasetId = Number(
    new URLSearchParams(window.location.search).get("dataset"),
  );
  const [datasets, setDatasets] = useState<DatasetListItem[]>([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState(
    Number.isInteger(queryDatasetId) && queryDatasetId > 0
      ? String(queryDatasetId)
      : "",
  );
  const [newDatasetName, setNewDatasetName] = useState("");
  const [suggestionBase, setSuggestionBase] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [activeDatasetId, setActiveDatasetId] = useState<number | null>(
    Number.isInteger(queryDatasetId) && queryDatasetId > 0
      ? queryDatasetId
      : null,
  );
  const [collected, setCollected] = useState<CollectedFile[]>([]);
  const [ignoredOpen, setIgnoredOpen] = useState(false);
  const [screen, setScreen] = useState<"collect" | "progress" | "complete">(
    "collect",
  );
  const [state, setState] = useState<JobState>("queued");
  const [phase, setPhase] = useState<string>("uploading");
  const [progress, setProgress] = useState(0);
  const [processed, setProcessed] = useState(0);
  const [total, setTotal] = useState(0);
  const [failed, setFailed] = useState(0);
  const [progressUnit, setProgressUnit] = useState<"items" | "bytes">("items");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [expandedIssue, setExpandedIssue] = useState<IssueKind | null>(null);
  const [issues, setIssues] = useState<IssueRow[]>([]);
  const [completionStats, setCompletionStats] =
    useState<CompletionStats | null>(null);
  const [diskError, setDiskError] = useState<{
    required: number;
    available: number;
  } | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const startedAt = useRef(0);

  useEffect(() => {
    void getAllDatasetItems()
      .then(setDatasets)
      .catch((error: unknown) => {
        setPageError(
          error instanceof Error
            ? error.message
            : "데이터셋 목록을 불러오지 못했습니다.",
        );
      });
  }, []);

  useEffect(() => {
    if (
      selectedDatasetId === "" &&
      suggestionBase &&
      !nameEdited
    ) {
      setNewDatasetName(avoidExistingName(suggestionBase, datasets));
    }
  }, [datasets, nameEdited, selectedDatasetId, suggestionBase]);

  const counts = useMemo(() => {
    const result = {
      image: 0,
      label: 0,
      classfile: 0,
      zip: 0,
      other: 0,
    };
    collected.forEach((item) => {
      result[item.kind] += 1;
    });
    return result;
  }, [collected]);

  const hasZip = counts.zip > 0;
  useEffect(() => {
    if (screen !== "progress") {
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedSeconds(
        Math.floor((Date.now() - startedAt.current) / 1000),
      );
    }, 1000);
    return () => window.clearInterval(timer);
  }, [screen]);

  const rate = elapsedSeconds > 0 ? processed / elapsedSeconds : 0;
  const etaSeconds =
    rate > 0 ? Math.max(0, Math.round((total - processed) / rate)) : null;

  const issueGroups = useMemo(
    () =>
      new Map(
        ISSUE_ORDER.map((kind) => [
          kind,
          issues.filter((issue) => issue.kind === kind),
        ]),
      ),
    [issues],
  );
  const classConflictCount =
    issueGroups.get("class_conflict")?.length ?? 0;

  const ignored = collected.filter((item) => item.kind === "other");
  const targetReady =
    selectedDatasetId !== "" || newDatasetName.trim() !== "";
  const canStart = (counts.image > 0 || counts.zip > 0) && targetReady;
  const targetName = selectedDatasetId === ""
    ? newDatasetName.trim() || "새 데이터셋"
    : datasets.find(
        (dataset) => String(dataset.id) === selectedDatasetId,
      )?.name ?? `데이터셋 ${selectedDatasetId || "미선택"}`;

  const handleJob = (job: Job) => {
    setState(job.state);
    setPhase(job.phase);
    setTotal(job.total);
    setProcessed(job.processed);
    setFailed(job.failed);
    setProgressUnit("items");
    setProgress(
      job.total > 0
        ? Math.min(100, Math.round((job.processed / job.total) * 100))
        : 0,
    );
  };

  const beginUpload = async () => {
    const rawBytes = collected.reduce((sum, item) => sum + item.file.size, 0);
    setDiskError(null);
    setPageError(null);
    setNameError(null);
    setPreparing(true);
    let datasetId = Number(selectedDatasetId);
    try {
      if (selectedDatasetId === "") {
        let dataset;
        try {
          dataset = await createDataset(newDatasetName.trim());
        } catch (error) {
          if (
            error instanceof UploadError &&
            (error.status === 409 || error.status === 422)
          ) {
            setNameError(error.message);
            setScreen("collect");
            setState("queued");
            return;
          }
          throw error;
        }
        datasetId = dataset.id;
        setDatasets((current) => [
          { ...dataset, active_job: null },
          ...current,
        ]);
        setSelectedDatasetId(String(dataset.id));
      }
      if (!Number.isInteger(datasetId) || datasetId <= 0) {
        setPageError("업로드할 데이터셋을 선택하세요.");
        return;
      }

      const batch = await prepareUploadBatch(datasetId, collected);
      setActiveDatasetId(datasetId);
      setScreen("progress");
      setState("running");
      setPhase("uploading");
      setProgress(0);
      setProcessed(0);
      setTotal(rawBytes);
      setFailed(0);
      setProgressUnit("bytes");
      setElapsedSeconds(0);
      startedAt.current = Date.now();

      const jobId = await transferUploadBatch(batch, {
        onTransfer: ({ uploadedBytes, totalBytes }) => {
          setProcessed(uploadedBytes);
          setTotal(totalBytes);
          setProgress(
            totalBytes > 0
              ? Math.min(100, Math.round((uploadedBytes / totalBytes) * 100))
              : 0,
          );
        },
      });

      const terminal =
        jobId === null ? null : await pollJob(jobId, handleJob);
      if (terminal?.state === "failed") {
        setPageError("서버 처리 중 오류가 발생했습니다.");
        return;
      }

      const [issueRows, detail] = await Promise.all([
        getAllIssues(datasetId),
        apiGet<DatasetDetail>(`/api/datasets/${datasetId}`),
      ]);
      setIssues(issueRows);
      setCompletionStats({
        images: detail.image_count,
        annotations: detail.annotation_count,
        classes: detail.class_count,
      });
      setState("done");
      setPhase("done");
      setProgress(100);
      setScreen("complete");
    } catch (error) {
      if (
        error instanceof UploadError &&
        error.status === 507 &&
        error.requiredBytes !== undefined &&
        error.availableBytes !== undefined
      ) {
        setDiskError({
          required: error.requiredBytes,
          available: error.availableBytes,
        });
        setScreen("collect");
        setState("queued");
        return;
      }
      setState("failed");
      setPageError(
        error instanceof Error ? error.message : "업로드에 실패했습니다.",
      );
    } finally {
      setPreparing(false);
    }
  };

  return (
    <main className="page-shell upload-page">
      <header className="upload-header">
        <a href={appHref("/")}>← 목록</a>
        <div className="upload-target">
          <span>업로드 대상</span>
          <select
            aria-label="업로드 대상 데이터셋"
            value={selectedDatasetId}
            onChange={(event) => {
              setSelectedDatasetId(event.target.value);
              setNameError(null);
            }}
          >
            <option value="">새 데이터셋으로 업로드</option>
            {datasets.map((dataset) => (
              <option key={dataset.id} value={dataset.id}>
                {dataset.name}
              </option>
            ))}
          </select>
        </div>
      </header>

      {screen === "collect" && (
        <>
          <h1>데이터셋 업로드</h1>
          <DropZone
            onCollect={(files) => {
              setCollected((current) => [...current, ...files]);
              if (!suggestionBase && files.length > 0) {
                setSuggestionBase(suggestedNameBase(files));
                if (!newDatasetName.trim()) {
                  setNameEdited(false);
                }
              }
              setNameError(null);
            }}
          />

          <section className="collect-summary" aria-label="수집 파일 요약">
            <p>
              수집됨: 이미지 {counts.image.toLocaleString()} · 라벨{" "}
              {counts.label.toLocaleString()} · 클래스파일{" "}
              {counts.classfile.toLocaleString()} · zip{" "}
              {counts.zip.toLocaleString()} ·{" "}
              <button
                className={counts.other > 0 ? "inline-warn" : "inline-muted"}
                type="button"
                onClick={() => setIgnoredOpen((current) => !current)}
              >
                무시됨 {counts.other.toLocaleString()}
              </button>
            </p>
            {ignoredOpen && ignored.length > 0 && (
              <ul className="ignored-list">
                {ignored.map((item) => (
                  <li key={item.relPath}>{item.relPath}</li>
                ))}
              </ul>
            )}
            {diskError && (
              <p className="disk-error" role="alert">
                디스크 여유가 부족합니다 — 필요 약{" "}
                {(diskError.required / 1024 ** 3).toFixed(1)}GB / 현재 여유{" "}
                {(diskError.available / 1024 ** 3).toFixed(1)}GB
              </p>
            )}
            {pageError && (
              <p className="disk-error" role="alert">
                {pageError}
              </p>
            )}
            <div className="collect-actions">
              {selectedDatasetId === "" && (
                <div className="dataset-name-field">
                  <label htmlFor="upload-dataset-name">데이터셋 이름</label>
                  <input
                    id="upload-dataset-name"
                    aria-invalid={nameError ? "true" : undefined}
                    aria-describedby={
                      nameError ? "upload-dataset-name-error" : undefined
                    }
                    placeholder="데이터셋 이름"
                    value={newDatasetName}
                    onChange={(event) => {
                      setNewDatasetName(event.target.value);
                      setNameEdited(true);
                      setNameError(null);
                    }}
                  />
                  {nameError && (
                    <small
                      id="upload-dataset-name-error"
                      className="field-error"
                      role="alert"
                    >
                      {nameError}
                    </small>
                  )}
                </div>
              )}
              <button
                className="button-primary"
                type="button"
                disabled={!canStart || preparing}
                onClick={() => void beginUpload()}
              >
                {preparing ? "검사 중…" : "업로드 시작"}
              </button>
            </div>
          </section>
        </>
      )}

      {screen === "progress" && (
        <section className="progress-panel">
          <h1>{targetName} 업로드 중</h1>
          <ol className="phase-strip" aria-label="업로드 처리 단계">
            {PHASES.map(({ phase: itemPhase, label }, index) => {
              const currentIndex = PHASES.findIndex(
                (item) => item.phase === phase,
              );
              const skipped = !hasZip && itemPhase === "extracting";
              const complete =
                state === "done" ||
                (!skipped && index < currentIndex && state !== "queued");
              const current =
                !skipped && itemPhase === phase && state !== "queued";
              return (
                <li
                  key={itemPhase}
                  className={[
                    skipped || state === "queued" ? "phase-inactive" : "",
                    complete ? "phase-complete" : "",
                    current ? "phase-current" : "",
                    current && state === "failed" ? "phase-failed" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  <span>{label}</span>
                  {current && state === "running" && <small>▲ 현재</small>}
                </li>
              );
            })}
          </ol>
          {!PHASES.some((item) => item.phase === phase) && (
            <p className="job-state-copy">
              현재 단계: <code>{phase}</code>
            </p>
          )}

          <div className="progress-track" aria-hidden="true">
            <span style={{ width: `${progress}%` }} />
          </div>
          <div className="progress-percent">
            {total === 0 ? "준비 중…" : `${progress}%`}
          </div>
          <p className="progress-detail">
            {progressUnit === "bytes"
              ? `${(processed / 1024 ** 2).toFixed(1)} / ${(total / 1024 ** 2).toFixed(1)}MB 전송`
              : `${processed.toLocaleString()} / ${total.toLocaleString()} 처리`}{" "}
            ·{" "}
            <span className={failed > 0 ? "failed-count" : undefined}>
              실패 {failed.toLocaleString()}
            </span>{" "}
            · 경과 {formatDuration(elapsedSeconds)} ·{" "}
            {etaSeconds === null
              ? "남은 시간 계산 중"
              : `남은 시간 약 ${formatDuration(etaSeconds)}`}
          </p>
          <p className="safe-leave-copy">
            이 창을 닫아도 처리는 계속됩니다. 목록 화면에서 진행률을 다시 볼
            수 있습니다.
          </p>
          {pageError && (
            <p className="job-state-copy text-danger">{pageError}</p>
          )}
          {state === "queued" && <p className="job-state-copy">대기 중</p>}
          {state === "failed" && (
            <p className="job-state-copy text-danger">
              현재 단계에서 처리가 중단됐습니다.
            </p>
          )}
        </section>
      )}

      {screen === "complete" && (
        <section className="issue-report">
          <header>
            <h1>업로드 완료</h1>
            <p>
              {(completionStats?.images ?? 0).toLocaleString()}장 /{" "}
              {(completionStats?.annotations ?? 0).toLocaleString()} 어노테이션
              / 클래스 {(completionStats?.classes ?? 0).toLocaleString()}
            </p>
          </header>
          {classConflictCount > 0 && (
            <p
              className="job-state-copy"
              style={{ color: "var(--warn)", textAlign: "left" }}
            >
              ▲ 클래스 이름 충돌 {classConflictCount.toLocaleString()}건 —
              어느 이름이 맞는지 확인이 필요합니다.
            </p>
          )}
          <div className="issue-groups">
            {ISSUE_ORDER.map((kind) => {
              const items = issueGroups.get(kind) ?? [];
              const open = expandedIssue === kind;
              return (
                <section key={kind} className="issue-group">
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() =>
                      setExpandedIssue((current) =>
                        current === kind ? null : kind,
                      )
                    }
                  >
                    <span>{open ? "▾" : "▸"}</span>
                    <span>
                      <strong>{ISSUE_LABEL[kind]}</strong>
                      <small
                        style={{
                          display: "block",
                          color: "var(--muted)",
                          fontSize: "11px",
                        }}
                      >
                        {ISSUE_HELP[kind]}
                      </small>
                    </span>
                    <span
                      className={
                        items.length === 0 || kind === "ignored_file"
                          ? "issue-count-zero"
                          : kind === "rejected_file"
                            ? "issue-count-danger"
                            : "issue-count-warn"
                      }
                    >
                      {items.length.toLocaleString()}
                    </span>
                    <code>{kind}</code>
                  </button>
                  {open && items.length > 0 && (
                    <VirtualIssueList items={items} />
                  )}
                  {open && items.length === 0 && (
                    <p className="issue-empty">해당 이슈가 없습니다.</p>
                  )}
                </section>
              );
            })}
          </div>
          <footer>
            <a className="button" href={appHref("/")}>
              목록으로
            </a>
            <a
              className="button button-primary"
              href={appHref(
                `/datasets/${activeDatasetId ?? selectedDatasetId}/viewer`,
              )}
            >
              뷰어에서 검수
            </a>
          </footer>
        </section>
      )}
    </main>
  );
}
