import { useEffect, useRef, useState } from "react";

import {
  ApiError,
  appHref,
  deleteDataset,
  getDatasets,
  renameDataset,
  type DatasetListItem,
  type DatasetStatus,
} from "../api/client";

const STATUS_LABEL: Record<DatasetStatus, string> = {
  pending: "대기",
  processing: "처리 중",
  ready: "사용 가능",
  failed: "실패",
};

const DISABLED_REASON: Record<Exclude<DatasetStatus, "ready">, string> = {
  pending: "아직 업로드된 이미지가 없습니다.",
  processing: "첫 업로드를 처리하고 있습니다.",
  failed: "첫 업로드가 실패했습니다.",
};

function formatDate(value: string): string {
  return new Intl.DateTimeFormat("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function progressLabel(row: DatasetListItem): string | null {
  const job = row.active_job;
  if (!job || (job.state !== "queued" && job.state !== "running")) {
    return null;
  }
  if (job.total === 0) {
    return "● 처리중";
  }
  return `● 처리중 ${Math.round((job.processed / job.total) * 100)}%`;
}

interface RenameDialogProps {
  dataset: DatasetListItem;
  onCancel: () => void;
  onSave: (name: string) => Promise<void>;
}

function RenameDialog({ dataset, onCancel, onSave }: RenameDialogProps) {
  const [name, setName] = useState(dataset.name);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => cancelRef.current?.focus(), []);

  return (
    <div className="dialog-backdrop" role="presentation">
      <section
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rename-title"
      >
        <h2 id="rename-title">데이터셋 이름 변경</h2>
        <label>
          이름
          <input
            value={name}
            aria-describedby={error ? "rename-error" : undefined}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
          />
        </label>
        {error ? (
          <p id="rename-error" className="dialog-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <button
            ref={cancelRef}
            type="button"
            disabled={saving}
            onClick={onCancel}
          >
            취소
          </button>
          <button
            className="button-primary"
            type="button"
            disabled={!name.trim() || saving}
            onClick={() => {
              setSaving(true);
              setError(null);
              void onSave(name.trim())
                .catch((reason: unknown) => {
                  setError(
                    reason instanceof ApiError && reason.status === 409
                      ? "이미 있는 이름입니다."
                      : reason instanceof Error
                        ? reason.message
                        : "이름을 변경하지 못했습니다.",
                  );
                })
                .finally(() => setSaving(false));
            }}
          >
            {saving ? "저장 중…" : "저장"}
          </button>
        </div>
      </section>
    </div>
  );
}

interface DeleteDialogProps {
  dataset: DatasetListItem;
  onCancel: () => void;
  onDelete: () => Promise<void>;
}

function DeleteDialog({
  dataset,
  onCancel,
  onDelete,
}: DeleteDialogProps) {
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => cancelRef.current?.focus(), []);

  return (
    <div className="dialog-backdrop" role="presentation">
      <section
        className="dialog dialog-danger"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-title"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !deleting) {
            onCancel();
          }
        }}
      >
        <h2 id="delete-title">데이터셋 삭제</h2>
        <p>
          <strong>{dataset.name}</strong>을 삭제하면 이미지{" "}
          {dataset.image_count.toLocaleString()}장과 어노테이션{" "}
          {dataset.annotation_count.toLocaleString()}행, 디스크의 원본·파생본·
          썸네일이 즉시 완전 삭제됩니다. 되돌릴 수 없습니다.
        </p>
        <label>
          확인을 위해 데이터셋 이름을 입력하세요
          <input
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            autoComplete="off"
          />
        </label>
        {error ? (
          <p className="dialog-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <button
            ref={cancelRef}
            type="button"
            disabled={deleting}
            onClick={onCancel}
          >
            취소
          </button>
          <button
            className="button-danger"
            type="button"
            disabled={confirmation !== dataset.name || deleting}
            onClick={() => {
              setDeleting(true);
              setError(null);
              void onDelete()
                .catch((reason: unknown) => {
                  setError(
                    reason instanceof Error
                      ? reason.message
                      : "데이터셋을 삭제하지 못했습니다.",
                  );
                })
                .finally(() => setDeleting(false));
            }}
          >
            {deleting ? "삭제 중…" : "삭제"}
          </button>
        </div>
      </section>
    </div>
  );
}

