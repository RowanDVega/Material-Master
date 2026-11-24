"""Alembic environment: the database URL comes from TASKHUB_DATABASE_URL."""
from alembic import context
from sqlalchemy import create_engine

from taskhub.config import Settings
from taskhub.db import Base
from taskhub import models  # noqa: F401  (registers tables)

url = context.config.attributes.get("url") or Settings.from_env().database_url
engine = create_engine(url)
with engine.connect() as connection:
    context.configure(connection=connection, target_metadata=Base.metadata, compare_type=True)
    with context.begin_transaction():
        context.run_migrations()
