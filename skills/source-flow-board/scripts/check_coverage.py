"""Validate a frozen repository inventory and trace it to a flow-board model."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path, PureWindowsPath
import sys

def require(condition, message):
    if not condition:
        raise ValueError(message)

def load(path):
    data = path.read_bytes()
    return json.loads(data.decode("utf-8-sig")), hashlib.sha256(data).hexdigest()

def text_field(item, key, context):
    value = item.get(key)
    require(isinstance(value, str) and value.strip(), f"{context}: missing {key}")
    return value

def by_id(obj, field):
    rows = obj.get(field) if isinstance(obj, dict) else None
    require(isinstance(rows, list) and rows, f"expected nonempty {field}")
    result = {}
    for row in rows:
        require(isinstance(row, dict), f"{field}: invalid row")
        key = text_field(row, "id", field)
        require(key not in result, f"{field}: duplicate {key}")
        result[key] = row
    return result

def verify_sources(entries, root):
    line_counts = {}
    for key, row in entries.items():
        for field in ("module", "responsibility", "entry", "trigger"):
            text_field(row, field, key)
        sources = row.get("sources")
        require(isinstance(sources, list) and sources, f"{key}: missing sources")
        for src in sources:
            require(isinstance(src, dict), f"{key}: expected source object")
            name = text_field(src, "file", key)
            require(not PureWindowsPath(name).anchor and not Path(name).is_absolute(), f"{key}: use a relative source path")
            path = (root / name).resolve()
            require(path.is_relative_to(root) and path.is_file(), f"{key}: unknown source {name}")
            if path not in line_counts:
                data = path.read_bytes()
                require(not data.startswith(bytes.fromhex("e0a891e7d8f205ac")), f"{key}: use an authorized readable source root")
                line_counts[path] = len(data.split(b"\n")) - int(not data or data.endswith(b"\n"))
            line = src.get("line")
            require(type(line) is int and 1 <= line <= line_counts[path], f"{key}: invalid location {name}:{line}")
    return len(line_counts)

def verify_coverage(entries, model, mapping):
    graphs = by_id(model, "graphs")
    nodes = {gid: {n["id"] for n in g["nodes"]} for gid, g in graphs.items()}
    items = by_id(mapping, "items")
    missing, extra = entries.keys() - items.keys(), items.keys() - entries.keys()
    require(not missing and not extra, f"coverage IDs differ: missing={sorted(missing)}, extra={sorted(extra)}")
    counts = Counter()
    for key, item in items.items():
        status = text_field(item, "status", key)
        require(status in ("covered", "partial", "unmapped"), f"{key}: unknown status {status}")
        if status != "unmapped":
            graph = text_field(item, "graph", key)
            require(graph in graphs and nodes[graph], f"{key}: target must be a flow graph")
            if "node" in item:
                node = text_field(item, "node", key)
                require(node in nodes[graph], f"{key}: unknown node {graph}/{node}")
        else:
            require(not item.get("graph") and not item.get("node"), f"{key}: unmapped item has a destination")
        if status != "covered":
            text_field(item, "note", key)
        counts[status] += 1
    return dict(counts)

def audit(scan, root, expected=None, model=None, coverage=None):
    inventory, digest = load(scan)
    if expected is not None:
        require(expected.lower() == digest, "scan changed since it was frozen")
    entries = by_id(inventory, "entries")
    result = {"sha256": digest, "entries": len(entries), "source_files": verify_sources(entries, root)}
    if model is not None:
        result["coverage"] = verify_coverage(entries, model, load(coverage)[0])
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scan", type=Path)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--sha256", help="expected pre-authoring scan digest")
    parser.add_argument("--model", type=Path)
    parser.add_argument("--coverage", type=Path)
    args = parser.parse_args()
    if bool(args.model) != bool(args.coverage) or (args.model and not args.sha256):
        parser.error("coverage validation requires --model, --coverage and the frozen --sha256")
    try:
        model = load(args.model)[0] if args.model else None
        result = audit(args.scan, args.root.resolve(), args.sha256, model, args.coverage)
        print(json.dumps({"ok": True, "data": result, "error": None}, ensure_ascii=False))
        return 0
    except (OSError, ValueError, TypeError, KeyError) as exc:
        print(json.dumps({"ok": False, "data": None, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1

if __name__ == "__main__":
    sys.exit(main())
