"""YOLO export archive generation from the persisted dataset state."""

from __future__ import annotations

import asyncio
import os
import tempfile
import zipfile
from collections import defaultdict
from pathlib import Path, PurePosixPath

import yaml
from fastapi import FastAPI
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import Settings
from app.models import Annotation, Dataset, DatasetClass, Image, UploadJob
from app.services.jobs import transition_job
from app.services.storage import contained_storage_path


EXPORT_BATCH_SIZE = 200


def export_archive_path(
    settings: Settings,
    dataset_storage: str | Path,
    job_id: int,
) -> Path:
    dataset_path = contained_storage_path(
        settings.storage_dir,
        dataset_storage,
    )
    return dataset_path / "exports" / f"{job_id}.zip"


def _safe_segment(value: str, *, field: str) -> str:
    if (
        not value
        or value in {".", ".."}
        or "/" in value
        or "\\" in value
        or Path(value).name != value
    ):
        raise ValueError(f"unsafe {field}: {value!r}")
    return value


def _image_member(image: Image) -> str:
    filename = _safe_segment(image.filename, field="image filename")
    base = PurePosixPath("images")
    if image.split is not None:
        base /= _safe_segment(image.split, field="image split")
    return str(base / filename)


def _label_member(image: Image) -> str:
    stem = _safe_segment(image.stem, field="image stem")
    base = PurePosixPath("labels")
    if image.split is not None:
        base /= _safe_segment(image.split, field="image split")
    return str(base / f"{stem}.txt")


def _class_metadata(classes: dict[int, str]) -> tuple[str, bytes]:
    class_ids = sorted(classes)
    if (
        class_ids == list(range(len(class_ids)))
        and all("\n" not in name and "\r" not in name for name in classes.values())
    ):
        content = "".join(f"{classes[class_id]}\n" for class_id in class_ids)
        return "classes.txt", content.encode("utf-8")
    content = yaml.safe_dump(
        {"names": dict(sorted(classes.items()))},
        allow_unicode=True,
        sort_keys=True,
    )
    return "data.yaml", content.encode("utf-8")


def _label_bytes(annotations: list[Annotation]) -> bytes:
    return "".join(
        (
            f"{annotation.class_id} "
            f"{annotation.cx:.6f} "
            f"{annotation.cy:.6f} "
            f"{annotation.w:.6f} "
            f"{annotation.h:.6f}\n"
        )
        for annotation in annotations
    ).encode("utf-8")


async def _mark_export_failed(
    session_factory: async_sessionmaker[AsyncSession],
    job_id: int,
) -> None:
    async with session_factory() as session:
        job = await session.get(UploadJob, job_id)
        if job is None:
            return
        job.state = "failed"
        job.failed += 1
        await session.commit()


async def run_export_job(
    settings: Settings,
    session_factory: async_sessionmaker[AsyncSession],
    job_id: int,
) -> None:
    temporary_path: Path | None = None
    try:
        async with session_factory() as session:
            job = await session.get(UploadJob, job_id)
            if job is None or job.kind != "export":
                raise LookupError(f"export job {job_id} does not exist")
            dataset = await session.get(Dataset, job.dataset_id)
            if dataset is None:
                raise LookupError(f"dataset {job.dataset_id} does not exist")
            dataset_id = dataset.id
            dataset_storage = dataset.storage_path
            image_count = (
                await session.scalar(
                    select(func.count(Image.id)).where(
                        Image.dataset_id == dataset_id
                    )
                )
                or 0
            )
            classes = {
                row.class_id: row.name
                for row in (
                    await session.scalars(
                        select(DatasetClass)
                        .where(DatasetClass.dataset_id == dataset_id)
                        .order_by(DatasetClass.class_id)
                    )
                ).all()
            }
            used_class_ids = (
                await session.scalars(
                    select(Annotation.class_id)
                    .join(Image, Image.id == Annotation.image_id)
                    .where(Image.dataset_id == dataset_id)
                    .distinct()
                )
            ).all()
            for class_id in used_class_ids:
                classes.setdefault(class_id, str(class_id))

        await transition_job(
            session_factory,
            job_id,
            "storing",
            state="running",
            total=image_count,
            processed=0,
            failed=0,
        )

        archive_path = export_archive_path(
            settings,
            dataset_storage,
            job_id,
        )
        archive_path.parent.mkdir(parents=True, exist_ok=True)
        file_descriptor, raw_temporary_path = tempfile.mkstemp(
            prefix=f".{job_id}-",
            suffix=".zip.tmp",
            dir=archive_path.parent,
        )
        os.close(file_descriptor)
        temporary_path = Path(raw_temporary_path)

        processed = 0
        last_image_id = 0
        with zipfile.ZipFile(
            temporary_path,
            mode="w",
            compression=zipfile.ZIP_STORED,
            allowZip64=True,
        ) as archive:
            metadata_name, metadata_bytes = _class_metadata(classes)
            archive.writestr(metadata_name, metadata_bytes)

            while True:
                async with session_factory() as session:
                    images = (
                        await session.scalars(
                            select(Image)
                            .where(
                                Image.dataset_id == dataset_id,
                                Image.id > last_image_id,
                            )
                            .order_by(Image.id)
                            .limit(EXPORT_BATCH_SIZE)
                        )
                    ).all()
                    if not images:
                        break
                    image_ids = [image.id for image in images]
                    annotations_by_image: dict[int, list[Annotation]] = (
                        defaultdict(list)
                    )
                    for annotation in (
                        await session.scalars(
                            select(Annotation)
                            .where(Annotation.image_id.in_(image_ids))
                            .order_by(Annotation.image_id, Annotation.id)
                        )
                    ).all():
                        annotations_by_image[annotation.image_id].append(
                            annotation
                        )

                for image in images:
                    original_path = contained_storage_path(
                        settings.storage_dir,
                        image.file_path,
                    )
                    if not original_path.is_file():
                        raise FileNotFoundError(
                            f"original image is missing: {image.filename}"
                        )
                    await asyncio.to_thread(
                        archive.write,
                        original_path,
                        _image_member(image),
                    )
                    archive.writestr(
                        _label_member(image),
                        _label_bytes(annotations_by_image[image.id]),
                    )
                    processed += 1

                last_image_id = images[-1].id
                await transition_job(
                    session_factory,
                    job_id,
                    "storing",
                    total=image_count,
                    processed=processed,
                    failed=0,
                )

        os.replace(temporary_path, archive_path)
        temporary_path = None
        await transition_job(
            session_factory,
            job_id,
            "done",
            state="done",
            total=processed,
            processed=processed,
            failed=0,
        )
    except Exception:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)
        await _mark_export_failed(session_factory, job_id)
        raise


def enqueue_export_job(application: FastAPI, job_id: int) -> None:
    task = asyncio.create_task(
        run_export_job(
            application.state.settings,
            application.state.session_factory,
            job_id,
        ),
        name=f"dataset-export-{job_id}",
    )
    application.state.job_tasks.add(task)
    task.add_done_callback(application.state.job_tasks.discard)
