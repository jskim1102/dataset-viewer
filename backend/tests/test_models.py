from sqlalchemy import UniqueConstraint

from app.db import Base
from app.models import (
    Annotation,
    Dataset,
    DatasetClass,
    Image,
    ImportIssue,
    UploadJob,
    UploadSession,
)


EXPECTED_TABLES = {
    "datasets",
    "dataset_classes",
    "images",
    "annotations",
    "upload_sessions",
    "upload_jobs",
    "import_issues",
}

EXPECTED_COLUMNS = {
    Dataset: {
        "id",
        "name",
        "status",
        "storage_path",
        "image_count",
        "annotation_count",
        "class_count",
        "created_at",
    },
    DatasetClass: {"dataset_id", "class_id", "name"},
    Image: {
        "id",
        "dataset_id",
        "stem",
        "filename",
        "rel_path",
        "split",
        "width",
        "height",
        "file_path",
        "display_path",
        "thumb_path",
        "box_count",
        "is_modified",
        "created_at",
    },
    Annotation: {
        "id",
        "image_id",
        "class_id",
        "cx",
        "cy",
        "w",
        "h",
        "created_at",
        "updated_at",
    },
    UploadSession: {
        "id",
        "dataset_id",
        "filename",
        "size",
        "chunk_size",
        "received_chunks",
        "kind",
        "state",
        "created_at",
    },
    UploadJob: {
        "id",
        "dataset_id",
        "kind",
        "state",
        "phase",
        "total",
        "processed",
        "failed",
        "created_at",
        "updated_at",
    },
    ImportIssue: {"id", "job_id", "kind", "path", "detail"},
}


def test_metadata_contains_exactly_the_seven_initial_tables() -> None:
    assert set(Base.metadata.tables) == EXPECTED_TABLES


def test_initial_tables_contain_the_contract_columns() -> None:
    for model, expected_columns in EXPECTED_COLUMNS.items():
        assert set(model.__table__.columns.keys()) == expected_columns


def test_dataset_uses_precomputed_counts_and_unique_names() -> None:
    columns = Dataset.__table__.columns
    assert {"image_count", "annotation_count", "class_count"} <= set(columns.keys())
    assert columns["name"].unique is True


def test_dataset_class_uses_the_required_composite_primary_key() -> None:
    primary_key = tuple(
        column.name for column in DatasetClass.__table__.primary_key.columns
    )
    assert primary_key == ("dataset_id", "class_id")


def test_image_supports_display_derivatives_and_split_navigation() -> None:
    table = Image.__table__
    assert table.c.display_path.nullable is True
    assert table.c.split.nullable is True

    unique_constraints = {
        tuple(column.name for column in constraint.columns): constraint
        for constraint in table.constraints
        if isinstance(constraint, UniqueConstraint)
    }
    indexes = {
        tuple(column.name for column in index.columns) for index in table.indexes
    }

    split_stem_unique = unique_constraints[
        ("dataset_id", "split", "stem")
    ]
    assert ("dataset_id", "stem") not in unique_constraints
    assert (
        split_stem_unique.dialect_options["postgresql"][
            "nulls_not_distinct"
        ]
        is True
    )
    assert ("dataset_id", "split", "stem") in indexes


def test_high_volume_child_tables_have_parent_indexes() -> None:
    annotation_indexes = {
        tuple(column.name for column in index.columns)
        for index in Annotation.__table__.indexes
    }
    issue_indexes = {
        tuple(column.name for column in index.columns)
        for index in ImportIssue.__table__.indexes
    }

    assert ("image_id",) in annotation_indexes
    assert ("job_id",) in issue_indexes


def test_schema_does_not_store_clamped_import_state() -> None:
    all_columns = {
        column.name
        for table in Base.metadata.tables.values()
        for column in table.columns
    }
    assert not {name for name in all_columns if "clamp" in name.lower()}
