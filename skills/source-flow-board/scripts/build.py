"""Validate a source flow board and render its offline HTML."""
import argparse
from collections import defaultdict
import json
import os
from pathlib import Path, PureWindowsPath
import re
import sys
import tempfile

ASSETS = Path(__file__).resolve().parents[1] / "assets"
KINDS = {"start", "end", "call", "step", "decision", "link"}


def ensure(condition, message):
    if not condition:
        raise ValueError(message)


def required_text(obj, field, context):
    value = obj.get(field)
    ensure(isinstance(value, str) and value.strip(), f"{context}: missing {field}")
    return value


def index(items, context):
    ensure(isinstance(items, list) and items, f"{context}: expected a nonempty list")
    result = {}
    for item in items:
        ensure(isinstance(item, dict), f"{context}: expected an object")
        key = required_text(item, "id", context)
        ensure(re.fullmatch(r"[\w.-]+", key) and key not in result, f"{context}: invalid or duplicate id {key}")
        result[key] = item
    return result


def traverse(initial, adjacency):
    pending = list(initial)
    seen = set()
    while pending:
        item = pending.pop()
        if item not in seen:
            seen.add(item)
            pending.extend(adjacency[item])
    return seen


def check_source(node, context, root, files):
    source = node.get("source")
    if source is None:
        ensure(node["kind"] in {"start", "end", "link"}, f"{context}: missing source of executable step")
        return
    ensure(isinstance(source, dict), f"{context}: expected source object")
    name = required_text(source, "file", context)
    rel = Path(name)
    ensure(not PureWindowsPath(name).anchor and not rel.is_absolute(), f"{context}: source path must be relative")
    path = (root / rel).resolve()
    ensure(path.is_relative_to(root) and path.is_file(), f"{context}: source unavailable: {name}")
    if path not in files:
        raw = path.read_bytes()
        ensure(not raw.startswith(bytes.fromhex("e0a891e7d8f205ac")), f"{context}: encrypted view; use an authorized source mirror for line checks")
        files[path] = len(raw.split(b"\n")) - int(not raw or raw.endswith(b"\n"))
    line = source.get("line")
    ensure(type(line) is int and 1 <= line <= files[path], f"{context}: invalid source line {line} in {name}")
    return rel


def check_overview(overview, home, graphs, links, references):
    ensure(isinstance(overview, dict), "overview must be an object")
    required_text(overview, "title", "overview")
    layers = overview.get("layers")
    ensure(isinstance(layers, list) and layers, "overview requires layers")
    modules_count = 0
    used = set()
    for layer in layers:
        ensure(isinstance(layer, dict), "invalid overview layer")
        title = required_text(layer, "title", "layer")
        ensure(layer.get("layout", "standard") in ("standard", "compact", "separate"), f"{title}: invalid layer layout")
        modules = layer.get("modules")
        ensure(isinstance(modules, list) and modules, f"{title}: missing modules")
        for module in modules:
            ensure(isinstance(module, dict), f"{title}: invalid module")
            name = required_text(module, "title", title)
            required_text(module, "description", name)
            children = module.get("links", [])
            ensure(isinstance(children, list), f"{name}: invalid links")
            modules_count += 1
            for item in [module, *children]:
                ensure(isinstance(item, dict), f"{name}: invalid link")
                if item is not module:
                    required_text(item, "label", name)
                has_target, has_ref = "target" in item, "href" in item
                if item is module and not (has_target or has_ref):
                    continue
                ensure(has_target != has_ref, f"{name}: choose exactly one destination")
                if has_target:
                    dest = required_text(item, "target", name)
                    ensure(dest in graphs and dest != home, f"{name}: invalid graph {dest}")
                    links.add(dest)
                else:
                    href = required_text(item, "href", name).removeprefix("./")
                    alias, _, route = href.partition("#")
                    ensure(alias in references and route.strip(), f"{name}: unresolved reference {href}")
                    item["href"] = href
                    used.add(alias)
    ensure(set(references) == used, "unused reference HTML")
    return {"layers": len(layers), "modules": modules_count}


def reference_files(specs):
    files = {}
    for spec in specs:
        alias, sep, filename = spec.partition("=")
        ensure(sep and re.fullmatch(r"[\w. -]+\.html", alias, re.IGNORECASE)
               and alias not in files, "reference requires a unique HTML alias and file: NAME.html=FILE")
        path = Path(filename).resolve()
        ensure(path.suffix.lower() == ".html" and path.is_file(), f"reference file unavailable: {filename}")
        files[alias] = path
    return files


