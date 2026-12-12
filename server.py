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
from pydantic import BaseModel, Field, FiniteFloat, StringConstraints
from photo_archive import MAX_ARCHIVE_BYTES, check_photo_archive
from dfd import (
    ENTITY_FIELDS, FLOW_FIELDS, OWNERS, SCHEMA, NodeType, Scope, diagram_nodes,
    entities, migrate_flows, point_payload, remove_node_flows, valid_flow_nodes,
)


ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("ROOM3D_DATA_DIR", str(ROOT / "data"))).resolve()
DIST = Path(os.environ.get("ROOM3D_DIST_DIR", str(ROOT / "dist"))).resolve()
MAX_MODEL_BYTES = int(os.environ.get("ROOM3D_MAX_MODEL_BYTES", 1024**3))
MAX_METADATA_BYTES = 64 * 1024**2
DEFAULT_ENTERPRISE = "ugntu"
DEFAULT_ROOM = "factory"

Vector = tuple[FiniteFloat, FiniteFloat, FiniteFloat]
Identifier = Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]{1,48}$")]
logger = logging.getLogger(__name__)


class CameraPose(BaseModel):
    position: Vector
    target: Vector


class PointFields(BaseModel):
    number: Annotated[int, Field(gt=0, le=999999, strict=True)]
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    node_type: NodeType = "process"


class PointInput(PointFields):
    request_id: UUID
    position: Vector
    camera: CameraPose


class FlowInput(BaseModel):
    source_id: Identifier
    target_id: Identifier
    kind: Literal["material", "information"]
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]


class FlowCreate(FlowInput):
    request_id: UUID


class CatalogInput(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class EntityInput(BaseModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    node_type: NodeType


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
    yield


app = FastAPI(title="Room3D", lifespan=lifespan)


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
    return {
        "id": model_id,
        "filename": row["filename"],
        "size": row["size"],
        "created_at": row["created_at"],
        "url": f"/api/models/{model_id}/file",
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
    connection.execute(
        f"DELETE FROM dfd_flows WHERE source_id IN ({point_ids}) OR target_id IN ({point_ids})",
        (room_id, room_id),
    )
    remove_node_flows(connection, room_id)
    connection.execute(f"DELETE FROM points WHERE model_id IN ({room_models})", (room_id,))
    connection.execute(f"DELETE FROM models WHERE id IN ({room_models})", (room_id,))
    connection.execute("DELETE FROM photo_sets WHERE room_id = ?", (room_id,))
    connection.execute("DELETE FROM rooms WHERE id = ?", (room_id,))
    return [(model_id, suffix) for model_id in model_ids for suffix in ("glb", "webp")] + [
        (photo_id, "zip") for photo_id in photos
    ]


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
        details = [
            {**dict(room), "model": model_details(current_model(connection, room["id"]))}
            for room in rooms
        ]
    return {**dict(enterprise), "rooms": details}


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
                connection.execute(
                    "INSERT INTO models VALUES (?, ?, ?, ?)",
                    (version_id, name, size, datetime.now(timezone.utc).isoformat()),
                )
                connection.execute("INSERT INTO room_models VALUES (?, ?)", (version_id, room_id))
                result = model_details(current_model(connection, room_id))
        except Exception:
            destination.unlink(missing_ok=True)
            raise
        return result
    finally:
        incoming.unlink(missing_ok=True)


PHOTO_FIELDS = "id, filename, size, photo_count, ab_m, ac_m, created_at"


def photo_details(room_id: str, row):
    return {**dict(row), "url": f"/api/rooms/{room_id}/photo-sets/{row['id']}/file"}


@app.get("/api/rooms/{room_id}/photo-sets")
def get_photo_sets(room_id: str):
    with database() as connection:
        require_room(connection, room_id)
        rows = connection.execute(
            f"SELECT {PHOTO_FIELDS} FROM photo_sets WHERE room_id = ? ORDER BY rowid DESC", (room_id,)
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
    find_previous = f"SELECT {PHOTO_FIELDS} FROM photo_sets WHERE room_id = ? AND request_id = ?"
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
                connection.commit()
            except Exception:
                destination.unlink(missing_ok=True)
                raise
        return photo_details(room_id, dict(
            id=photo_id, filename=name, size=size, photo_count=photo_count,
            ab_m=ab_m, ac_m=ac_m, created_at=created_at,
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
        row = connection.execute("DELETE FROM points WHERE model_id = ? AND id = ?", (model_id, point_id))
        if row.rowcount:
            remove_node_flows(connection, point_id)
    return Response(status_code=204)


def check_flow_endpoints(connection, scope: Scope, scope_id: str, flow: FlowInput):
    if flow.source_id == flow.target_id:
        raise HTTPException(422, "Выберите два разных узла.")
    ids = {node["id"] for node in diagram_nodes(connection, scope, scope_id)}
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
            f"INSERT INTO dfd_entities (id, {owner}, title, node_type) VALUES (?, ?, ?, ?)",
            (entity_id, scope_id, data.title, data.node_type),
        )
    return {"id": entity_id, "origin": "entity", **data.model_dump()}


@app.put("/api/{scope}/{scope_id}/entities/{entity_id}")
def update_entity(scope: Scope, scope_id: str, entity_id: str, data: EntityInput):
    owner = OWNERS[scope]
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_flow_scope(connection, scope, scope_id)
        row = connection.execute(
            f"UPDATE dfd_entities SET title = ?, node_type = ? WHERE {owner} = ? AND id = ?",
            (data.title, data.node_type, scope_id, entity_id),
        )
        if not row.rowcount:
            raise HTTPException(404, "Сущность не найдена.")
    return {"id": entity_id, "origin": "entity", **data.model_dump()}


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
        rows = connection.execute(
            f"SELECT {FLOW_FIELDS} FROM dfd_flows WHERE {owner} = ? ORDER BY rowid", (scope_id,)
        ).fetchall()
        if scope == "enterprises":
            ids = {node["id"] for node in diagram_nodes(connection, scope, scope_id)}
            rows = [row for row in rows if valid_flow_nodes(ids, row["source_id"], row["target_id"])]
    return [dict(row) for row in rows]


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
            return dict(previous)
        require_flow_scope(connection, scope, scope_id)
        check_flow_endpoints(connection, scope, scope_id, flow)
        flow_id = uuid4().hex
        connection.execute(
            f"INSERT INTO dfd_flows (id, {owner}, request_id, source_id, target_id, kind, label) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (flow_id, scope_id, str(flow.request_id), flow.source_id, flow.target_id, flow.kind, flow.label),
        )
    return {"id": flow_id, **flow.model_dump(exclude={"request_id"})}


@app.put("/api/{scope}/{scope_id}/flows/{flow_id}")
def update_flow(scope: Scope, scope_id: str, flow_id: str, flow: FlowInput):
    owner = OWNERS[scope]
    with database() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_flow_scope(connection, scope, scope_id)
        check_flow_endpoints(connection, scope, scope_id, flow)
        row = connection.execute(
            f"UPDATE dfd_flows SET source_id = ?, target_id = ?, kind = ?, label = ? WHERE {owner} = ? AND id = ?",
            (flow.source_id, flow.target_id, flow.kind, flow.label, scope_id, flow_id),
        )
        if not row.rowcount:
            raise HTTPException(404, "Связь не найдена.")
    return {"id": flow_id, **flow.model_dump()}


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
