#!/usr/bin/env python3
"""Todo Graph Backend — JSON-Store + REST API für den Todo-Planer.

Speichert Todos mit deps (Prerequisites), band, x/y, deadline, tags.
Deadline- und Tag-Vererbung: Kind erbt von Parent wenn nicht gesetzt.
"""

import json
import os
import uuid
from datetime import datetime
from http.server import HTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

DATA_FILE = os.path.join(os.path.dirname(__file__), "todo-graph-data.json")


def load_data():
    if os.path.exists(DATA_FILE):
        with open(DATA_FILE) as f:
            return json.load(f)
    return {"todos": [], "edges": []}


def save_data(data):
    with open(DATA_FILE, "w") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)


def effective_deadline(todo, data):
    """Deadline des Todos, sonst geerbt von nächster Prerequisite mit Deadline."""
    if todo.get("deadline"):
        return todo["deadline"]
    for dep_id in todo.get("deps", []):
        dep = next((t for t in data["todos"] if t["id"] == dep_id), None)
        if dep:
            d = effective_deadline(dep, data)
            if d:
                return d
    return None


def effective_tags(todo, data):
    """Tags des Todos, sonst geerbt von nächster Prerequisite mit Tags."""
    if todo.get("tags"):
        return todo["tags"]
    for dep_id in todo.get("deps", []):
        dep = next((t for t in data["todos"] if t["id"] == dep_id), None)
        if dep:
            t = effective_tags(dep, data)
            if t:
                return t
    return []


def kind_of(todo, data):
    has_deps = bool(todo.get("deps"))
    has_dependents = any(todo["id"] in t.get("deps", []) for t in data["todos"])
    if not has_deps and not has_dependents:
        return "single"
    if not has_deps:
        return "start"
    return "graph"


def enrich(todo, data):
    t = dict(todo)
    t["kind"] = kind_of(todo, data)
    t["effective_deadline"] = effective_deadline(todo, data)
    t["effective_tags"] = effective_tags(todo, data)
    t["unlocked"] = all(
        next((x for x in data["todos"] if x["id"] == d), {}).get("done", False)
        for d in todo.get("deps", [])
    )
    return t


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send(200, {})

    def do_GET(self):
        path = urlparse(self.path).path
        data = load_data()
        if path == "/api/todos":
            self._send(200, [enrich(t, data) for t in data["todos"]])
        elif path == "/api/todos/graph":
            # Graph-Struktur: nodes + edges + bands
            nodes = [enrich(t, data) for t in data["todos"]]
            edges = [
                {"from": d, "to": t["id"]}
                for t in data["todos"]
                for d in t.get("deps", [])
            ]
            bands = {}
            for t in data["todos"]:
                if t.get("band"):
                    bands.setdefault(t["band"], []).append(t["id"])
            self._send(200, {"nodes": nodes, "edges": edges, "bands": bands})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        path = urlparse(self.path).path
        length = int(self.headers.get("Content-Length", 0))
        body = json.loads(self.rfile.read(length) or b"{}")
        data = load_data()
        if path == "/api/todos":
            todo = {
                "id": body.get("id") or uuid.uuid4().hex[:8],
                "title": body.get("title", "Neues Todo"),
                "done": False,
                "deps": body.get("deps", []),
                "band": body.get("band"),
                "section": body.get("section"),
                "x": body.get("x", 20),
                "y": body.get("y", 40),
                "deadline": body.get("deadline"),
                "tags": body.get("tags", []),
                "activity": body.get("activity"),
                "notes": body.get("notes", ""),
                "created_at": datetime.now().isoformat(),
            }
            data["todos"].append(todo)
            save_data(data)
            self._send(201, enrich(todo, data))
        elif path == "/api/todos/bulk":
            # Serie: { title: "Übung {n}", from: 1, to: 6, band, section, deadline, tags }
            created = []
            title_tpl = body.get("title", "Todo {n}")
            frm = int(body.get("from", 1))
            to = int(body.get("to", frm))
            step = int(body.get("step", 1))
            band = body.get("band")
            section = body.get("section")
            x0 = int(body.get("x", 20))
            y0 = int(body.get("y", 40))
            gap_x = int(body.get("gap_x", 220))
            gap_y = int(body.get("gap_y", 90))
            cols = int(body.get("cols", 1))  # 1 = horizontal (links→rechts), >1 = Raster
            for i, n in enumerate(range(frm, to + 1, step)):
                col = i % cols
                row = i // cols
                todo = {
                    "id": uuid.uuid4().hex[:8],
                    "title": title_tpl.replace("{n}", str(n)),
                    "done": False,
                    "deps": [],
                    "band": band,
                    "section": section,
                    "x": x0 + col * gap_x,
                    "y": y0 + row * gap_y,
                    "deadline": body.get("deadline"),
                    "tags": body.get("tags", []),
                    "created_at": datetime.now().isoformat(),
                }
                data["todos"].append(todo)
                created.append(todo)
            save_data(data)
            self._send(201, [enrich(t, data) for t in created])
        else:
            self._send(404, {"error": "not found"})

    def do_PATCH(self):
        path = urlparse(self.path).path
        if path.startswith("/api/todos/"):
            tid = path.split("/")[-1]
            length = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(length) or b"{}")
            data = load_data()
            todo = next((t for t in data["todos"] if t["id"] == tid), None)
            if not todo:
                self._send(404, {"error": "todo not found"})
                return
            for k in ("title", "done", "deps", "band", "section", "x", "y", "deadline", "tags", "activity", "notes"):
                if k in body:
                    todo[k] = body[k]
            todo["updated_at"] = datetime.now().isoformat()
            save_data(data)
            self._send(200, enrich(todo, data))
        else:
            self._send(404, {"error": "not found"})

    def do_DELETE(self):
        path = urlparse(self.path).path
        if path.startswith("/api/todos/"):
            tid = path.split("/")[-1]
            data = load_data()
            data["todos"] = [t for t in data["todos"] if t["id"] != tid]
            # auch deps aufräumen
            for t in data["todos"]:
                t["deps"] = [d for d in t.get("deps", []) if d != tid]
            save_data(data)
            self._send(200, {"deleted": tid})
        else:
            self._send(404, {"error": "not found"})

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8900"))
    print(f"Todo Graph API auf http://localhost:{port}")
    HTTPServer(("0.0.0.0", port), Handler).serve_forever()
