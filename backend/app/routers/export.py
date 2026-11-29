"""Dataset YOLO export job and archive download endpoints."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_session
from app.models import Dataset, UploadJob
from app.services.export import enqueue_export_job, export_archive_path
from app.services.storage import StorageBoundaryError


router = APIRouter(tags=["export"])
Session = Annotated[AsyncSession, Depends(get_session)]


class ExportStarted(BaseModel):
    job_id: int


@router.post(
    "/api/datasets/{dataset_id}/export",
    status_code=202,
    response_model=ExportStarted,
)
async def start_export(
    dataset_id: int,
    request: Request,
    session: Session,
) -> ExportStarted:
    dataset = await session.get(Dataset, dataset_id)
    if dataset is None:
        raise HTTPException(status_code=404, detail="데이터셋을 찾을 수 없습니다.")
    if dataset.status != "ready":
        raise HTTPException(
            status_code=409,
            detail="사용 가능한 데이터셋만 내보낼 수 있습니다.",
        )
    job = UploadJob(
        dataset_id=dataset.id,
        kind="export",
        state="queued",
        phase="storing",
        total=dataset.image_count,
        processed=0,
        failed=0,
    )
    session.add(job)
    await session.commit()
    await session.refresh(job)

    if request.app.state.auto_start_jobs:
        enqueue_export_job(request.app, job.id)
    return ExportStarted(job_id=job.id)


@router.get("/api/exports/{job_id}/download")
async def download_export(
    job_id: int,
    request: Request,
    session: Session,
) -> FileResponse:
    job = await session.get(UploadJob, job_id)
    if job is None or job.kind != "export":
        raise HTTPException(
            status_code=404,
            detail="내보내기 작업을 찾을 수 없습니다.",
        )
    if job.state != "done":
        raise HTTPException(
            status_code=409,
            detail="내보내기가 아직 완료되지 않았습니다.",
        )
    dataset = await session.get(Dataset, job.dataset_id)
    if dataset is None:
        raise HTTPException(status_code=404, detail="데이터셋을 찾을 수 없습니다.")
    try:
        archive_path = export_archive_path(
            request.app.state.settings,
            dataset.storage_path,
            job.id,
        )
    except StorageBoundaryError as error:
        raise HTTPException(
            status_code=404,
            detail="내보내기 파일을 찾을 수 없습니다.",
        ) from error
    if not archive_path.is_file():
        raise HTTPException(
            status_code=404,
            detail="내보내기 파일을 찾을 수 없습니다.",
        )
    return FileResponse(
        archive_path,
        media_type="application/zip",
        filename=f"dataset-{dataset.id}.zip",
    )
