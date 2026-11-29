"""Upload progress and import-issue query endpoints."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_session
from app.models import ImportIssue, UploadJob


router = APIRouter(tags=["jobs"])
Session = Annotated[AsyncSession, Depends(get_session)]


class JobResponse(BaseModel):
    job_id: int
    state: Literal["queued", "running", "done", "failed"]
    total: int
    processed: int
    failed: int
    phase: str


class IssueResponse(BaseModel):
    kind: Literal[
        "image_without_label",
        "label_without_image",
        "broken_label",
        "rejected_file",
        "duplicate_skipped",
        "ignored_file",
        "class_conflict",
    ]
    path: str
    detail: str


class IssuePage(BaseModel):
    items: list[IssueResponse]
    total: int


@router.get("/api/jobs/{job_id}", response_model=JobResponse)
async def get_job(job_id: int, session: Session) -> JobResponse:
    job = await session.get(UploadJob, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="작업을 찾을 수 없습니다.")
    return JobResponse(
        job_id=job.id,
        state=job.state,
        total=job.total,
        processed=job.processed,
        failed=job.failed,
        phase=job.phase,
    )


@router.get(
    "/api/datasets/{dataset_id}/issues",
    response_model=IssuePage,
)
async def get_issues(
    dataset_id: int,
    session: Session,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=1000)] = 100,
) -> IssuePage:
    predicate = UploadJob.dataset_id == dataset_id
    total = await session.scalar(
        select(func.count(ImportIssue.id))
        .join(UploadJob, UploadJob.id == ImportIssue.job_id)
        .where(predicate)
    )
    rows = (
        await session.scalars(
            select(ImportIssue)
            .join(UploadJob, UploadJob.id == ImportIssue.job_id)
            .where(predicate)
            .order_by(ImportIssue.id)
            .offset(offset)
            .limit(limit)
        )
    ).all()
    return IssuePage(
        items=[
            IssueResponse(
                kind=row.kind,
                path=row.path,
                detail=row.detail,
            )
            for row in rows
        ],
        total=total or 0,
    )