def validate(model, root, editor_root, references=()):
    ensure(isinstance(model, dict), "model must be an object")
    required_text(model, "title", "board")
    graphs = index(model.get("graphs"), "graphs")
    home = required_text(model, "root", "board")
    ensure(home in graphs, "unknown root")
    ensure(graphs[home].get("parent") is None, "root cannot have a directory parent")
    special_home = "overview" in model and graphs[home].get("nodes") == []
    nodes = {g: {} if special_home and g == home else index(graph.get("nodes"), g)
             for g, graph in graphs.items()}
    nav = defaultdict(set)
    files = {}
    counts = dict(graphs=len(graphs), nodes=0, calls=0, returns=0, sources=0)
    home_links = set()
    if "overview" in model:
        counts.update(check_overview(model["overview"], home, graphs, home_links, references))
    else:
        ensure(not references, "reference HTML requires an overview")
    for gid, graph in graphs.items():
        required_text(graph, "title", gid)
        # The directory tree and the execution graph are independent hierarchies.
        chain = {gid}
        parent = graph.get("parent")
        while parent is not None:
            ensure(isinstance(parent, str) and parent in graphs and parent not in chain, f"{gid}: invalid parent chain")
            chain.add(parent)
            parent = graphs[parent].get("parent")
        if special_home and gid == home:
            ensure(graph.get("edges") == [] and "entry" not in graph, "an overview page has no flow edges or entry")
            continue
        items = nodes[gid]
        entry = required_text(graph, "entry", gid)
        starts = [k for k, n in items.items() if n.get("kind") == "start"]
        ends = {k for k, n in items.items() if n.get("kind") == "end"}
        ensure(starts == [entry] and ends, f"{gid}: expected one entry and at least one exit")
        outgoing, reverse, forward = defaultdict(list), defaultdict(set), defaultdict(set)
        edges = graph.get("edges")
        ensure(isinstance(edges, list), f"{gid}: missing edges")
        for e in edges:
            ensure(isinstance(e, dict), f"{gid}: invalid edge")
            a, b = required_text(e, "from", gid), required_text(e, "to", gid)
            ensure(a in items and b in items and a not in ends and b != entry, f"{gid}: invalid edge {a} -> {b}")
            outgoing[a].append(e)
            forward[a].add(b)
            reverse[b].add(a)
        ensure(traverse([entry], forward) == items.keys(), f"{gid}: disconnected node from entry")
        for key, node in items.items():
            ctx = f"{gid}/{key}"
            kind = required_text(node, "kind", ctx)
            ensure(kind in KINDS, f"{ctx}: unknown kind {kind}")
            required_text(node, "label", ctx)
            target = node.get("target")
            if kind in {"call", "link"}:
                ensure(isinstance(target, str) and target in graphs, f"{ctx}: unknown target")
                nav[gid].add(target)
            else:
                ensure(target is None, f"{ctx}: unexpected target")
            if kind == "call":
                ensure(target != home or "overview" not in model, f"{ctx}: overview cannot be an inline call")
                expected = {k for k, n in nodes[target].items() if n.get("kind") == "end"}
                ports = [required_text(e, "exit", ctx) for e in outgoing[key]]
                ensure(set(ports) == expected and len(ports) == len(expected), f"{ctx}: connect each callee exit exactly once, expected {sorted(expected)}")
                counts["calls"] += 1
                counts["returns"] += len(ports)
            else:
                ensure(all("exit" not in e for e in outgoing[key]), f"{ctx}: exit on non-call edge")
            if kind == "decision":
                ensure(len(outgoing[key]) >= 2, f"{ctx}: decision needs branches")
                for edge in outgoing[key]:
                    required_text(edge, "label", ctx)
            relations = node.get("relations", [])
            ensure(isinstance(relations, list) and (not relations or kind in {"start", "end"}), f"{ctx}: invalid boundary relations")
            for relation in relations:
                ensure(isinstance(relation, dict), f"{ctx}: invalid relation")
                dest = required_text(relation, "graph", ctx)
                required_text(relation, "label", ctx)
                ensure(dest in graphs and ("node" not in relation or relation["node"] in nodes[dest]), f"{ctx}: unknown relation destination")
                nav[gid].add(dest)
            rel = check_source(node, ctx, root, files)
            if rel is not None:
                src = node["source"]
                uri = (editor_root / rel).as_uri().removeprefix("file:")
                # A local path contributes one slash; a UNC path keeps its two.
                if uri.startswith("///"):
                    uri = uri[2:]
                src["url"] = f"vscode://file{uri}:{src['line']}"
                counts["sources"] += 1
            counts["nodes"] += 1
        ensure(traverse(ends, reverse) == items.keys(), f"{gid}: path has no exit; mark actual terminal or wait boundary")
    if "overview" in model:
        nav[home] = home_links
    ensure(traverse([home], nav) == graphs.keys(), "graph not reachable from root by a board link, call or boundary relation")
    return counts


