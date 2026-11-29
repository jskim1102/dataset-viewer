"""Make image identity unique by dataset, split, and stem.

Revision ID: 0002_images_split_stem_unique
Revises: 0001_initial_schema
Create Date: 2026-07-30
"""

from collections.abc import Sequence

from alembic import op


revision: str = "0002_images_split_stem_unique"
down_revision: str | None = "0001_initial_schema"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint(
        "uq_images_dataset_stem",
        "images",
        type_="unique",
    )
    op.create_unique_constraint(
        "uq_images_dataset_split_stem",
        "images",
        ["dataset_id", "split", "stem"],
        postgresql_nulls_not_distinct=True,
    )


def downgrade() -> None:
    op.drop_constraint(
        "uq_images_dataset_split_stem",
        "images",
        type_="unique",
    )
    op.create_unique_constraint(
        "uq_images_dataset_stem",
        "images",
        ["dataset_id", "stem"],
    )
