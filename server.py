import json
import logging
import os
import re
import sqlite3
import struct
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID, uuid4

import anyio
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel, Field, FiniteFloat, StringConstraints, model_validator
from photo_archive import MAX_ARCHIVE_BYTES, check_photo_archive
from photo_builds import SCHEMA as PHOTO_BUILDS_SCHEMA, read_json, work_dir, write_json
from dfd import (
    ANNOTATION_TYPES, BOUNDARY_INPUT, BOUNDARY_OUTPUT, ENTITY_FIELDS, FLOW_FIELDS, OWNERS, SCHEMA, NodeType, PointNodeType, Scope, diagram_nodes,
    entities, entity_payload, flow_payload, migrate_diagram_layout, migrate_flows, migrate_vsm_entities,
    point_payload, remove_node_flows, valid_flow_nodes,
)


ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("ROOM3D_DATA_DIR", str(ROOT / "data"))).resolve()
DIST = Path(os.environ.get("ROOM3D_DIST_DIR", str(ROOT / "dist"))).resolve()
MAX_MODEL_BYTES = int(os.environ.get("ROOM3D_MAX_MODEL_BYTES", 1024**3))
MAX_METADATA_BYTES = 64 * 1024**2
MAX_PREVIEW_BYTES = 1024**2
DEFAULT_ENTERPRISE = "ugntu"
DEFAULT_ROOM = "factory"
WALL_BUILDS = os.environ.get("ROOM3D_WALL_BUILDS") == "1"
ACTIVE_BUILD_STATES = {"queued", "running", "ready"}

Vector = tuple[FiniteFloat, FiniteFloat, FiniteFloat]
Identifier = Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]{1,48}$")]
logger = logging.getLogger(__name__)


class CameraPose(BaseModel):
    position: Vector
    target: Vector


MetricNumber = Annotated[FiniteFloat, Field(ge=0, le=1_000_000_000)]


class OperationMetrics(BaseModel):
    cycle_seconds: MetricNumber | None = None
    changeover_minutes: MetricNumber | None = None
    output_hour: MetricNumber | None = None
    operators: Annotated[int, Field(ge=0, le=1000000)] | None = None
    waiting_minutes: MetricNumber | None = None
    inventory_units: MetricNumber | None = None
    uptime_percent: Annotated[FiniteFloat, Field(ge=0, le=100)] | None = None
    scrap_percent: Annotated[FiniteFloat, Field(ge=0, le=100)] | None = None
    cost_per_unit: MetricNumber | None = None
    takt_seconds: MetricNumber | None = None
    demand_per_day: MetricNumber | None = None


class TimelineStep(BaseModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    waiting_minutes: MetricNumber | None = None
    processing_minutes: MetricNumber | None = None


class FlowMetric(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=48)]
    value: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=48)]
    unit: Annotated[str, StringConstraints(strip_whitespace=True, max_length=20)] = ""


