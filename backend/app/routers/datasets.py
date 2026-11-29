"""Dataset CRUD endpoints backed by precomputed aggregate columns."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import case, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_session
from app.models import Dataset, DatasetClass, Image, UploadJob
from app.services.storage import (
    create_dataset_storage,
    finalize_staged_deletion,
    restore_staged_deletion,
    stage_dataset_deletion,
)


router = APIRouter(prefix="/api/datasets", tags=["datasets"])
Session = Annotated[AsyncSession, Depends(get_session)]
DatasetStatus = Literal["pending", "processing", "ready", "failed"]


class DatasetName(BaseModel):
    name: str = Field(min_length=1, max_length=255)

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("name must not be blank")
        if "\x00" in normalized:
            raise ValueError("name must not contain null bytes")
        return normalized


class DatasetRow(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    image_count: int
    annotation_count: int
    class_count: int
    created_at: datetime
    status: DatasetStatus


class SplitRow(BaseModel):
    split: str
    image_count: int


class DatasetDetail(DatasetRow):
    splits: list[SplitRow]


class ActiveJob(BaseModel):
    job_id: int
    state: Literal["queued", "running"]
    phase: str
    total: int
    processed: int
    failed: int


class DatasetListRow(DatasetRow):
    active_job: ActiveJob | None


class DatasetPage(BaseModel):
    items: list[DatasetListRow]
    total: int


class ClassRow(BaseModel):
    class_id: int
    name: str


class ClassList(BaseModel):
    classes: list[ClassRow]


class DatasetRenamed(BaseModel):
    id: int
    name: str


async def _dataset_or_404(session: AsyncSession, dataset_id: int) -> Dataset:
    dataset = await session.get(Dataset, dataset_id)
    if dataset is None:
        raise HTTPException(status_code=404, detail="데이터셋을 찾을 수 없습니다.")
    return dataset


def _duplicate_name() -> HTTPException:
    return HTTPException(status_code=409, detail="이미 있는 이름입니다.")


@router.post("", status_code=201, response_model=DatasetRow)
async def create_dataset(
    body: DatasetName,
    request: Request,
    session: Session,
) -> Dataset:
    dataset = Dataset(name=body.name, status="pending", storage_path="")
    session.add(dataset)
    try:
        await session.flush()
        path = create_dataset_storage(
            request.app.state.settings.storage_dir,
            dataset.id,
        )
        dataset.storage_path = str(path)
        await session.commit()
    except IntegrityError as error:
        await session.rollback()
        raise _duplicate_name() from error
    except Exception:
        await session.rollback()
        raise
    await session.refresh(dataset)
    return dataset


@router.get("", response_model=DatasetPage)
async def list_datasets(
    session: Session,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> DatasetPage:
    latest_active_job_id = (
        select(func.max(UploadJob.id))
        .where(
            UploadJob.dataset_id == Dataset.id,
            UploadJob.state.in_(("queued", "running")),
        )
        .correlate(Dataset)
        .scalar_subquery()
    )
    rows = (
        await session.execute(
            select(Dataset, UploadJob)
            .outerjoin(UploadJob, UploadJob.id == latest_active_job_id)
            .order_by(Dataset.created_at.desc(), Dataset.id.desc())
            .offset(offset)
            .limit(limit)
        )
    ).all()
    total = await session.scalar(select(func.count()).select_from(Dataset))
    return DatasetPage(
        items=[
            DatasetListRow(
                **DatasetRow.model_validate(dataset).model_dump(),
                active_job=(
                    ActiveJob(
                        job_id=job.id,
                        state=job.state,
                        phase=job.phase,
                        total=job.total,
                        processed=job.processed,
                        failed=job.failed,
                    )
                    if job is not None
                    else None
                ),
            )
            for dataset, job in rows
        ],
        total=total or 0,
    )


@router.get("/{dataset_id}", response_model=DatasetDetail)
async def get_dataset(dataset_id: int, session: Session) -> DatasetDetail:
    dataset = await _dataset_or_404(session, dataset_id)
    priority = case(
        (Image.split == "train", 0),
        (Image.split == "val", 1),
        (Image.split == "test", 2),
        else_=3,
    )
    split_rows = (
        await session.execute(
            select(Image.split, func.count(Image.id))
            .where(Image.dataset_id == dataset_id, Image.split.is_not(None))
            .group_by(Image.split)
            .order_by(priority, Image.split)
        )
    ).all()
    return DatasetDetail(
        **DatasetRow.model_validate(dataset).model_dump(),
        splits=[
            SplitRow(split=split_name, image_count=count)
            for split_name, count in split_rows
            if split_name is not None
        ],
    )


@router.get("/{dataset_id}/classes", response_model=ClassList)
async def get_dataset_classes(
    dataset_id: int,
    session: Session,
) -> ClassList:
    await _dataset_or_404(session, dataset_id)
    rows = (
        await session.scalars(
            select(DatasetClass)
            .where(DatasetClass.dataset_id == dataset_id)
            .order_by(DatasetClass.class_id)
        )
    ).all()
    return ClassList(
        classes=[
            ClassRow(class_id=row.class_id, name=row.name) for row in rows
        ]
    )


@router.patch("/{dataset_id}", response_model=DatasetRenamed)
async def rename_dataset(
    dataset_id: int,
    body: DatasetName,
    session: Session,
) -> DatasetRenamed:
    dataset = await _dataset_or_404(session, dataset_id)
    dataset.name = body.name
    try:
        await session.commit()
    except IntegrityError as error:
        await session.rollback()
        raise _duplicate_name() from error
    return DatasetRenamed(id=dataset.id, name=dataset.name)


@router.delete("/{dataset_id}", status_code=204)
async def delete_dataset(
    dataset_id: int,
    request: Request,
    session: Session,
) -> Response:
    dataset = await _dataset_or_404(session, dataset_id)
    staged = stage_dataset_deletion(
        request.app.state.settings.storage_dir,
        dataset.storage_path,
    )
    try:
        await session.delete(dataset)
        await session.commit()
    except Exception:
        await session.rollback()
        restore_staged_deletion(staged)
        raise
    finalize_staged_deletion(staged)
    return Response(status_code=204)
