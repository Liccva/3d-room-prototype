import json
from typing import Literal


Scope = Literal["models", "enterprises"]
NodeType = Literal["process", "external", "store"]
FLOW_FIELDS = "id, source_id, target_id, kind, label"
ENTITY_FIELDS = "id, title, node_type"
OWNERS = {"models": "model_id", "enterprises": "enterprise_id"}
BOUNDARY_INPUT = "dfd-input"
BOUNDARY_OUTPUT = "dfd-output"

SCHEMA = """
CREATE TABLE IF NOT EXISTS room3d_migrations (name TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS dfd_entities (
    id TEXT PRIMARY KEY NOT NULL,
    model_id TEXT REFERENCES models (id) ON DELETE CASCADE,
    enterprise_id TEXT REFERENCES enterprises (id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    node_type TEXT NOT NULL CHECK (node_type IN ('process', 'external', 'store')),
    CHECK ((model_id IS NULL) <> (enterprise_id IS NULL))
);
CREATE TABLE IF NOT EXISTS dfd_flows (
    id TEXT PRIMARY KEY NOT NULL,
    model_id TEXT REFERENCES models (id) ON DELETE CASCADE,
    enterprise_id TEXT REFERENCES enterprises (id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('material', 'information')),
    label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 160),
    CHECK ((model_id IS NULL) <> (enterprise_id IS NULL)),
    CHECK (source_id <> target_id),
    UNIQUE (model_id, request_id),
    UNIQUE (enterprise_id, request_id)
);
CREATE INDEX IF NOT EXISTS dfd_flows_source ON dfd_flows (source_id);
CREATE INDEX IF NOT EXISTS dfd_flows_target ON dfd_flows (target_id);
CREATE INDEX IF NOT EXISTS dfd_entities_model ON dfd_entities (model_id);
CREATE INDEX IF NOT EXISTS dfd_entities_enterprise ON dfd_entities (enterprise_id);
"""


def migrate_flows(connection):
    if connection.execute("SELECT 1 FROM room3d_migrations WHERE name = 'dfd-flows'").fetchone():
        return
    connection.execute(
        "INSERT INTO dfd_flows (id, model_id, request_id, source_id, target_id, kind, label) "
        "SELECT id, model_id, request_id, source_id, target_id, kind, label FROM flows ORDER BY rowid"
    )
    connection.execute(
        "INSERT INTO dfd_flows (id, enterprise_id, request_id, source_id, target_id, kind, label) "
        "SELECT id, enterprise_id, request_id, source_id, target_id, kind, label FROM room_flows ORDER BY rowid"
    )
    connection.execute("INSERT INTO room3d_migrations VALUES ('dfd-flows')")


def point_payload(row):
    data = json.loads(row["payload"])
    data.setdefault("node_type", "process")
    return data


def entities(connection, scope: Scope, scope_id: str):
    owner = OWNERS[scope]
    return [
        {**dict(row), "origin": "entity"}
        for row in connection.execute(
            f"SELECT {ENTITY_FIELDS} FROM dfd_entities WHERE {owner} = ? ORDER BY rowid", (scope_id,)
        )
    ]


def point_nodes(connection, model_id, room_id=None, room_name=None):
    for row in connection.execute("SELECT payload FROM points WHERE model_id = ? ORDER BY rowid", (model_id,)):
        point = point_payload(row)
        yield {
            "id": point["id"], "title": point["title"], "number": point["number"],
            "node_type": point["node_type"], "origin": "point",
            "room_id": room_id, "room_name": room_name,
        }


def diagram_nodes(connection, scope: Scope, scope_id: str):
    if scope == "models":
        return [*entities(connection, scope, scope_id), *point_nodes(connection, scope_id)]
    rooms = connection.execute(
        """
        SELECT rooms.id, rooms.name, (
          SELECT room_models.model_id FROM room_models JOIN models ON models.id = room_models.model_id
          WHERE room_models.room_id = rooms.id ORDER BY models.rowid DESC LIMIT 1
        ) AS model_id
        FROM rooms WHERE rooms.enterprise_id = ? ORDER BY rooms.rowid
        """,
        (scope_id,),
    )
    result = []
    for room in rooms:
        result.append({"id": room["id"], "title": room["name"], "node_type": "room", "origin": "room"})
        if room["model_id"]:
            result.extend(point_nodes(connection, room["model_id"], room["id"], room["name"]))
    return [*result, *entities(connection, scope, scope_id)]


def remove_node_flows(connection, node_id: str):
    connection.execute("DELETE FROM dfd_flows WHERE source_id = ? OR target_id = ?", (node_id, node_id))


def valid_flow_nodes(ids: set[str], source: str, target: str) -> bool:
    if source == BOUNDARY_INPUT:
        return target in ids
    return source in ids and (target in ids or target == BOUNDARY_OUTPUT)