class ImprovementPractice(BaseModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    result: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


class PointFields(BaseModel):
    number: Annotated[int, Field(gt=0, le=999999, strict=True)]
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    node_type: PointNodeType = "process"
    metrics: OperationMetrics = Field(default_factory=OperationMetrics)
    practices: list[ImprovementPractice] = Field(default_factory=list, max_length=20)


class PointInput(PointFields):
    request_id: UUID
    position: Vector
    camera: CameraPose


class FlowInput(BaseModel):
    source_id: Identifier
    target_id: Identifier
    kind: Literal["material", "information"]
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
    notation: Literal["transfer", "push", "pull", "fifo", "shipment", "manual", "electronic", "kanban"] | None = None
    metrics: list[FlowMetric] = Field(default_factory=list, max_length=8)

    @model_validator(mode="after")
    def check_notation(self):
        if self.notation is not None:
            information = self.notation in {"manual", "electronic", "kanban"}
            if information != (self.kind == "information"):
                raise ValueError("Обозначение стрелки не соответствует типу потока.")
        return self


class DiagramPosition(BaseModel):
    x: FiniteFloat
    y: FiniteFloat


class DiagramNodePosition(DiagramPosition):
    width: Annotated[FiniteFloat, Field(gt=0)] | None = None
    height: Annotated[FiniteFloat, Field(gt=0)] | None = None


class FlowCreate(FlowInput):
    request_id: UUID
    waypoint: DiagramPosition | None = None
    waypoints: list[DiagramPosition] | None = Field(default=None, max_length=128)


class DiagramRouteInput(BaseModel):
    points: list[DiagramPosition] = Field(max_length=128)


class CatalogInput(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class EntityInput(BaseModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    node_type: NodeType
    metrics: OperationMetrics = Field(default_factory=OperationMetrics)
    timeline: list[TimelineStep] = Field(default_factory=list, max_length=12)

    @model_validator(mode="after")
    def check_timeline(self):
        if self.timeline and self.node_type != "timeline":
            raise ValueError("Этапы времени доступны для временной шкалы.")
        return self


class DiagramLayoutInput(BaseModel):
    positions: dict[Identifier, DiagramNodePosition]
    initial_positions: dict[Identifier, DiagramNodePosition] = Field(default_factory=dict)


@contextmanager
def database():
    connection = sqlite3.connect(DATA / "room3d.sqlite3", timeout=10)
    connection.row_factory = sqlite3.Row
    try:
        connection.execute("PRAGMA foreign_keys = ON")
        with connection:
            yield connection
    finally:
        connection.close()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    DATA.mkdir(parents=True, exist_ok=True)
    with database() as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS models (
                id TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                size INTEGER NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS enterprises (
                id TEXT PRIMARY KEY NOT NULL,
                name TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS rooms (
                id TEXT PRIMARY KEY NOT NULL,
                enterprise_id TEXT NOT NULL REFERENCES enterprises (id),
                name TEXT NOT NULL,
                UNIQUE (enterprise_id, id)
            );
            CREATE TABLE IF NOT EXISTS room_models (
                model_id TEXT PRIMARY KEY NOT NULL REFERENCES models (id) ON DELETE CASCADE,
                room_id TEXT NOT NULL REFERENCES rooms (id)
            );
            CREATE INDEX IF NOT EXISTS room_models_room ON room_models (room_id);
            CREATE TABLE IF NOT EXISTS photo_sets (
                id TEXT PRIMARY KEY NOT NULL,
                room_id TEXT NOT NULL REFERENCES rooms (id),
                request_id TEXT NOT NULL,
                filename TEXT NOT NULL,
                size INTEGER NOT NULL,
                photo_count INTEGER NOT NULL,
                ab_m REAL NOT NULL CHECK (ab_m > 0),
                ac_m REAL NOT NULL CHECK (ac_m > 0),
                created_at TEXT NOT NULL,
                UNIQUE (room_id, request_id)
            );
            CREATE TABLE IF NOT EXISTS points (
                id TEXT PRIMARY KEY,
                model_id TEXT NOT NULL REFERENCES models (id),
                request_id TEXT NOT NULL,
                payload TEXT NOT NULL,
                UNIQUE (model_id, request_id)
            );
            CREATE UNIQUE INDEX IF NOT EXISTS points_model_id_id ON points (model_id, id);
            CREATE TABLE IF NOT EXISTS point_media (
                id TEXT PRIMARY KEY,
                point_id TEXT NOT NULL REFERENCES points (id) ON DELETE CASCADE,
                request_id TEXT NOT NULL,
                filename TEXT NOT NULL,
                content_type TEXT NOT NULL,
                size INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE (point_id, request_id)
            );
            CREATE TABLE IF NOT EXISTS flows (
                id TEXT PRIMARY KEY,
                model_id TEXT NOT NULL REFERENCES models (id),
                request_id TEXT NOT NULL,
                source_id TEXT NOT NULL,
                target_id TEXT NOT NULL,
                kind TEXT NOT NULL CHECK (kind IN ('material', 'information')),
                label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 160),
                CHECK (source_id <> target_id),
                UNIQUE (model_id, request_id),
                FOREIGN KEY (model_id, source_id) REFERENCES points (model_id, id) ON DELETE CASCADE,
                FOREIGN KEY (model_id, target_id) REFERENCES points (model_id, id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS flows_source ON flows (model_id, source_id);
            CREATE INDEX IF NOT EXISTS flows_target ON flows (model_id, target_id);
            CREATE TABLE IF NOT EXISTS room_flows (
                id TEXT PRIMARY KEY,
                enterprise_id TEXT NOT NULL REFERENCES enterprises (id),
                request_id TEXT NOT NULL,
                source_id TEXT NOT NULL,
                target_id TEXT NOT NULL,
                kind TEXT NOT NULL CHECK (kind IN ('material', 'information')),
                label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 160),
                CHECK (source_id <> target_id),
                UNIQUE (enterprise_id, request_id),
                FOREIGN KEY (enterprise_id, source_id) REFERENCES rooms (enterprise_id, id) ON DELETE CASCADE,
                FOREIGN KEY (enterprise_id, target_id) REFERENCES rooms (enterprise_id, id) ON DELETE CASCADE
            );
            """
        )
        connection.executescript(SCHEMA)
        connection.executescript(PHOTO_BUILDS_SCHEMA)
        connection.execute("BEGIN IMMEDIATE")
        if not connection.execute("SELECT 1 FROM room3d_migrations WHERE name = 'catalog'").fetchone():
            connection.execute("INSERT OR IGNORE INTO enterprises VALUES (?, ?)", (DEFAULT_ENTERPRISE, "УГНТУ"))
            connection.execute(
                "INSERT OR IGNORE INTO rooms VALUES (?, ?, ?)",
                (DEFAULT_ROOM, DEFAULT_ENTERPRISE, "Производственный участок"),
            )
            connection.execute(
                "INSERT OR IGNORE INTO room_models (model_id, room_id) SELECT id, ? FROM models",
                (DEFAULT_ROOM,),
            )
            connection.execute("INSERT INTO room3d_migrations VALUES ('catalog')")
        migrate_flows(connection)
        migrate_vsm_entities(connection)
        migrate_diagram_layout(connection)
    async with anyio.create_task_group() as tasks:
        if WALL_BUILDS:
            tasks.start_soon(wall_build_loop)
        yield
        tasks.cancel_scope.cancel()


app = FastAPI(title="Производственный обзор", lifespan=lifespan)


def current_model(connection, room_id: str):
    return connection.execute(
        "SELECT models.* FROM models JOIN room_models ON room_models.model_id = models.id "
        "WHERE room_models.room_id = ? ORDER BY models.rowid DESC LIMIT 1", (room_id,)
    ).fetchone()


def require_current_model(connection, model_id: str):
    owner = connection.execute("SELECT room_id FROM room_models WHERE model_id = ?", (model_id,)).fetchone()
    current = current_model(connection, owner["room_id"]) if owner else None
    if current is None or current["id"] != model_id:
        raise HTTPException(409, "Версия модели обновилась. Откройте карточку заново.")


def model_details(row):
    if row is None:
        return None
    model_id = row["id"]
    try:
        fields = read_json(DATA / f"{model_id}.camera.json")
        view = CameraPose.model_validate(fields) if fields else None
    except (OSError, ValueError):
        logger.warning("Ignoring invalid start camera for model %s", model_id)
        view = None
    return {
        "id": model_id,
        "filename": row["filename"],
        "size": row["size"],
        "created_at": row["created_at"],
        "url": f"/api/models/{model_id}/file",
        "start_camera": {"position": view.position, "target": view.target} if view and view.position != view.target else None,
        "preview_url": (
            f"/api/models/{model_id}/preview" if (DATA / f"{model_id}.webp").is_file() else None
        ),
    }


def require_enterprise(connection, enterprise_id: str):
    row = connection.execute("SELECT id, name FROM enterprises WHERE id = ?", (enterprise_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "Предприятие не найдено.")
    return row


def require_room(connection, room_id: str):
    row = connection.execute(
        "SELECT rooms.*, enterprises.name AS enterprise_name FROM rooms "
        "JOIN enterprises ON enterprises.id = rooms.enterprise_id WHERE rooms.id = ?", (room_id,)
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Помещение не найдено.")
    return row


def remove_room_data(connection, room_id: str):
    room_models = "SELECT model_id FROM room_models WHERE room_id = ?"
    model_ids = [row[0] for row in connection.execute(room_models, (room_id,))]
    photos = [row[0] for row in connection.execute("SELECT id FROM photo_sets WHERE room_id = ?", (room_id,))]
    point_ids = f"SELECT id FROM points WHERE model_id IN ({room_models})"
    media_ids = [row[0] for row in connection.execute(
        f"SELECT id FROM point_media WHERE point_id IN ({point_ids})", (room_id,)
    )]
    connection.execute(
        f"DELETE FROM dfd_flows WHERE source_id IN ({point_ids}) OR target_id IN ({point_ids})",
        (room_id, room_id),
    )
    connection.execute(f"DELETE FROM diagram_positions WHERE node_id IN ({point_ids})", (room_id,))
    remove_node_flows(connection, room_id)
    connection.execute(f"DELETE FROM points WHERE model_id IN ({room_models})", (room_id,))
    connection.execute(f"DELETE FROM models WHERE id IN ({room_models})", (room_id,))
    connection.execute("DELETE FROM photo_sets WHERE room_id = ?", (room_id,))
    connection.execute("DELETE FROM rooms WHERE id = ?", (room_id,))
    return [(model_id, suffix) for model_id in model_ids for suffix in ("glb", "webp", "camera.json")] + [
        (photo_id, "zip") for photo_id in photos
    ] + [(media_id, "media") for media_id in media_ids]


def remove_room_files(files):
    for file_id, suffix in files:
        if re.fullmatch(r"[a-f0-9]{32}", file_id):
            try:
                (DATA / f"{file_id}.{suffix}").unlink(missing_ok=True)
            except OSError:
                logger.exception("Could not remove obsolete Room3D file %s.%s", file_id, suffix)


def check_glb(path: Path, size: int):
    wrong_file = "Выберите читаемый файл в формате GLB 2.0."
    try:
        with path.open("rb") as model:
            magic, version, declared_size = struct.unpack("<4sII", model.read(12))
            if magic != b"glTF" or version != 2 or declared_size != size:
                raise ValueError(wrong_file)
            chunk_size, chunk_type = struct.unpack("<I4s", model.read(8))
            if chunk_type != b"JSON" or chunk_size > min(size - 20, MAX_METADATA_BYTES):
                raise ValueError(wrong_file)
            metadata = json.loads(model.read(chunk_size))
            if not isinstance(metadata, dict) or not metadata.get("meshes"):
                raise ValueError("В GLB нет геометрии для просмотра.")

            for entries in (metadata.get("buffers", []), metadata.get("images", [])):
                for entry in entries:
                    uri = entry.get("uri")
                    if uri is not None and (not isinstance(uri, str) or not uri.startswith("data:")):
                        raise ValueError("Экспортируйте GLB со встроенными текстурами и геометрией.")

            while model.tell() < size:
                length, _chunk_type = struct.unpack("<I4s", model.read(8))
                model.seek(length, os.SEEK_CUR)
            if model.tell() != size:
                raise ValueError(wrong_file)
    except (struct.error, UnicodeError, json.JSONDecodeError, AttributeError, TypeError) as error:
        raise ValueError(wrong_file) from error


def insert_room_model(connection, room_id: str, model_id: str, name: str, size: int):
    connection.execute(
        "INSERT INTO models VALUES (?, ?, ?, ?)",
        (model_id, name, size, datetime.now(timezone.utc).isoformat()),
    )
    connection.execute("INSERT INTO room_models VALUES (?, ?)", (model_id, room_id))


def sync_wall_builds():
    with database() as connection:
        jobs = connection.execute(
            "SELECT photo_builds.job_id, photo_sets.id, room_id, filename, ab_m, ac_m "
            "FROM photo_builds JOIN photo_sets ON photo_sets.id = photo_builds.photo_id "
            "WHERE model_id IS NULL AND error IS NULL ORDER BY photo_builds.rowid"
        ).fetchall()
    for job in jobs:
        try:
            sync_wall_build(job)
        except Exception:
            logger.exception("Could not synchronize wall build %s", job["job_id"])


def sync_wall_build(job):
    job_id = job["job_id"]
    folder = work_dir(DATA, job_id)
    request = folder / "request.json"
    if not request.is_file():
        folder.mkdir(parents=True, exist_ok=True)
        write_json(request, {"photo_id": job["id"], "ab_m": job["ab_m"], "ac_m": job["ac_m"]})
    if build_status(job_id).get("state") != "ready":
        return

    incoming = folder / "model.glb"
    destination = DATA / f"{job_id}.glb"
    try:
        source = destination if destination.is_file() else incoming
        size = source.stat().st_size
        if size > MAX_MODEL_BYTES:
            raise ValueError("Построенный GLB превышает лимит размера модели Room3D.")
        check_glb(source, size)
    except ValueError as error:
        with database() as connection:
            connection.execute("UPDATE photo_builds SET error = ? WHERE job_id = ?", (str(error), job_id))
        return

    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        active = connection.execute(
            "SELECT model_id FROM photo_builds WHERE job_id = ?", (job_id,)
        ).fetchone()
        if active is None or active["model_id"] is not None:
            return
        if not destination.is_file():
            incoming.replace(destination)
        name = f"{Path(job['filename']).stem[:230]}-aligned.glb"
        insert_room_model(connection, job["room_id"], job_id, name, size)
        connection.execute("UPDATE photo_builds SET model_id = ? WHERE job_id = ?", (job_id, job_id))


async def wall_build_loop():
    while True:
        try:
            await anyio.to_thread.run_sync(sync_wall_builds)
        except Exception:
            logger.exception("Could not read the wall build queue")
        await anyio.sleep(3)


async def store_request_body(request: Request, path: Path, limit: int, error: str):
    size = 0
    async with await anyio.open_file(path, "wb") as target:
        async for chunk in request.stream():
            size += len(chunk)
            if size > limit:
                raise HTTPException(413, error)
            await target.write(chunk)
    return size


@app.get("/api/room")
def get_room():
    return get_room_by_id(DEFAULT_ROOM)


@app.get("/api/rooms/{room_id}")
def get_room_by_id(room_id: str):
    with database() as connection:
        room = require_room(connection, room_id)
        model = model_details(current_model(connection, room_id))
    return {**dict(room), "model": model}


@app.get("/api/enterprises")
def list_enterprises():
    with database() as connection:
        rows = connection.execute(
            "SELECT enterprises.id, enterprises.name, count(rooms.id) AS room_count FROM enterprises "
            "LEFT JOIN rooms ON rooms.enterprise_id = enterprises.id GROUP BY enterprises.id ORDER BY enterprises.rowid"
        ).fetchall()
    return [dict(row) for row in rows]


@app.get("/api/enterprises/{enterprise_id}")
def get_enterprise(enterprise_id: str):
    with database() as connection:
        enterprise = require_enterprise(connection, enterprise_id)
        rooms = connection.execute(
            "SELECT id, name FROM rooms WHERE enterprise_id = ? ORDER BY rowid", (enterprise_id,)
        ).fetchall()
        building = set()
        if WALL_BUILDS:
            jobs = connection.execute(
                "SELECT photo_sets.room_id, photo_builds.job_id FROM photo_builds "
                "JOIN photo_sets ON photo_sets.id = photo_builds.photo_id "
                "JOIN rooms ON rooms.id = photo_sets.room_id "
                "WHERE rooms.enterprise_id = ? AND photo_builds.model_id IS NULL AND photo_builds.error IS NULL",
                (enterprise_id,),
            )
            building = {job["room_id"] for job in jobs if build_status(job["job_id"]).get("state", "queued") in ACTIVE_BUILD_STATES}
        details = []
        for room in rooms:
            model = model_details(current_model(connection, room["id"]))
            status = "building" if room["id"] in building else "ready" if model else "missing"
            details.append({**dict(room), "model": model, "model_status": status})
    return {**dict(enterprise), "rooms": details}


def enterprise_flows(connection, enterprise_id: str, nodes):
    ids = {node["id"] for node in nodes}
    return [flow_payload(row) for row in connection.execute(
        f"SELECT {FLOW_FIELDS} FROM dfd_flows WHERE enterprise_id = ? ORDER BY rowid", (enterprise_id,)
    ) if valid_flow_nodes(ids, row["source_id"], row["target_id"])]


@app.get("/api/enterprises/{enterprise_id}/process-map")
def get_enterprise_process_map(enterprise_id: str):
    with database() as connection:
        require_enterprise(connection, enterprise_id)
        nodes = diagram_nodes(connection, "enterprises", enterprise_id)
        flows = enterprise_flows(connection, enterprise_id, nodes)
        room_by_node = {node["id"]: node["room_id"] for node in nodes if node.get("room_id")}
        local = [{**flow_payload(row), "room_id": room_by_node[row["source_id"]]}
                 for row in connection.execute(
                     f"SELECT {FLOW_FIELDS} FROM dfd_flows WHERE model_id IN ("
                     "SELECT (SELECT room_models.model_id FROM room_models JOIN models ON models.id = room_models.model_id "
                     "WHERE room_models.room_id = rooms.id ORDER BY models.rowid DESC LIMIT 1) "
                     "FROM rooms WHERE rooms.enterprise_id = ?) ORDER BY rowid", (enterprise_id,)
                 ) if row["source_id"] in room_by_node and row["target_id"] in room_by_node]
    return {"nodes": nodes, "flows": flows, "local_flows": local}


@app.get("/api/rooms/{room_id}/boundary-flows")
def get_room_boundary_flows(room_id: str):
    with database() as connection:
        room = require_room(connection, room_id)
        nodes = diagram_nodes(connection, "enterprises", room["enterprise_id"])
        inside = {room_id, *(node["id"] for node in nodes if node.get("room_id") == room_id)}
        flows = enterprise_flows(connection, room["enterprise_id"], nodes)
    result = []
    for flow in flows:
        source, target = flow["source_id"], flow["target_id"]
        if source not in inside and target not in inside:
            continue
        result.append({**flow,
                       "source_id": f"dfd-unassigned-{flow['id']}-source" if source == room_id else source if source in inside else BOUNDARY_INPUT,
                       "target_id": f"dfd-unassigned-{flow['id']}-target" if target == room_id else target if target in inside else BOUNDARY_OUTPUT})
    return result


@app.post("/api/enterprises", status_code=201)
def create_enterprise(data: CatalogInput):
    enterprise_id = uuid4().hex
    with database() as connection:
        connection.execute("INSERT INTO enterprises VALUES (?, ?)", (enterprise_id, data.name))
    return {"id": enterprise_id, "name": data.name, "room_count": 0}


@app.put("/api/enterprises/{enterprise_id}")
def update_enterprise(enterprise_id: str, data: CatalogInput):
    with database() as connection:
        row = connection.execute("UPDATE enterprises SET name = ? WHERE id = ?", (data.name, enterprise_id))
        if not row.rowcount:
            raise HTTPException(404, "Предприятие не найдено.")
    return get_enterprise(enterprise_id)


@app.delete("/api/enterprises/{enterprise_id}", status_code=204)
def delete_enterprise(enterprise_id: str):
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_enterprise(connection, enterprise_id)
        rooms = connection.execute("SELECT id FROM rooms WHERE enterprise_id = ?", (enterprise_id,)).fetchall()
        files = []
        for room in rooms:
            files.extend(remove_room_data(connection, room["id"]))
        connection.execute("DELETE FROM enterprises WHERE id = ?", (enterprise_id,))
    remove_room_files(files)
    return Response(status_code=204)


@app.post("/api/enterprises/{enterprise_id}/rooms", status_code=201)
def create_room(enterprise_id: str, data: CatalogInput):
    room_id = uuid4().hex
    with database() as connection:
        require_enterprise(connection, enterprise_id)
        connection.execute("INSERT INTO rooms VALUES (?, ?, ?)", (room_id, enterprise_id, data.name))
    return {"id": room_id, "name": data.name, "model": None}


@app.put("/api/rooms/{room_id}")
def update_room(room_id: str, data: CatalogInput):
    with database() as connection:
        row = connection.execute("UPDATE rooms SET name = ? WHERE id = ?", (data.name, room_id))
        if not row.rowcount:
            raise HTTPException(404, "Помещение не найдено.")
    return get_room_by_id(room_id)


@app.delete("/api/rooms/{room_id}", status_code=204)
def delete_room(room_id: str):
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_room(connection, room_id)
        files = remove_room_data(connection, room_id)
    remove_room_files(files)
    return Response(status_code=204)


@app.put("/api/room/model", status_code=201)
async def upload_default_model(
    request: Request,
    filename: Annotated[str, Query(min_length=1, max_length=255)],
):
    return await upload_model(DEFAULT_ROOM, request, filename)


@app.put("/api/rooms/{room_id}/model", status_code=201)
async def upload_model(
    room_id: str,
    request: Request,
    filename: Annotated[str, Query(min_length=1, max_length=255)],
):
    with database() as connection:
        require_room(connection, room_id)
    name = filename.replace("\\", "/").rsplit("/", 1)[-1].strip()
    if not name.lower().endswith(".glb"):
        raise HTTPException(422, "Выберите файл с расширением .glb.")

    version_id = uuid4().hex
    incoming = DATA / f"{version_id}.part"
    destination = DATA / f"{version_id}.glb"
    try:
        size = await store_request_body(request, incoming, MAX_MODEL_BYTES, "Файл превышает лимит загрузки Room3D.")
        try:
            await anyio.to_thread.run_sync(check_glb, incoming, size)
        except ValueError as error:
            raise HTTPException(422, str(error)) from error

        incoming.replace(destination)
        try:
            with database() as connection:
                require_room(connection, room_id)
                insert_room_model(connection, room_id, version_id, name, size)
                result = model_details(current_model(connection, room_id))
        except Exception:
            destination.unlink(missing_ok=True)
            raise
        return result
    finally:
        incoming.unlink(missing_ok=True)


PHOTO_FIELDS = "photo_sets.id, filename, size, photo_count, ab_m, ac_m, created_at, job_id, model_id, error"
PHOTO_BUILD_JOIN = "FROM photo_sets LEFT JOIN photo_builds ON photo_builds.photo_id = photo_sets.id"


def build_status(job_id: str):
    return read_json(work_dir(DATA, job_id) / "status.json")


def photo_details(room_id: str, row):
    result = dict(row)
    photo_url = f"/api/rooms/{room_id}/photo-sets/{result['id']}"
    job_id, model_id, error = (result.pop(key, None) for key in ("job_id", "model_id", "error"))
    build = None
    if job_id:
        folder = work_dir(DATA, job_id)
        status = build_status(job_id)
        state = status.get("state", "queued")
        if model_id:
            state = "completed"
        elif error:
            state = "failed"
        build = dict(
            state=state, error=error or status.get("error"),
            log_url=f"{photo_url}/build/log" if (folder / "pipeline.log").is_file() else None,
            candidate_url=f"{photo_url}/build/candidate" if state == "candidate" else None,
        )
    return {**result, "url": f"{photo_url}/file", "build_enabled": WALL_BUILDS, "build": build}


@app.get("/api/rooms/{room_id}/photo-sets")
def get_photo_sets(room_id: str):
    with database() as connection:
        require_room(connection, room_id)
        rows = connection.execute(
            f"SELECT {PHOTO_FIELDS} {PHOTO_BUILD_JOIN} WHERE room_id = ? ORDER BY photo_sets.rowid DESC", (room_id,)
        ).fetchall()
    return [photo_details(room_id, row) for row in rows]


@app.post("/api/rooms/{room_id}/photo-sets", status_code=201)
async def upload_photo_set(
    room_id: str,
    request: Request,
    filename: Annotated[str, Query(min_length=1, max_length=255)],
    ab_m: Annotated[FiniteFloat, Query(gt=0)],
    ac_m: Annotated[FiniteFloat, Query(gt=0)],
    request_id: UUID,
):
    name = filename.replace("\\", "/").rsplit("/", 1)[-1].strip()
    if not name.lower().endswith(".zip"):
        raise HTTPException(422, "Выберите архив с расширением .zip.")
    keys = (room_id, str(request_id))
    find_previous = f"SELECT {PHOTO_FIELDS} {PHOTO_BUILD_JOIN} WHERE room_id = ? AND request_id = ?"
    with database() as connection:
        require_room(connection, room_id)
        previous = connection.execute(find_previous, keys).fetchone()
        if previous is not None:
            return photo_details(room_id, previous)

    photo_id = uuid4().hex
    incoming = DATA / f"{photo_id}.part"
    destination = DATA / f"{photo_id}.zip"
    try:
        size = await store_request_body(
            request, incoming, MAX_ARCHIVE_BYTES, "Размер ZIP превышает лимит загрузки."
        )
        try:
            photo_count = await anyio.to_thread.run_sync(check_photo_archive, incoming)
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        created_at = datetime.now(timezone.utc).isoformat()
        job_id = uuid4().hex if WALL_BUILDS else None
        with database() as connection:
            connection.execute("BEGIN IMMEDIATE")
            require_room(connection, room_id)
            previous = connection.execute(find_previous, keys).fetchone()
            if previous is not None:
                return photo_details(room_id, previous)
            incoming.replace(destination)
            try:
                connection.execute(
                    "INSERT INTO photo_sets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (photo_id, *keys, name, size, photo_count, ab_m, ac_m, created_at),
                )
                if job_id:
                    connection.execute("INSERT INTO photo_builds (photo_id, job_id) VALUES (?, ?)", (photo_id, job_id))
                connection.commit()
            except Exception:
                destination.unlink(missing_ok=True)
                raise
        return photo_details(room_id, dict(
            id=photo_id, filename=name, size=size, photo_count=photo_count,
            ab_m=ab_m, ac_m=ac_m, created_at=created_at, job_id=job_id,
        ))
    finally:
        incoming.unlink(missing_ok=True)


@app.get("/api/rooms/{room_id}/photo-sets/{photo_id}/file")
def get_photo_set_file(room_id: str, photo_id: str):
    with database() as connection:
        row = connection.execute(
            "SELECT id, filename FROM photo_sets WHERE room_id = ? AND id = ?", (room_id, photo_id)
        ).fetchone()
    if row is None or not (path := DATA / f"{row['id']}.zip").is_file():
        raise HTTPException(404, "Архив не найден.")
    return FileResponse(path, filename=row["filename"], media_type="application/zip")


@app.post("/api/rooms/{room_id}/photo-sets/{photo_id}/build", status_code=202)
def request_photo_build(room_id: str, photo_id: str):
    if not WALL_BUILDS:
        raise HTTPException(503, "Обработка фотокомплектов отключена.")
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        photo = connection.execute(
            f"SELECT {PHOTO_FIELDS} {PHOTO_BUILD_JOIN} WHERE room_id = ? AND photo_sets.id = ?",
            (room_id, photo_id),
        ).fetchone()
        if photo is None:
            raise HTTPException(404, "Фотокомплект не найден.")
        details = photo_details(room_id, photo)
        if details["build"] and details["build"]["state"] not in {"failed", "candidate"}:
            return details
        job_id = uuid4().hex
        connection.execute(
            "INSERT INTO photo_builds (photo_id, job_id) VALUES (?, ?) ON CONFLICT(photo_id) "
            "DO UPDATE SET job_id = excluded.job_id, model_id = NULL, error = NULL", (photo_id, job_id)
        )
    return photo_details(room_id, {**dict(photo), "job_id": job_id, "model_id": None, "error": None})


@app.get("/api/rooms/{room_id}/photo-sets/{photo_id}/build/{artifact}")
def get_wall_build_artifact(room_id: str, photo_id: str, artifact: Literal["log", "candidate"]):
    with database() as connection:
        photo = connection.execute(
            f"SELECT {PHOTO_FIELDS} {PHOTO_BUILD_JOIN} WHERE room_id = ? AND photo_sets.id = ?",
            (room_id, photo_id),
        ).fetchone()
    if photo is not None and photo["job_id"]:
        folder = work_dir(DATA, photo["job_id"])
        if artifact == "log" and (path := folder / "pipeline.log").is_file():
            return FileResponse(path, media_type="text/plain; charset=utf-8", filename="pipeline.log")
        if artifact == "candidate" and read_json(folder / "status.json").get("state") == "candidate":
            if (path := folder / "model.glb").is_file():
                return FileResponse(path, filename="room_aligned_candidate.glb", media_type="model/gltf-binary")
    raise HTTPException(404, "Файл результата не найден.")


@app.get("/api/models/{model_id}/file")
def get_model_file(model_id: str):
    with database() as connection:
        row = connection.execute("SELECT id FROM models WHERE id = ?", (model_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "Версия модели не найдена.")
    path = DATA / f"{row['id']}.glb"
    if not path.is_file():
        raise HTTPException(404, "Файл модели не найден.")
    return FileResponse(path, media_type="model/gltf-binary")


@app.get("/api/models/{model_id}/preview")
def get_model_preview(model_id: str):
    with database() as connection:
        row = connection.execute("SELECT id FROM models WHERE id = ?", (model_id,)).fetchone()
    if row is None or not (path := DATA / f"{row['id']}.webp").is_file():
        raise HTTPException(404, "Предпросмотр модели не найден.")
    return FileResponse(path, media_type="image/webp")


def encode_model_preview(incoming: Path, converted: Path):
    with Image.open(incoming, formats=["PNG"]) as image:
        if not (0 < image.width <= 1280 and 0 < image.height <= 720):
            raise ValueError("Недопустимый размер предпросмотра модели.")
        image.convert("RGB").save(converted, "WEBP", quality=85)


@app.put("/api/models/{model_id}/preview", status_code=204)
async def upload_model_preview(model_id: str, request: Request):
    path = DATA / f"{model_id}.webp"
    with database() as connection:
        require_current_model(connection, model_id)
        if path.is_file():
            return Response(status_code=204)

    upload_id = uuid4().hex
    incoming = DATA / f"{upload_id}.preview.part"
    converted = DATA / f"{upload_id}.webp.part"
    try:
        await store_request_body(request, incoming, MAX_PREVIEW_BYTES, "Изображение предпросмотра слишком большое.")
        try:
            await anyio.to_thread.run_sync(encode_model_preview, incoming, converted)
        except (OSError, ValueError, Image.DecompressionBombError) as error:
            raise HTTPException(422, "Выберите читаемое изображение предпросмотра в формате PNG.") from error

        with database() as connection:
            connection.execute("BEGIN IMMEDIATE")
            require_current_model(connection, model_id)
            if not path.is_file():
                converted.replace(path)
        return Response(status_code=204)
    finally:
        incoming.unlink(missing_ok=True)
        converted.unlink(missing_ok=True)


@app.get("/api/models/{model_id}/points")
def get_points(model_id: str):
    with database() as connection:
        if not connection.execute("SELECT 1 FROM models WHERE id = ?", (model_id,)).fetchone():
            raise HTTPException(404, "Версия модели не найдена.")
        rows = connection.execute(
            "SELECT payload FROM points WHERE model_id = ? ORDER BY rowid", (model_id,)
        ).fetchall()
    return [point_payload(row) for row in rows]


@app.post("/api/models/{model_id}/points", status_code=201)
def create_point(model_id: str, point: PointInput):
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        previous = connection.execute(
            "SELECT payload FROM points WHERE model_id = ? AND request_id = ?",
            (model_id, str(point.request_id)),
        ).fetchone()
        if previous is not None:
            return point_payload(previous)
        require_current_model(connection, model_id)
        data = point.model_dump(mode="json", exclude={"request_id"})
        data["id"] = uuid4().hex
        connection.execute(
            "INSERT INTO points VALUES (?, ?, ?, ?)",
            (data["id"], model_id, str(point.request_id), json.dumps(data, ensure_ascii=False)),
        )
    return data


@app.put("/api/models/{model_id}/points/{point_id}")
def update_point(model_id: str, point_id: str, fields: PointFields):
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_current_model(connection, model_id)
        keys = (model_id, point_id)
        row = connection.execute(
            "SELECT payload FROM points WHERE model_id = ? AND id = ?", keys
        ).fetchone()
        if row is None:
            raise HTTPException(404, "Точка не найдена.")
        data = {**point_payload(row), **fields.model_dump(exclude_unset=True)}
        connection.execute(
            "UPDATE points SET payload = ? WHERE model_id = ? AND id = ?",
            (json.dumps(data, ensure_ascii=False), *keys),
        )
    return data


@app.delete("/api/models/{model_id}/points/{point_id}", status_code=204)
def delete_point(model_id: str, point_id: str):
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_current_model(connection, model_id)
        media_ids = [row[0] for row in connection.execute(
            "SELECT point_media.id FROM point_media JOIN points ON points.id = point_media.point_id "
            "WHERE points.model_id = ? AND points.id = ?", (model_id, point_id)
        )]
        row = connection.execute("DELETE FROM points WHERE model_id = ? AND id = ?", (model_id, point_id))
        if row.rowcount:
            remove_node_flows(connection, point_id)
    remove_room_files([(media_id, "media") for media_id in media_ids])
    return Response(status_code=204)


MEDIA_FIELDS = "id, filename, content_type, size, created_at"
MEDIA_LIMIT = 100 * 1024**2


def require_point(connection, model_id: str, point_id: str):
    if not connection.execute("SELECT 1 FROM points WHERE model_id = ? AND id = ?", (model_id, point_id)).fetchone():
        raise HTTPException(404, "Точка не найдена.")


def media_details(model_id, point_id, row):
    return {**dict(row), "url": f"/api/models/{model_id}/points/{point_id}/media/{row['id']}/file"}


def check_point_media(path: Path, filename: str) -> str:
    suffix = Path(filename).suffix.lower()
    image_types = {".jpg": ("JPEG", "image/jpeg"), ".jpeg": ("JPEG", "image/jpeg"),
                   ".png": ("PNG", "image/png"), ".webp": ("WEBP", "image/webp")}
    if suffix in image_types:
        expected, content_type = image_types[suffix]
        try:
            with Image.open(path) as photo:
                if photo.format != expected:
                    raise ValueError("Формат фотографии не соответствует расширению.")
                photo.verify()
            return content_type
        except (OSError, ValueError, Image.DecompressionBombError) as error:
            raise HTTPException(422, "Не удалось прочитать фотографию.") from error
    with path.open("rb") as video:
        header = video.read(4096)
    if suffix == ".mp4" and len(header) >= 12 and header[4:8] == b"ftyp":
        return "video/mp4"
    if suffix == ".webm" and header.startswith(b"\x1a\x45\xdf\xa3") and b"webm" in header:
        return "video/webm"
    raise HTTPException(422, "Выберите фотографию JPEG, PNG, WebP или видео MP4, WebM.")


@app.get("/api/models/{model_id}/points/{point_id}/media")
def list_point_media(model_id: str, point_id: str):
    with database() as connection:
        require_point(connection, model_id, point_id)
        rows = connection.execute(f"SELECT {MEDIA_FIELDS} FROM point_media WHERE point_id = ? ORDER BY rowid", (point_id,)).fetchall()
    return [media_details(model_id, point_id, row) for row in rows]


@app.post("/api/models/{model_id}/points/{point_id}/media", status_code=201)
async def upload_point_media(model_id: str, point_id: str, request: Request,
                             filename: Annotated[str, Query(min_length=1, max_length=255)], request_id: UUID):
    name = filename.replace("\\", "/").rsplit("/", 1)[-1].strip()
    keys = (point_id, str(request_id))
    find_previous = f"SELECT {MEDIA_FIELDS} FROM point_media WHERE point_id = ? AND request_id = ?"
    with database() as connection:
        require_current_model(connection, model_id)
        require_point(connection, model_id, point_id)
        previous = connection.execute(find_previous, keys).fetchone()
        if previous is not None:
            return media_details(model_id, point_id, previous)
    media_id = uuid4().hex
    incoming = DATA / f"{media_id}.part"
    destination = DATA / f"{media_id}.media"
    try:
        size = await store_request_body(request, incoming, MEDIA_LIMIT, "Размер файла превышает 100 МБ.")
        content_type = await anyio.to_thread.run_sync(check_point_media, incoming, name)
        created_at = datetime.now(timezone.utc).isoformat()
        with database() as connection:
            connection.execute("BEGIN IMMEDIATE")
            require_current_model(connection, model_id)
            require_point(connection, model_id, point_id)
            previous = connection.execute(find_previous, keys).fetchone()
            if previous is not None:
                return media_details(model_id, point_id, previous)
            incoming.replace(destination)
            try:
                connection.execute("INSERT INTO point_media VALUES (?, ?, ?, ?, ?, ?, ?)",
                                   (media_id, *keys, name, content_type, size, created_at))
                connection.commit()
            except Exception:
                destination.unlink(missing_ok=True)
                raise
        return media_details(model_id, point_id, dict(id=media_id, filename=name, content_type=content_type,
                                                       size=size, created_at=created_at))
    finally:
        incoming.unlink(missing_ok=True)


@app.get("/api/models/{model_id}/points/{point_id}/media/{media_id}/file")
def get_point_media_file(model_id: str, point_id: str, media_id: str):
    with database() as connection:
        require_point(connection, model_id, point_id)
        row = connection.execute("SELECT content_type FROM point_media WHERE point_id = ? AND id = ?", (point_id, media_id)).fetchone()
        if row is None:
            raise HTTPException(404, "Файл не найден.")
    path = DATA / f"{media_id}.media"
    if not path.is_file():
        raise HTTPException(404, "Файл не найден.")
    return FileResponse(path, media_type=row["content_type"], headers={"X-Content-Type-Options": "nosniff"})


@app.delete("/api/models/{model_id}/points/{point_id}/media/{media_id}", status_code=204)
def delete_point_media(model_id: str, point_id: str, media_id: str):
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_current_model(connection, model_id)
        require_point(connection, model_id, point_id)
        removed = connection.execute("DELETE FROM point_media WHERE point_id = ? AND id = ?", (point_id, media_id)).rowcount
    if removed:
        remove_room_files([(media_id, "media")])
    return Response(status_code=204)


def check_flow_endpoints(connection, scope: Scope, scope_id: str, flow: FlowInput):
    if flow.source_id == flow.target_id:
        raise HTTPException(422, "Выберите два разных узла.")
    ids = {node["id"] for node in diagram_nodes(connection, scope, scope_id)
           if node["node_type"] not in ANNOTATION_TYPES}
    if not valid_flow_nodes(ids, flow.source_id, flow.target_id):
        raise HTTPException(422, "Выберите узлы этой схемы.")


def require_flow_scope(connection, scope: Scope, scope_id: str):
    if scope == "models":
        require_current_model(connection, scope_id)
    else:
        require_enterprise(connection, scope_id)


def require_diagram(connection, scope: Scope, scope_id: str):
    if scope == "enterprises":
        require_enterprise(connection, scope_id)
    elif not connection.execute("SELECT 1 FROM models WHERE id = ?", (scope_id,)).fetchone():
        raise HTTPException(404, "Версия модели не найдена.")


@app.get("/api/{scope}/{scope_id}/diagram-nodes")
def get_diagram_nodes(scope: Scope, scope_id: str):
    with database() as connection:
        require_diagram(connection, scope, scope_id)
        return diagram_nodes(connection, scope, scope_id)


@app.get("/api/{scope}/{scope_id}/layout")
def get_diagram_layout(scope: Scope, scope_id: str):
    owner = OWNERS[scope]
    with database() as connection:
        require_diagram(connection, scope, scope_id)
        ids = {node["id"] for node in diagram_nodes(connection, scope, scope_id)}
        rows = connection.execute(
            f"SELECT node_id, x, y, width, height FROM diagram_positions WHERE {owner} = ?", (scope_id,)
        )
        return {row["node_id"]: {key: row[key] for key in ("x", "y", "width", "height") if row[key] is not None}
                for row in rows if row["node_id"] in ids}


@app.put("/api/{scope}/{scope_id}/layout", status_code=204)
def save_diagram_layout(scope: Scope, scope_id: str, data: DiagramLayoutInput):
    owner = OWNERS[scope]
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_flow_scope(connection, scope, scope_id)
        ids = {node["id"] for node in diagram_nodes(connection, scope, scope_id)}
        if not data.positions.keys() <= ids:
            raise HTTPException(422, "Выберите объекты этой схемы.")
        connection.executemany(
            f"INSERT INTO diagram_positions ({owner}, node_id, x, y, width, height) VALUES (?, ?, ?, ?, ?, ?) "
            f"ON CONFLICT ({owner}, node_id) DO NOTHING",
            [(scope_id, node_id, pos.x, pos.y, pos.width, pos.height) for node_id, pos in data.initial_positions.items() if node_id in ids],
        )
        connection.executemany(
            f"INSERT INTO diagram_positions ({owner}, node_id, x, y, width, height) VALUES (?, ?, ?, ?, ?, ?) "
            f"ON CONFLICT ({owner}, node_id) DO UPDATE SET x = excluded.x, y = excluded.y, "
            "width = COALESCE(excluded.width, diagram_positions.width), "
            "height = COALESCE(excluded.height, diagram_positions.height)",
            [(scope_id, node_id, pos.x, pos.y, pos.width, pos.height) for node_id, pos in data.positions.items()],
        )
    return Response(status_code=204)


@app.delete("/api/{scope}/{scope_id}/layout", status_code=204)
def reset_diagram_layout(scope: Scope, scope_id: str):
    owner = OWNERS[scope]
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_flow_scope(connection, scope, scope_id)
        connection.execute(f"DELETE FROM diagram_positions WHERE {owner} = ?", (scope_id,))
        connection.execute(f"DELETE FROM diagram_edge_routes WHERE {owner} = ?", (scope_id,))
    return Response(status_code=204)


def require_route_flow(connection, scope: Scope, scope_id: str, flow_id: str):
    flow = connection.execute("SELECT * FROM dfd_flows WHERE id = ?", (flow_id,)).fetchone()
    if flow is not None and flow[OWNERS[scope]] == scope_id:
        return
    if flow is not None and scope == "models" and flow["enterprise_id"]:
        room = connection.execute(
            "SELECT rooms.id, rooms.enterprise_id FROM room_models JOIN rooms ON rooms.id = room_models.room_id "
            "WHERE room_models.model_id = ?", (scope_id,)
        ).fetchone()
        if room is not None and room["enterprise_id"] == flow["enterprise_id"]:
            ids = {room["id"], *(node["id"] for node in diagram_nodes(connection, "models", scope_id))}
            if flow["source_id"] in ids or flow["target_id"] in ids:
                return
    raise HTTPException(404, "Связь этой схемы не найдена.")


def store_edge_route(connection, scope: Scope, scope_id: str, flow_id: str, points: list[DiagramPosition]):
    owner = OWNERS[scope]
    if not points:
        connection.execute(f"DELETE FROM diagram_edge_routes WHERE {owner} = ? AND flow_id = ?", (scope_id, flow_id))
        return
    connection.execute(
        f"INSERT INTO diagram_edge_routes ({owner}, flow_id, x, y, points_json) VALUES (?, ?, ?, ?, ?) "
        f"ON CONFLICT ({owner}, flow_id) DO UPDATE SET x = excluded.x, y = excluded.y, points_json = excluded.points_json",
        (scope_id, flow_id, points[0].x, points[0].y, json.dumps([point.model_dump() for point in points])),
    )


@app.get("/api/{scope}/{scope_id}/routes")
def get_diagram_routes(scope: Scope, scope_id: str):
    owner = OWNERS[scope]
    with database() as connection:
        require_diagram(connection, scope, scope_id)
        rows = connection.execute(f"SELECT flow_id, x, y, points_json FROM diagram_edge_routes WHERE {owner} = ?", (scope_id,))
        return {row["flow_id"]: {"x": row["x"], "y": row["y"], "points": json.loads(row["points_json"])
                if row["points_json"] else [{"x": row["x"], "y": row["y"]}]} for row in rows}


@app.put("/api/{scope}/{scope_id}/routes/{flow_id}", status_code=204)
def save_diagram_route(scope: Scope, scope_id: str, flow_id: str, route: DiagramRouteInput | DiagramPosition):
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_flow_scope(connection, scope, scope_id)
        require_route_flow(connection, scope, scope_id, flow_id)
        store_edge_route(connection, scope, scope_id, flow_id, route.points if isinstance(route, DiagramRouteInput) else [route])
    return Response(status_code=204)


@app.delete("/api/{scope}/{scope_id}/routes/{flow_id}", status_code=204)
def reset_diagram_route(scope: Scope, scope_id: str, flow_id: str):
    owner = OWNERS[scope]
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_flow_scope(connection, scope, scope_id)
        require_route_flow(connection, scope, scope_id, flow_id)
        connection.execute(f"DELETE FROM diagram_edge_routes WHERE {owner} = ? AND flow_id = ?", (scope_id, flow_id))
    return Response(status_code=204)


@app.get("/api/{scope}/{scope_id}/entities")
def get_entities(scope: Scope, scope_id: str):
    with database() as connection:
        require_diagram(connection, scope, scope_id)
        return entities(connection, scope, scope_id)


@app.post("/api/{scope}/{scope_id}/entities", status_code=201)
def create_entity(scope: Scope, scope_id: str, data: EntityInput):
    owner = OWNERS[scope]
    entity_id = uuid4().hex
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_flow_scope(connection, scope, scope_id)
        connection.execute(
            f"INSERT INTO dfd_entities (id, {owner}, title, node_type, metrics_json, timeline_json) VALUES (?, ?, ?, ?, ?, ?)",
            (entity_id, scope_id, data.title, data.node_type, data.metrics.model_dump_json(exclude_none=True),
             json.dumps([step.model_dump() for step in data.timeline])),
        )
    return {"id": entity_id, "origin": "entity", **data.model_dump()}


@app.put("/api/{scope}/{scope_id}/entities/{entity_id}")
def update_entity(scope: Scope, scope_id: str, entity_id: str, data: EntityInput):
    owner = OWNERS[scope]
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_flow_scope(connection, scope, scope_id)
        metrics = data.metrics.model_dump_json(exclude_none=True) if "metrics" in data.model_fields_set else None
        timeline = (json.dumps([step.model_dump() for step in data.timeline])
                    if "timeline" in data.model_fields_set or data.node_type != "timeline" else None)
        row = connection.execute(
            f"UPDATE dfd_entities SET title = ?, node_type = ?, metrics_json = COALESCE(?, metrics_json), "
            f"timeline_json = COALESCE(?, timeline_json) WHERE {owner} = ? AND id = ? RETURNING {ENTITY_FIELDS}",
            (data.title, data.node_type, metrics, timeline, scope_id, entity_id),
        ).fetchone()
        if row is None:
            raise HTTPException(404, "Сущность не найдена.")
        if data.node_type in ANNOTATION_TYPES and connection.execute(
            "SELECT 1 FROM dfd_flows WHERE source_id = ? OR target_id = ?", (entity_id, entity_id)
        ).fetchone():
            raise HTTPException(409, "Сначала переместите связи на другой блок.")
    return entity_payload(row)


@app.delete("/api/{scope}/{scope_id}/entities/{entity_id}", status_code=204)
def delete_entity(scope: Scope, scope_id: str, entity_id: str):
    owner = OWNERS[scope]
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_flow_scope(connection, scope, scope_id)
        row = connection.execute(f"DELETE FROM dfd_entities WHERE {owner} = ? AND id = ?", (scope_id, entity_id))
        if row.rowcount:
            remove_node_flows(connection, entity_id)
    return Response(status_code=204)


@app.get("/api/{scope}/{scope_id}/flows")
def get_flows(scope: Scope, scope_id: str):
    owner = OWNERS[scope]
    with database() as connection:
        require_diagram(connection, scope, scope_id)
        if scope == "enterprises":
            return enterprise_flows(connection, scope_id, diagram_nodes(connection, scope, scope_id))
        rows = connection.execute(
            f"SELECT {FLOW_FIELDS} FROM dfd_flows WHERE {owner} = ? ORDER BY rowid", (scope_id,)
        ).fetchall()
    return [flow_payload(row) for row in rows]


@app.post("/api/{scope}/{scope_id}/flows", status_code=201)
def create_flow(scope: Scope, scope_id: str, flow: FlowCreate):
    owner = OWNERS[scope]
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        previous = connection.execute(
            f"SELECT {FLOW_FIELDS} FROM dfd_flows WHERE {owner} = ? AND request_id = ?",
            (scope_id, str(flow.request_id)),
        ).fetchone()
        if previous is not None:
            return flow_payload(previous)
        require_flow_scope(connection, scope, scope_id)
        check_flow_endpoints(connection, scope, scope_id, flow)
        flow_id = uuid4().hex
        connection.execute(
            f"INSERT INTO dfd_flows (id, {owner}, request_id, source_id, target_id, kind, label, notation, metrics_json) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (flow_id, scope_id, str(flow.request_id), flow.source_id, flow.target_id, flow.kind, flow.label, flow.notation,
             json.dumps([metric.model_dump() for metric in flow.metrics])),
        )
        points = flow.waypoints if flow.waypoints is not None else ([flow.waypoint] if flow.waypoint is not None else [])
        if points:
            store_edge_route(connection, scope, scope_id, flow_id, points)
    return {"id": flow_id, **flow.model_dump(exclude={"request_id", "waypoint", "waypoints"})}


@app.put("/api/{scope}/{scope_id}/flows/{flow_id}")
def update_flow(scope: Scope, scope_id: str, flow_id: str, flow: FlowInput):
    owner = OWNERS[scope]
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_flow_scope(connection, scope, scope_id)
        check_flow_endpoints(connection, scope, scope_id, flow)
        metrics = json.dumps([metric.model_dump() for metric in flow.metrics]) if "metrics" in flow.model_fields_set else None
        row = connection.execute(
            f"UPDATE dfd_flows SET source_id = ?, target_id = ?, kind = ?, label = ?, "
            "notation = CASE WHEN ? OR kind <> ? THEN ? ELSE notation END, metrics_json = COALESCE(?, metrics_json) "
            f"WHERE {owner} = ? AND id = ? RETURNING {FLOW_FIELDS}",
            (flow.source_id, flow.target_id, flow.kind, flow.label, "notation" in flow.model_fields_set,
             flow.kind, flow.notation, metrics, scope_id, flow_id),
        ).fetchone()
        if row is None:
            raise HTTPException(404, "Связь не найдена.")
    return flow_payload(row)


@app.delete("/api/{scope}/{scope_id}/flows/{flow_id}", status_code=204)
def delete_flow(scope: Scope, scope_id: str, flow_id: str):
    owner = OWNERS[scope]
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_flow_scope(connection, scope, scope_id)
        connection.execute(f"DELETE FROM dfd_flows WHERE {owner} = ? AND id = ?", (scope_id, flow_id))
    return Response(status_code=204)


@app.get("/", include_in_schema=False)
def index():
    if not (DIST / "index.html").is_file():
        raise HTTPException(503, "Интерфейс не собран. Выполните npm run build.")
    return FileResponse(DIST / "index.html")


app.mount("/assets", StaticFiles(directory=DIST / "assets", check_dir=False), name="assets")
app.mount("/decoders", StaticFiles(directory=DIST / "decoders", check_dir=False), name="decoders")
