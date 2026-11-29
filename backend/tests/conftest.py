from __future__ import annotations

import os
from collections.abc import AsyncIterator
from pathlib import Path

import httpx
import pytest
import pytest_asyncio
from dotenv import dotenv_values
from sqlalchemy import delete


ROOT_DIR = Path(__file__).resolve().parents[2]
ENV_VALUES = dotenv_values(ROOT_DIR / ".env")
TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL") or ENV_VALUES.get(
    "TEST_DATABASE_URL"
)
if not TEST_DATABASE_URL:
    raise RuntimeError("TEST_DATABASE_URL is required for backend tests")

# Every test process is forced onto the dedicated test database before app imports.
os.environ["DATABASE_URL"] = TEST_DATABASE_URL

from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402
from app.models import Dataset  # noqa: E402


@pytest.fixture
def test_settings(tmp_path: Path) -> Settings:
    return Settings().model_copy(update={"storage_dir": tmp_path / "storage"})


@pytest_asyncio.fixture
async def app(test_settings: Settings):
    application = create_app(test_settings, auto_start_jobs=False)
    yield application
    await application.state.engine.dispose()


@pytest_asyncio.fixture
async def client(app) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport,
        base_url="http://test",
    ) as http_client:
        yield http_client


@pytest_asyncio.fixture(autouse=True)
async def cleanup_test_datasets() -> AsyncIterator[None]:
    yield
    from app.db import create_engine, create_session_factory

    engine = create_engine(TEST_DATABASE_URL)
    session_factory = create_session_factory(engine)
    async with session_factory() as session:
        await session.execute(delete(Dataset).where(Dataset.name.like("test-%")))
        await session.commit()
    await engine.dispose()
