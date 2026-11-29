import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type WheelEvent,
} from "react";

import {
  apiGet,
  apiPut,
  appHref,
  exportDownloadUrl,
  getJob,
  imageResourceUrl,
  startDatasetExport,
  type Box,
  type ClassRow,
  type DatasetDetail,
  type ImageRow,
  type Job,
  type PageResponse,
} from "../api/client";
import {
  type AnnotationSaveState,
  useAnnotationEdit,
} from "../hooks/useAnnotationEdit";
import BboxCanvas from "../components/BboxCanvas";
import SplitPicker from "../components/SplitPicker";
import ThumbStrip from "../components/ThumbStrip";

interface ViewerProps {
  datasetId: number;
}

interface AnnotationResponse {
  image_id: number;
  width: number;
  height: number;
  boxes: Box[];
}

interface SaveResponse {
  image_id: number;
  boxes: Box[];
  is_modified: boolean;
}

interface ViewerExportState {
  job: Job | null;
  message: string | null;
  status: "idle" | "starting" | "running" | "failed" | "downloaded";
}

const IDLE_EXPORT: ViewerExportState = {
  job: null,
  message: null,
  status: "idle",
};

function exportLabel(state: ViewerExportState): string {
  if (state.status === "starting") {
    return "내보내기 준비 중…";
  }
  if (state.status === "failed") {
    return "내보내기 재시도";
  }
  if (state.status === "downloaded") {
    return "다운로드됨";
  }
  if (state.status === "running") {
    if (!state.job || state.job.total === 0) {
      return "내보내는 중…";
    }
    return `내보내기 ${Math.round(
      (state.job.processed / state.job.total) * 100,
    )}%`;
  }
  return "내보내기";
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

function saveLabel(
  state: AnnotationSaveState,
  savedAt: Date | null,
  now: number,
): string {
  if (state === "saving") {
    return "◐ 저장 중…";
  }
  if (state === "error") {
    return "▲ 저장 실패 — 재시도";
  }
  if (state === "saved" && savedAt) {
    if (now - savedAt.getTime() < 60_000) {
      return "● 자동저장됨 · 방금";
    }
    return `● 자동저장됨 · ${savedAt.toLocaleTimeString("ko-KR", {
      hour: "2-digit",
      minute: "2-digit",
    })}`;
  }
  return "● 자동저장됨";
}

export default function Viewer({ datasetId }: ViewerProps) {
  const activeImageIdRef = useRef<number | null>(null);
  const requestedRangesRef = useRef(new Set<string>());
  const rangeGenerationRef = useRef(0);
  const navigationRequestRef = useRef(0);
  const wheelDeltaRef = useRef(0);
  const exportRunRef = useRef(0);
  const [dataset, setDataset] = useState<DatasetDetail | null>(null);
  const [classes, setClasses] = useState<ClassRow[]>([]);
  const [items, setItems] = useState<Map<number, ImageRow>>(new Map());
  const [total, setTotal] = useState(0);
  const [split, setSplit] = useState<string | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [loadedImageId, setLoadedImageId] = useState<number | null>(null);
  const [jumpValue, setJumpValue] = useState("1");
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [now, setNow] = useState(Date.now());
  const [exportState, setExportState] =
    useState<ViewerExportState>(IDLE_EXPORT);

  const saveAnnotations = useCallback(async (next: Box[]) => {
    const imageId = activeImageIdRef.current;
    if (imageId === null) {
      return;
    }
    const payload = {
      boxes: next.map(({ class_id, cx, cy, w, h }) => ({
        class_id,
        cx,
        cy,
        w,
        h,
      })),
    };
    const response = await apiPut<SaveResponse>(
      `/api/images/${imageId}/annotations`,
      payload,
    );
    if (response.is_modified) {
      setItems((previous) => {
        const updated = new Map(previous);
        for (const [index, item] of updated) {
          if (item.id === imageId && !item.is_modified) {
            updated.set(index, { ...item, is_modified: true });
            break;
          }
        }
        return updated;
      });
    }
  }, []);

  const annotation = useAnnotationEdit([], saveAnnotations);

  useEffect(() => {
    let canceled = false;
    setError(null);
    setDataset(null);
    setClasses([]);
    setItems(new Map());
    setTotal(0);
    setSplit(null);
    setCurrentIndex(0);
    setLoadedImageId(null);
    exportRunRef.current += 1;
    setExportState(IDLE_EXPORT);
    activeImageIdRef.current = null;
    navigationRequestRef.current += 1;
    rangeGenerationRef.current += 1;
    requestedRangesRef.current.clear();
    annotation.reset([]);

    void Promise.all([
      apiGet<DatasetDetail>(`/api/datasets/${datasetId}`),
      apiGet<{ classes: ClassRow[] }>(
        `/api/datasets/${datasetId}/classes`,
      ),
    ])
      .then(([detail, classResponse]) => {
        if (canceled) {
          return;
        }
        setDataset(detail);
        setClasses(classResponse.classes);
        setTotal(detail.image_count);
      })
      .catch((reason: unknown) => {
        if (!canceled) {
          setError(
            reason instanceof Error
              ? reason.message
              : "데이터셋을 불러오지 못했습니다.",
          );
        }
      });

    return () => {
      canceled = true;
    };
  }, [annotation.reset, datasetId]);

  const requestRange = useCallback(
    (from: number, to: number) => {
      if (to <= from) {
        return;
      }
      const key = `${split ?? "all"}:${from}:${to}`;
      if (requestedRangesRef.current.has(key)) {
        return;
      }
      requestedRangesRef.current.add(key);
      const generation = rangeGenerationRef.current;
      const splitQuery =
        split === null ? "" : `&split=${encodeURIComponent(split)}`;

      void apiGet<PageResponse<ImageRow>>(
        `/api/datasets/${datasetId}/images?offset=${from}&limit=${to - from}${splitQuery}`,
      )
        .then((response) => {
          if (generation !== rangeGenerationRef.current) {
            return;
          }
          setTotal(response.total);
          setItems((previous) => {
            const next = new Map(previous);
            response.items.forEach((item, offset) => {
              next.set(from + offset, item);
            });
            return next;
          });
        })
        .catch((reason: unknown) => {
          if (generation !== rangeGenerationRef.current) {
            return;
          }
          requestedRangesRef.current.delete(key);
          setError(
            reason instanceof Error
              ? reason.message
              : "이미지 목록을 불러오지 못했습니다.",
          );
        });
    },
    [datasetId, split],
  );

  const currentImage = items.get(currentIndex);

  useEffect(() => {
    if (!dataset || total === 0) {
      return;
    }
    requestRange(
      Math.max(0, currentIndex - 20),
      Math.min(total, currentIndex + 21),
    );
  }, [currentIndex, dataset, requestRange, total]);

  useEffect(() => {
    if (!currentImage) {
      return;
    }
    let canceled = false;
    setLoadedImageId(null);
    void apiGet<AnnotationResponse>(
      `/api/images/${currentImage.id}/annotations`,
    )
      .then((response) => {
        if (canceled) {
          return;
        }
        activeImageIdRef.current = currentImage.id;
        annotation.reset(response.boxes);
        setLoadedImageId(currentImage.id);
      })
      .catch((reason: unknown) => {
        if (!canceled) {
          setError(
            reason instanceof Error
              ? reason.message
              : "어노테이션을 불러오지 못했습니다.",
          );
        }
      });
    return () => {
      canceled = true;
    };
  }, [annotation.reset, currentImage]);

  useEffect(() => {
    if (!currentImage) {
      return;
    }
    for (const index of [currentIndex - 1, currentIndex + 1]) {
      const adjacent = items.get(index);
      if (adjacent) {
        const image = new Image();
        image.src = imageResourceUrl(adjacent.id);
      }
    }
  }, [currentImage, currentIndex, items]);

  useEffect(() => {
    if (annotation.saveState === "saved") {
      setSavedAt(new Date());
    }
  }, [annotation.saveState]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(
    () => () => {
      exportRunRef.current += 1;
    },
    [],
  );

  const navigate = useCallback(
    async (nextIndex: number) => {
      if (total === 0) {
        return;
      }
      const clamped = Math.max(0, Math.min(nextIndex, total - 1));
      if (clamped === currentIndex) {
        return;
      }
      const request = navigationRequestRef.current + 1;
      navigationRequestRef.current = request;
      if (!(await annotation.flush())) {
        return;
      }
      if (request !== navigationRequestRef.current) {
        return;
      }
      annotation.reset([]);
      activeImageIdRef.current = null;
      setLoadedImageId(null);
      setCurrentIndex(clamped);
      setJumpValue(String(clamped + 1));
    },
    [annotation.flush, annotation.reset, currentIndex, total],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) {
        return;
      }
      if (event.key === "ArrowLeft") {
        void navigate(currentIndex - 1);
      } else if (event.key === "ArrowRight") {
        void navigate(currentIndex + 1);
      } else if (event.key === "Home") {
        void navigate(0);
      } else if (event.key === "End") {
        void navigate(total - 1);
      } else {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [currentIndex, navigate, total]);

  const onWheel = (event: WheelEvent<HTMLElement>) => {
    if (event.ctrlKey || isTypingTarget(event.target)) {
      return;
    }
    wheelDeltaRef.current += event.deltaY;
    if (Math.abs(wheelDeltaRef.current) < 40) {
      return;
    }
    event.preventDefault();
    void navigate(currentIndex + (wheelDeltaRef.current > 0 ? 1 : -1));
    wheelDeltaRef.current = 0;
  };

  const onJump = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = Number(jumpValue);
    if (!Number.isFinite(parsed)) {
      setJumpValue(String(currentIndex + 1));
      return;
    }
    void navigate(Math.round(parsed) - 1);
  };

  const onSplitChange = async (nextSplit: string | null) => {
    if (!dataset || nextSplit === split) {
      return;
    }
    const request = navigationRequestRef.current + 1;
    navigationRequestRef.current = request;
    if (!(await annotation.flush())) {
      return;
    }
    if (request !== navigationRequestRef.current) {
      return;
    }
    annotation.reset([]);
    activeImageIdRef.current = null;
    rangeGenerationRef.current += 1;
    requestedRangesRef.current.clear();
    setItems(new Map());
    setSplit(nextSplit);
    setCurrentIndex(0);
    setJumpValue("1");
    setLoadedImageId(null);
    const selected = dataset.splits.find(
      (entry) => entry.split === nextSplit,
    );
    setTotal(selected?.image_count ?? dataset.image_count);
  };

  const startExport = async () => {
    if (
      exportState.status === "starting" ||
      exportState.status === "running" ||
      exportState.status === "downloaded"
    ) {
      return;
    }
    const run = exportRunRef.current + 1;
    exportRunRef.current = run;
    setExportState({
      job: null,
      message: null,
      status: "starting",
    });

    if (!(await annotation.flush())) {
      if (run === exportRunRef.current) {
        setExportState({
          job: null,
          message: "어노테이션 저장 후 다시 시도해 주세요.",
          status: "failed",
        });
      }
      return;
    }

    try {
      const started = await startDatasetExport(datasetId);
      while (run === exportRunRef.current) {
        const job = await getJob(started.job_id);
        if (run !== exportRunRef.current) {
          return;
        }
        if (job.state === "failed") {
          setExportState({
            job,
            message: "내보내기 작업이 실패했습니다.",
            status: "failed",
          });
          return;
        }
        if (job.state === "done") {
          setExportState({
            job,
            message: null,
            status: "downloaded",
          });
          const anchor = document.createElement("a");
          anchor.href = exportDownloadUrl(job.job_id);
          anchor.download = "";
          document.body.append(anchor);
          anchor.click();
          anchor.remove();
          await new Promise((resolve) => window.setTimeout(resolve, 3_000));
          if (run === exportRunRef.current) {
            setExportState(IDLE_EXPORT);
          }
          return;
        }
        setExportState({
          job,
          message: null,
          status: "running",
        });
        await new Promise((resolve) => window.setTimeout(resolve, 1_000));
      }
    } catch (reason: unknown) {
      if (run === exportRunRef.current) {
        setExportState({
          job: null,
          message:
            reason instanceof Error
              ? reason.message
              : "내보내기를 시작하지 못했습니다.",
          status: "failed",
        });
      }
    }
  };

  if (error && !dataset) {
    return (
      <main className="viewer-error">
        <a href={appHref("/")}>← 목록</a>
        <h1>데이터셋을 열 수 없습니다</h1>
        <p>{error}</p>
      </main>
    );
  }

  return (
    <main className="viewer-shell" onWheel={onWheel}>
      <header className="viewer-header">
        <a className="viewer-back" href={appHref("/")} aria-label="목록으로">
          ← 목록
        </a>
        <strong title={dataset?.name}>
          {dataset?.name ?? `데이터셋 ${datasetId}`}
        </strong>
        {dataset ? (
          <SplitPicker
            splits={dataset.splits}
            value={split}
            onChange={(nextSplit) => void onSplitChange(nextSplit)}
          />
        ) : null}
        <form className="index-jump" onSubmit={onJump}>
          <input
            type="text"
            inputMode="numeric"
            aria-label="이미지 번호"
            value={jumpValue}
            onChange={(event) => setJumpValue(event.target.value)}
            onBlur={() => setJumpValue(String(currentIndex + 1))}
          />
          <span>/ {total.toLocaleString()}</span>
        </form>
        <div className="save-cluster">
          <button
            className={annotation.saveState === "error" ? "save-error" : ""}
            type="button"
            disabled={annotation.saveState !== "error"}
            onClick={annotation.retry}
          >
            {saveLabel(annotation.saveState, savedAt, now)}
          </button>
          {annotation.undoDepth > 0 ? (
            <button
              type="button"
              aria-label={`${annotation.undoDepth}단계 실행취소`}
              title="실행취소 (Ctrl+Z)"
              onClick={annotation.undo}
            >
              ↶ {annotation.undoDepth}
            </button>
          ) : null}
        </div>
      </header>

      <section className="viewer-main" aria-live="polite">
        {currentImage && loadedImageId === currentImage.id ? (
          <BboxCanvas
            datasetId={datasetId}
            imageUrl={imageResourceUrl(currentImage.id)}
            imageWidth={currentImage.width}
            imageHeight={currentImage.height}
            boxes={annotation.boxes}
            classes={classes}
            exportDisabled={
              exportState.status === "starting" ||
              exportState.status === "running" ||
              exportState.status === "downloaded"
            }
            exportError={exportState.message}
            exportLabel={exportLabel(exportState)}
            onChange={annotation.applyChange}
            onExport={() => void startExport()}
          />
        ) : (
          <div className="viewer-loading">
            {total === 0 && dataset
              ? "이미지가 없습니다."
              : "이미지를 불러오는 중…"}
          </div>
        )}
        {error && dataset ? (
          <div className="viewer-inline-error" role="alert">
            {error}
          </div>
        ) : null}
      </section>

      <ThumbStrip
        total={total}
        items={items}
        currentIndex={currentIndex}
        onSelect={(index) => void navigate(index)}
        onRangeRequest={requestRange}
      />
    </main>
  );
}
