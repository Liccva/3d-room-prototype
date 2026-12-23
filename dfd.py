import json
from typing import Literal


Scope = Literal["models", "enterprises"]
PointNodeType = Literal["process", "external", "store", "supplier", "customer", "inventory", "production_control", "supermarket"]
NodeType = Literal[PointNodeType, "kaizen", "timeline"]
ANNOTATION_TYPES = {"kaizen", "timeline"}
FLOW_FIELDS = "id, source_id, target_id, kind, label, notation, metrics_json"
ENTITY_FIELDS = "id, title, node_type, metrics_json, timeline_json"
OWNERS = {"models": "model_id", "enterprises": "enterprise_id"}
BOUNDARY_INPUT = "dfd-input"
BOUNDARY_OUTPUT = "dfd-output"

ENTITY_COLUMNS = """
    id TEXT PRIMARY KEY NOT NULL,
    model_id TEXT REFERENCES models (id) ON DELETE CASCADE,
    enterprise_id TEXT REFERENCES enterprises (id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    node_type TEXT NOT NULL CHECK (node_type IN (
        'process', 'external', 'store', 'supplier', 'customer', 'inventory',
        'production_control', 'supermarket', 'kaizen', 'timeline'
    )),
    metrics_json TEXT NOT NULL DEFAULT '{}',
    timeline_json TEXT NOT NULL DEFAULT '[]',
    CHECK ((model_id IS NULL) <> (enterprise_id IS NULL))
"""

SCHEMA = """
CREATE TABLE IF NOT EXISTS room3d_migrations (name TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS dfd_entities (""" + ENTITY_COLUMNS + """);
CREATE TABLE IF NOT EXISTS dfd_flows (
    id TEXT PRIMARY KEY NOT NULL,
    model_id TEXT REFERENCES models (id) ON DELETE CASCADE,
    enterprise_id TEXT REFERENCES enterprises (id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('material', 'information')),
    label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 160),
    notation TEXT,
    metrics_json TEXT NOT NULL DEFAULT '[]',
    CHECK ((model_id IS NULL) <> (enterprise_id IS NULL)),
    CHECK (source_id <> target_id),
    UNIQUE (model_id, request_id),
    UNIQUE (enterprise_id, request_id)
);
CREATE INDEX IF NOT EXISTS dfd_flows_source ON dfd_flows (source_id);
CREATE INDEX IF NOT EXISTS dfd_flows_target ON dfd_flows (target_id);
CREATE INDEX IF NOT EXISTS dfd_entities_model ON dfd_entities (model_id);
CREATE INDEX IF NOT EXISTS dfd_entities_enterprise ON dfd_entities (enterprise_id);
CREATE TABLE IF NOT EXISTS diagram_positions (
    model_id TEXT REFERENCES models (id) ON DELETE CASCADE,
    enterprise_id TEXT REFERENCES enterprises (id) ON DELETE CASCADE,
    node_id TEXT NOT NULL,
    x REAL NOT NULL,
    y REAL NOT NULL,
    width REAL,
    height REAL,
    CHECK ((model_id IS NULL) <> (enterprise_id IS NULL)),
    UNIQUE (model_id, node_id),
    UNIQUE (enterprise_id, node_id)
);
CREATE INDEX IF NOT EXISTS diagram_positions_node ON diagram_positions (node_id);
CREATE TABLE IF NOT EXISTS diagram_edge_routes (
    model_id TEXT REFERENCES models (id) ON DELETE CASCADE,
    enterprise_id TEXT REFERENCES enterprises (id) ON DELETE CASCADE,
    flow_id TEXT NOT NULL REFERENCES dfd_flows (id) ON DELETE CASCADE,
    x REAL NOT NULL,
    y REAL NOT NULL,
    points_json TEXT,
    CHECK ((model_id IS NULL) <> (enterprise_id IS NULL)),
    UNIQUE (model_id, flow_id),
    UNIQUE (enterprise_id, flow_id)
);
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


def migrate_diagram_layout(connection):
    columns = {row[1] for row in connection.execute("PRAGMA table_info(diagram_positions)")}
    for column in ("width", "height"):
        if column not in columns:
            connection.execute(f"ALTER TABLE diagram_positions ADD COLUMN {column} REAL")
    route_columns = {row[1] for row in connection.execute("PRAGMA table_info(diagram_edge_routes)")}
    if "points_json" not in route_columns:
        connection.execute("ALTER TABLE diagram_edge_routes ADD COLUMN points_json TEXT")


def point_payload(row):
    data = json.loads(row["payload"])
    data.setdefault("node_type", "process")
    data.setdefault("metrics", {})
    data.setdefault("practices", [])
    return data


def migrate_vsm_entities(connection):
    columns = {row[1] for row in connection.execute("PRAGMA table_info(dfd_entities)")}
    if "timeline_json" not in columns:
        connection.execute(f"CREATE TABLE vsm_entities_new ({ENTITY_COLUMNS})")
        connection.execute("""
            INSERT INTO vsm_entities_new (id, model_id, enterprise_id, title, node_type)
            SELECT id, model_id, enterprise_id, title, node_type FROM dfd_entities
        """)
        connection.execute("DROP TABLE dfd_entities")
        connection.execute("ALTER TABLE vsm_entities_new RENAME TO dfd_entities")
        connection.execute("CREATE INDEX dfd_entities_model ON dfd_entities (model_id)")
        connection.execute("CREATE INDEX dfd_entities_enterprise ON dfd_entities (enterprise_id)")

    flow_columns = {row[1] for row in connection.execute("PRAGMA table_info(dfd_flows)")}
    if "notation" not in flow_columns:
        connection.execute("ALTER TABLE dfd_flows ADD COLUMN notation TEXT")
    if "metrics_json" not in flow_columns:
        connection.execute("ALTER TABLE dfd_flows ADD COLUMN metrics_json TEXT NOT NULL DEFAULT '[]'")


def flow_payload(row):
    flow = dict(row)
    flow["metrics"] = json.loads(flow.pop("metrics_json"))
    return flow


def entity_payload(row):
    entity = dict(row)
    entity["metrics"] = json.loads(entity.pop("metrics_json"))
    entity["timeline"] = json.loads(entity.pop("timeline_json"))
    entity["origin"] = "entity"
    return entity


def entities(connection, scope: Scope, scope_id: str):
    owner = OWNERS[scope]
    return [
        entity_payload(row)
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
            "metrics": point["metrics"],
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
            result.extend({**node, "room_id": room["id"], "room_name": room["name"]}
                          for node in entities(connection, "models", room["model_id"])
                          if node["node_type"] not in ANNOTATION_TYPES)
    return [*result, *entities(connection, scope, scope_id)]


def remove_node_flows(connection, node_id: str):
    connection.execute("DELETE FROM dfd_flows WHERE source_id = ? OR target_id = ?", (node_id, node_id))
    connection.execute("DELETE FROM diagram_positions WHERE node_id = ?", (node_id,))


def valid_flow_nodes(ids: set[str], source: str, target: str) -> bool:
    if source == BOUNDARY_INPUT:
        return target in ids
    return source in ids and (target in ids or target == BOUNDARY_OUTPUT)