export default function DatasetList() {
  const [rows, setRows] = useState<DatasetListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<DatasetListItem | null>(
    null,
  );
  const [deleteTarget, setDeleteTarget] = useState<DatasetListItem | null>(
    null,
  );

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const refresh = async () => {
      try {
        const response = await getDatasets();
        if (!active) {
          return;
        }
        setRows(response.items);
        setError(null);
        if (response.items.some((row) => row.active_job !== null)) {
          timer = setTimeout(() => {
            void refresh();
          }, 2_000);
        }
      } catch (reason: unknown) {
        if (active) {
          setError(
            reason instanceof Error ? reason.message : "목록 요청 실패",
          );
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };

    void refresh();
    return () => {
      active = false;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    };
  }, []);

  const openViewer = (row: DatasetListItem) => {
    if (row.status !== "ready") {
      return;
    }
    window.location.assign(appHref(`/datasets/${row.id}/viewer`));
  };

  return (
    <main className="page-shell dataset-page">
      <header className="page-header">
        <div>
          <h1>dataset-viewer</h1>
          <p>YOLO 데이터셋 검수 목록</p>
        </div>
        {!loading && !error && rows.length > 0 ? (
          <nav aria-label="데이터셋 작업">
            <a className="button button-primary" href={appHref("/upload")}>
              업로드
            </a>
          </nav>
        ) : null}
      </header>

      {loading && <p className="empty-state">목록을 불러오는 중입니다.</p>}
      {error && <p className="error-banner">{error}</p>}

      {!loading && !error && rows.length === 0 && (
        <section className="empty-state">
          <p>데이터셋이 없습니다</p>
          <a className="button button-primary" href={appHref("/upload")}>
            업로드
          </a>
        </section>
      )}

      {!loading && !error && rows.length > 0 && (
        <div className="table-wrap">
          <table className="dataset-table">
            <thead>
              <tr>
                <th>이름</th>
                <th className="number-cell">이미지</th>
                <th className="number-cell">어노테이션</th>
                <th className="number-cell">클래스</th>
                <th>업로드일시</th>
                <th>상태</th>
                <th>작업</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const disabled = row.status !== "ready";
                const jobLabel = progressLabel(row);
                return (
                  <tr
                    key={row.id}
                    className={disabled ? "dataset-row-disabled" : undefined}
                    tabIndex={disabled ? -1 : 0}
                    title={
                      disabled
                        ? DISABLED_REASON[
                            row.status as Exclude<DatasetStatus, "ready">
                          ]
                        : `데이터셋 ${row.name} 열기`
                    }
                    onClick={() => openViewer(row)}
                    onKeyDown={(event) => {
                      if (
                        (event.target as HTMLElement).closest(
                          "button, a, input, select, textarea",
                        )
                      ) {
                        return;
                      }
                      if (
                        !disabled &&
                        (event.key === "Enter" || event.key === " ")
                      ) {
                        event.preventDefault();
                        openViewer(row);
                      }
                    }}
                  >
                    <td>
                      <div className="dataset-name-cell">
                        <span className="dataset-name">{row.name}</span>
                        {jobLabel && (
                          <span className="job-badge">{jobLabel}</span>
                        )}
                      </div>
                    </td>
                    <td className="number-cell">
                      {row.image_count.toLocaleString()}
                    </td>
                    <td className="number-cell">
                      {row.annotation_count.toLocaleString()}
                    </td>
                    <td className="number-cell">
                      {row.class_count.toLocaleString()}
                    </td>
                    <td>{formatDate(row.created_at)}</td>
                    <td>
                      <span className={`status status-${row.status}`}>
                        {STATUS_LABEL[row.status]}
                      </span>
                    </td>
                    <td>
                      <div className="dataset-actions">
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            setRenameTarget(row);
                          }}
                        >
                          이름 변경
                        </button>
                        <button
                          className="text-danger"
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            setDeleteTarget(row);
                          }}
                        >
                          삭제
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {renameTarget && (
        <RenameDialog
          dataset={renameTarget}
          onCancel={() => setRenameTarget(null)}
          onSave={async (name) => {
            await renameDataset(renameTarget.id, name);
            setRows((current) =>
              current.map((row) =>
                row.id === renameTarget.id ? { ...row, name } : row,
              ),
            );
            setRenameTarget(null);
          }}
        />
      )}

      {deleteTarget && (
        <DeleteDialog
          dataset={deleteTarget}
          onCancel={() => setDeleteTarget(null)}
          onDelete={async () => {
            await deleteDataset(deleteTarget.id);
            setRows((current) =>
              current.filter((row) => row.id !== deleteTarget.id),
            );
            setDeleteTarget(null);
          }}
        />
      )}
    </main>
  );
}
