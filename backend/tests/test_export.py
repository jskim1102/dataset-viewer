from __future__ import annotations

import io
import zipfile
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
import yaml
from sqlalchemy import select

from app.models import Annotation, Dataset, DatasetClass, Image, UploadJob
from app.services.export import run_export_job


pytestmark = pytest.mark.asyncio


async def create_export_dataset(
    client: httpx.AsyncClient,
    app,
    *,
    classes: dict[int, str],
    split: str | None = "train",
) -> tuple[int, Path, Path]:
    response = await client.post(
        "/api/datasets",
        json={"name": f"test-export-{uuid4().hex}"},
    )
    assert response.status_code == 201
    dataset_id = response.json()["id"]

    async with app.state.session_factory() as session:
        dataset = await session.get(Dataset, dataset_id)
        assert dataset is not None
        storage = Path(dataset.storage_path)
        original_path = storage / "source" / "forklift.heic"
        display_path = storage / "derived" / "forklift.jpg"
        thumb_path = storage / "thumbs" / "forklift.jpg"
        source_label = storage / "uploads" / "forklift.txt"
        for path in (
            original_path,
            display_path,
            thumb_path,
            source_label,
        ):
            path.parent.mkdir(parents=True, exist_ok=True)
        original_path.write_bytes(b"original-heic-bytes")
        display_path.write_bytes(b"display-jpeg-bytes")
        thumb_path.write_bytes(b"thumbnail")
        source_label.write_text(
            "0 0.500000 0.500000 0.100000 0.100000\n",
            encoding="utf-8",
        )

        image = Image(
            dataset_id=dataset_id,
            stem="forklift",
            filename="forklift.heic",
            rel_path=(
                f"images/{split}/forklift.heic"
                if split is not None
                else "images/forklift.heic"
            ),
            split=split,
            width=1920,
            height=1080,
            file_path=str(original_path),
            display_path=str(display_path),
            thumb_path=str(thumb_path),
            box_count=1,
            is_modified=True,
        )
        session.add(image)
        await session.flush()
        class_id = max(classes)
        session.add(
            Annotation(
                image_id=image.id,
                class_id=class_id,
                cx=0.1234567,
                cy=0.2,
                w=0.3333333,
                h=1.0,
            )
        )
        session.add_all(
            [
                DatasetClass(
                    dataset_id=dataset_id,
                    class_id=class_id,
                    name=name,
                )
                for class_id, name in classes.items()
            ]
        )
        dataset.status = "ready"
        dataset.image_count = 1
        dataset.annotation_count = 1
        dataset.class_count = len(classes)
        await session.commit()

    return dataset_id, original_path, source_label


async def run_started_export(client: httpx.AsyncClient, app, dataset_id: int):
    started = await client.post(f"/api/datasets/{dataset_id}/export")
    assert started.status_code == 202
    assert set(started.json()) == {"job_id"}
    job_id = started.json()["job_id"]

    queued = await client.get(f"/api/jobs/{job_id}")
    assert queued.status_code == 200
    assert queued.json()["state"] == "queued"
    assert (
        await client.get(f"/api/exports/{job_id}/download")
    ).status_code == 409

    await run_export_job(
        app.state.settings,
        app.state.session_factory,
        job_id,
    )
    completed = await client.get(f"/api/jobs/{job_id}")
    assert completed.status_code == 200
    assert completed.json() == {
        "job_id": job_id,
        "state": "done",
        "total": 1,
        "processed": 1,
        "failed": 0,
        "phase": "done",
    }
    downloaded = await client.get(f"/api/exports/{job_id}/download")
    assert downloaded.status_code == 200
    assert downloaded.headers["content-type"] == "application/zip"
    assert "attachment" in downloaded.headers["content-disposition"]
    return job_id, downloaded.content


