"""Files exchanged by the Docker app and the Windows reconstruction worker."""

import json
from pathlib import Path
from uuid import uuid4


SCHEMA = """
CREATE TABLE IF NOT EXISTS photo_builds (
    photo_id TEXT PRIMARY KEY REFERENCES photo_sets (id) ON DELETE CASCADE,
    job_id TEXT NOT NULL UNIQUE,
    model_id TEXT REFERENCES models (id) ON DELETE SET NULL,
    error TEXT
);
"""


def read_json(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}


def write_json(path: Path, payload: dict) -> None:
    temp = path.with_name(f"{path.name}.{uuid4().hex}.part")
    try:
        temp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def work_dir(data: Path, job_id: str) -> Path:
    return data / "builds" / job_id