def render(model):
    template = (ASSETS / "board.html").read_text(encoding="utf-8-sig")
    engine = (ASSETS / "diagram.js").read_text(encoding="utf-8-sig")
    data = json.dumps(model, ensure_ascii=False).replace("<", r"\u003c")
    ensure(all(template.count(s) == 1 for s in ("/*__DIAGRAM_JS__*/", "__BOARD_DATA__")), "invalid HTML template slots")
    return template.replace("/*__DIAGRAM_JS__*/", engine).replace("__BOARD_DATA__", data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path, nargs="?")
    parser.add_argument("--root", type=Path, help="source tree, defaults to model directory")
    parser.add_argument("--editor-root", type=Path, help="original tree when verifying against a readable mirror")
    parser.add_argument("--require-overview", action="store_true", help="require a layered landing page for a new board")
    parser.add_argument("--full-scan", nargs=3, metavar=("INVENTORY", "SHA256", "COVERAGE"),
                        help="validate a whole-repository inventory and its coverage before rendering")
    parser.add_argument("--reference", action="append", default=[], metavar="NAME.html=FILE",
                        help="embed a trusted, standalone local HTML board used by overview links")
    parser.add_argument("--out", type=Path, help="write a self-contained .html; omit to validate only")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--format", choices=["json"])
    parser.add_argument("--ai-help", action="store_true")
    args = parser.parse_args()
    if args.ai_help:
        print(json.dumps({"usage": "build.py MODEL [--root SOURCE] [--editor-root ORIGINAL] [--require-overview] [--full-scan INVENTORY SHA256 COVERAGE] [--reference NAME.html=FILE] [--out BOARD.html] [--json]", "exit_codes": {"0": "success", "1": "invalid model or IO", "2": "invalid arguments"}}))
        return 0
    if not args.model:
        parser.error("model is required")
    try:
        root = (args.root or args.model.parent).resolve()
        model = json.loads(args.model.read_text(encoding="utf-8-sig"))
        ensure(isinstance(model, dict) and "referenceHTML" not in model, "referenceHTML is reserved for the builder")
        ensure(not (args.require_overview or args.full_scan) or "overview" in model, "missing layered overview")
        refs = reference_files(args.reference)
        result = validate(model, root, (args.editor_root or root).resolve(), refs)
        if args.full_scan:
            from check_coverage import audit
            inventory, digest, coverage = args.full_scan
            result["inventory"] = audit(Path(inventory), root, digest, model, Path(coverage))
        if args.out:
            out = args.out.resolve()
            ensure(out.suffix.lower() == ".html", "output requires .html suffix")
            ensure(out != args.model.resolve(), "output collides with input model")
            for g in model["graphs"]:
                for n in g["nodes"]:
                    if n.get("source"):
                        ensure((root / n["source"]["file"]).resolve() != out, "output collides with a source file")
            ensure(out not in refs.values(), "output collides with a reference board")
            if args.full_scan:
                ensure(out not in (Path(inventory).resolve(), Path(coverage).resolve()), "output collides with audit input")
            if refs:
                model["referenceHTML"] = {key: path.read_text(encoding="utf-8-sig") for key, path in refs.items()}
            content = render(model)
            tmp = None
            try:
                with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=out.parent, delete=False) as f:
                    tmp = Path(f.name)
                    f.write(content)
                os.replace(tmp, out)
            finally:
                if tmp:
                    tmp.unlink(missing_ok=True)
            result["output"] = str(out)
        response = {"ok": True, "data": result, "error": None}
    except (ValueError, OSError, TypeError) as e:
        response = {"ok": False, "data": None, "error": {"code": "BOARD_INVALID", "message": str(e)}}
    target = sys.stdout if response["ok"] else sys.stderr
    print(json.dumps(response, ensure_ascii=False), file=target)
    return int(not response["ok"])


if __name__ == "__main__":
    sys.exit(main())
