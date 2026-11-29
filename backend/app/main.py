"""FastAPI application factory for the dataset viewer service."""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import Settings, get_settings
from app.db import create_engine, create_session_factory
from app.routers.annotations import router as annotations_router
from app.routers.datasets import router as datasets_router
from app.routers.export import router as export_router
from app.routers.images import router as images_router
from app.routers.jobs import router as jobs_router
from app.routers.uploads import router as uploads_router


def create_app(
    settings: Settings | None = None,
    *,
    auto_start_jobs: bool = True,
) -> FastAPI:
    runtime = settings or get_settings()
    application = FastAPI(title="dataset-viewer")
    application.state.settings = runtime
    application.state.engine = create_engine(runtime.database_url)
    application.state.session_factory = create_session_factory(
        application.state.engine
    )
    application.state.auto_start_jobs = auto_start_jobs
    application.state.job_tasks = set()
    application.add_middleware(
        CORSMiddleware,
        allow_origins=list(runtime.cors_origins),
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["*"],
    )

    @application.get("/api/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    application.include_router(datasets_router)
    application.include_router(images_router)
    application.include_router(annotations_router)
    application.include_router(uploads_router)
    application.include_router(jobs_router)
    application.include_router(export_router)
    return application


app = create_app()