async def test_export_uses_original_bytes_and_regenerates_split_yolo(
    client: httpx.AsyncClient,
    app,
) -> None:
    dataset_id, original_path, source_label = await create_export_dataset(
        client,
        app,
        classes={0: "person", 1: "forklift"},
    )
    original_label_text = source_label.read_text(encoding="utf-8")
    original_label_mtime = source_label.stat().st_mtime_ns

    job_id, archive_bytes = await run_started_export(
        client,
        app,
        dataset_id,
    )

    with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
        assert sorted(archive.namelist()) == [
            "classes.txt",
            "images/train/forklift.heic",
            "labels/train/forklift.txt",
        ]
        assert (
            archive.read("images/train/forklift.heic")
            == original_path.read_bytes()
            == b"original-heic-bytes"
        )
        assert archive.read("images/train/forklift.heic") != (
            b"display-jpeg-bytes"
        )
        assert archive.read("classes.txt") == b"person\nforklift\n"
        assert archive.read("labels/train/forklift.txt") == (
            b"1 0.123457 0.200000 0.333333 1.000000\n"
        )

    assert source_label.read_text(encoding="utf-8") == original_label_text
    assert source_label.stat().st_mtime_ns == original_label_mtime
    async with app.state.session_factory() as session:
        job = await session.get(UploadJob, job_id)
        assert job is not None
        assert job.kind == "export"


async def test_export_without_split_uses_flat_directories_and_empty_label(
    client: httpx.AsyncClient,
    app,
) -> None:
    dataset_id, _, _ = await create_export_dataset(
        client,
        app,
        classes={0: "forklift"},
        split=None,
    )
    async with app.state.session_factory() as session:
        image = await session.scalar(
            select(Image).where(Image.dataset_id == dataset_id)
        )
        assert image is not None
        for annotation in (
            await session.scalars(
                select(Annotation).where(Annotation.image_id == image.id)
            )
        ).all():
            await session.delete(annotation)
        image.box_count = 0
        dataset = await session.get(Dataset, dataset_id)
        assert dataset is not None
        dataset.annotation_count = 0
        await session.commit()

    _, archive_bytes = await run_started_export(client, app, dataset_id)

    with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
        assert sorted(archive.namelist()) == [
            "classes.txt",
            "images/forklift.heic",
            "labels/forklift.txt",
        ]
        assert archive.read("labels/forklift.txt") == b""


async def test_export_sparse_class_ids_uses_yaml_mapping(
    client: httpx.AsyncClient,
    app,
) -> None:
    dataset_id, _, _ = await create_export_dataset(
        client,
        app,
        classes={2: "person", 7: "forklift"},
    )

    _, archive_bytes = await run_started_export(client, app, dataset_id)

    with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
        assert "classes.txt" not in archive.namelist()
        assert yaml.safe_load(archive.read("data.yaml")) == {
            "names": {2: "person", 7: "forklift"}
        }
        assert archive.read("labels/train/forklift.txt").startswith(b"7 ")


async def test_export_rejects_missing_unready_and_unavailable_jobs(
    client: httpx.AsyncClient,
    app,
) -> None:
    assert (
        await client.post("/api/datasets/999999999/export")
    ).status_code == 404
    created = await client.post(
        "/api/datasets",
        json={"name": f"test-export-pending-{uuid4().hex}"},
    )
    assert created.status_code == 201
    assert (
        await client.post(
            f"/api/datasets/{created.json()['id']}/export"
        )
    ).status_code == 409
    assert (
        await client.get("/api/exports/999999999/download")
    ).status_code == 404

    dataset_id, _, _ = await create_export_dataset(
        client,
        app,
        classes={0: "forklift"},
    )
    started = await client.post(f"/api/datasets/{dataset_id}/export")
    job_id = started.json()["job_id"]
    async with app.state.session_factory() as session:
        job = await session.get(UploadJob, job_id)
        assert job is not None
        job.kind = "file"
        job.state = "done"
        job.phase = "done"
        await session.commit()
    assert (
        await client.get(f"/api/exports/{job_id}/download")
    ).status_code == 404
