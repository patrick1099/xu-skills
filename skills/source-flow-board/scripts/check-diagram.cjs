"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");

class SvgElement {
  constructor(tag) {
    this.tag = tag;
    this.attrs = {};
    this.children = [];
  }

  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }

  append(...children) {
    this.children.push(...children);
  }

  replaceChildren(...children) {
    this.children = children;
  }

  addEventListener() {}
}

global.document = { createElementNS: (_namespace, tag) => new SvgElement(tag) };
global.window = {};
require("../assets/diagram.js");

function* descendants(node) {
  yield node;
  for (const child of node.children) yield* descendants(child);
}

function countItem(items, key) {
  items.set(key, (items.get(key) ?? 0) + 1);
}

function checkDiagram(graphs, model, graphId, expanded) {
  const expectedNodes = new Map();
  const expectedRoutes = new Map();
  const expectedKinds = new Map();
  const totals = { callSites: 0, returns: 0, connections: 0 };
  const svg = new SvgElement("svg");

  function addExpectedGraph(id, base) {
    const graph = graphs.get(id);
    const nodes = new Map(graph.nodes.map(node => [node.id, node]));
    for (const node of graph.nodes) {
      const key = base + "/" + node.id;
      if (node.kind === "call" && expanded.has(key)) {
        expectedKinds.set(key, "frame");
        totals.callSites++;
        addExpectedGraph(node.target, key);
      } else {
        expectedKinds.set(key, node.kind);
      }
      countItem(expectedNodes, key);
    }
    for (const edge of graph.edges) {
      let from = base + "/" + edge.from;
      let to = base + "/" + edge.to;
      if (expanded.has(from)) {
        from += "/" + edge.exit;
        totals.returns++;
      }
      if (expanded.has(to)) to += "/" + graphs.get(nodes.get(edge.to).target).entry;
      countItem(expectedRoutes, JSON.stringify([from, to]));
      totals.connections++;
    }
  }

  addExpectedGraph(graphId, graphId);
  window.drawFlow(svg, model, graphId, expanded, () => {});
  const viewBox = svg.attrs.viewBox.split(" ").map(Number);
  assert.ok(viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0, graphId + " has no valid viewBox");

  const displayedNodes = new Map();
  const displayedRoutes = new Map();
  const rectangles = new Map();
  const paths = [];

  for (const element of descendants(svg)) {
    const data = element.attrs;
    if (data["data-key"]) {
      const key = data["data-key"];
      countItem(displayedNodes, key);
      assert.equal(data["data-kind"], expectedKinds.get(key), key + " rendered with wrong shape");
      rectangles.set(key, readBounds(element));
    }
    if (data["data-from"]) {
      const key = JSON.stringify([data["data-from"], data["data-to"]]);
      countItem(displayedRoutes, key);
      paths.push(element);
    }
  }

  assert.deepEqual(displayedNodes, expectedNodes, graphId + " rendered duplicate or missing nodes");
  assert.deepEqual(displayedRoutes, expectedRoutes, graphId + " rendered wrong call-site endpoints");

  for (const path of paths) {
    const { d, "data-from": from, "data-to": to } = path.attrs;
    const points = d.match(/[ML][^ML]+/g).map(point => point.slice(1).trim().split(/\s+/).map(Number));
    assert.ok(points.length >= 2, "Expected routed path from " + from + " to " + to);
    for (const point of points) {
      assert.ok(point.length === 2 && point.every(Number.isFinite) &&
        point[0] >= 0 && point[1] >= 0 && point[0] <= viewBox[2] && point[1] <= viewBox[3],
      "Path escapes viewBox from " + from + " to " + to + ": " + point);
    }
    const head = rectangles.get(from);
    const tail = rectangles.get(to);
    const [startX, startY] = points[0];
    const [endX, endY] = points.at(-1);
    assert.ok(onShape(head, startX, startY, false), "Path " + from + " -> " + to + " does not leave the source shape");
    assert.ok(onShape(tail, endX, endY, true), "Path " + from + " -> " + to + " does not reach the target shape");
    for (const [key, rect] of rectangles) {
      if (from === key || to === key || from.startsWith(key + "/") || to.startsWith(key + "/")) continue;
      assert.ok(!points.slice(1).some((point, i) => crosses(rect, points[i], point)),
        "Path " + from + " -> " + to + " crosses unrelated node " + key);
    }
  }
  return totals;
}

function readBounds(element) {
  if (element.attrs["data-kind"] === "frame") {
    const { x, y, width, height } = element.children[0].attrs;
    return { left: +x, right: +x + +width, top: +y, bottom: +y + +height };
  }
  const [x, y] = element.attrs.transform.slice(10, -1).split(" ").map(Number);
  const shape = element.children.find(child => child.attrs.class === "flow-body");
  if (shape.tag === "circle") {
    const { cx, cy, r } = shape.attrs;
    return { left: x + +cx - +r, right: x + +cx + +r, top: y + +cy - +r, bottom: y + +cy + +r };
  }
  if (shape.tag === "polygon") {
    const corners = shape.attrs.points.split(" ").map(corner => corner.split(",").map(Number));
    return { left: x, right: x + Math.max(...corners.map(corner => corner[0])),
      top: y, bottom: y + Math.max(...corners.map(corner => corner[1])), diamond: true };
  }
  return { left: x, right: x + +shape.attrs.width, top: y, bottom: y + +shape.attrs.height };
}

function onShape(rect, x, y, entering) {
  const width = rect.right - rect.left;
  const offset = rect.diamond ? Math.abs(x - (rect.left + width / 2)) * (rect.bottom - rect.top) / width : 0;
  const expected = entering ? rect.top + offset : rect.bottom - offset;
  return x > rect.left && x < rect.right && Math.abs(y - expected) < 1e-6;
}

function crosses(rect, from, to) {
  const [x, y] = from;
  const [nextX, nextY] = to;
  assert.ok(x === nextX || y === nextY, "Expected an orthogonal path segment");
  if (x === nextX) {
    return x > rect.left && x < rect.right &&
      Math.max(y, nextY) > rect.top && Math.min(y, nextY) < rect.bottom && y !== nextY;
  }
  return y > rect.top && y < rect.bottom &&
    Math.max(x, nextX) > rect.left && Math.min(x, nextX) < rect.right;
}

function expansionPaths(graphs) {
  const memo = new Map();
  const active = new Set();
  function choose(graphId) {
    if (memo.has(graphId)) return memo.get(graphId);
    active.add(graphId);
    let path = [];
    for (const node of graphs.get(graphId).nodes) {
      if (node.kind !== "call") continue;
      const descendant = active.has(node.target) ? [] : choose(node.target);
      if (descendant.length + 1 > path.length) path = [node.id, ...descendant];
    }
    active.delete(graphId);
    memo.set(graphId, path);
    return path;
  }

  for (const graphId of graphs.keys()) choose(graphId);
  return memo;
}

function validateCallSites(graphs) {
  for (const graph of graphs.values()) {
    const ids = new Set(graph.nodes.map(node => node.id));
    const outgoing = new Map();
    for (const edge of graph.edges) {
      if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
      outgoing.get(edge.from).push(edge);
    }
    for (const node of graph.nodes) {
      if (node.kind !== "call") continue;
      const site = graph.id + "/" + node.id;
      const callee = graphs.get(node.target);
      assert.ok(callee, site + " calls unknown target " + JSON.stringify(node.target));
      const expected = new Set(callee.nodes.filter(item => item.kind === "end").map(item => item.id));
      assert.ok(expected.size > 0, site + " calls a flow without an exit");
      const counts = new Map();
      for (const edge of outgoing.get(node.id) ?? []) {
        assert.ok(ids.has(edge.to), site + " connects to unknown successor " + JSON.stringify(edge.to));
        assert.ok(expected.has(edge.exit), site + " has unknown exit " + JSON.stringify(edge.exit));
        countItem(counts, edge.exit);
      }
      for (const exit of expected) {
        assert.equal(counts.get(exit), 1, site + " must connect exit " + JSON.stringify(exit) + " exactly once");
      }
    }
  }
}

function verify(model) {
  const graphs = new Map(model.graphs.map(graph => [graph.id, graph]));
  assert.ok(graphs.has(model.root), "Unknown root");
  validateCallSites(graphs);
  const result = { graphs: graphs.size, callSites: 0, returns: 0, connections: 0, deepest: 0 };
  const paths = expansionPaths(graphs);
  for (const graph of graphs.values()) {
    if (model.overview && graph.id === model.root && graph.nodes.length === 0) continue;
    checkDiagram(graphs, model, graph.id, new Set());
    const immediate = graph.nodes.filter(node => node.kind === "call").map(node => graph.id + "/" + node.id);
    const totals = checkDiagram(graphs, model, graph.id, new Set(immediate));
    for (const name of Object.keys(totals)) result[name] += totals[name];
    let key = graph.id;
    const deepest = paths.get(graph.id).map(nodeId => {
      key += "/" + nodeId;
      return key;
    });
    if (deepest.length > 1) checkDiagram(graphs, model, graph.id, new Set(deepest));
    result.deepest = Math.max(result.deepest, deepest.length);
  }
  return result;
}

function regressionFixture() {
  const node = (id, kind, target) => ({ id, kind, label: id, target });
  const graph = (id, nodes, edges) => ({
    id,
    entry: "start",
    nodes: [node("start", "start"), ...nodes],
    edges: edges.map(([from, to, exit]) => ({ from, to, exit })),
  });
  const leaf = graph("leaf", [node("done", "end")], [["start", "done"]]);
  const inner = graph("inner", [node("call", "call", "leaf"), node("done", "end")], [
    ["start", "call"], ["call", "done", "done"],
  ]);
  const worker = graph("worker", [node("branch", "decision"), node("call", "call", "inner"),
    node("loop", "step"), node("approved", "end"), node("denied", "end")], [
    ["start", "branch"], ["branch", "call"], ["branch", "denied"], ["call", "loop", "done"],
    ["loop", "branch"], ["loop", "approved"],
  ]);
  const main = graph("main", [node("first", "call", "worker"), node("second", "call", "worker"),
    node("success", "end"), node("failed", "end")], [
    ["start", "first"], ["first", "second", "approved"], ["first", "failed", "denied"],
    ["second", "success", "approved"], ["second", "failed", "denied"],
  ]);
  const outer = graph("outer", [node("call", "call", "main"), node("done", "end")], [
    ["start", "call"], ["call", "done", "success"], ["call", "done", "failed"],
  ]);
  return { root: "outer", graphs: [outer, main, worker, inner, leaf] };
}

function checkBranchAlignment() {
  const graph = {
    id: "branch",
    entry: "begin",
    nodes: [
      { id: "begin", kind: "start", label: "Start press handling" },
      { id: "decide", kind: "decision", label: "Which key was pressed?" },
      { id: "left", kind: "step", label: "Handle user key" },
      { id: "right", kind: "step", label: "Handle report key" },
      { id: "join", kind: "step", label: "Clear key state" },
      { id: "end", kind: "end", label: "Done" },
    ],
    edges: [
      { from: "begin", to: "decide" },
      { from: "decide", to: "left", label: "User key" },
      { from: "decide", to: "right", label: "Report key" },
      { from: "left", to: "join" },
      { from: "right", to: "join" },
      { from: "join", to: "end" },
    ],
  };
  const svg = new SvgElement("svg");
  window.drawFlow(svg, { graphs: [graph] }, graph.id, new Set(), () => {});
  const elements = [...descendants(svg)];
  const bounds = id => readBounds(elements.find(item => item.attrs["data-key"] === graph.id + "/" + id));
  const x = id => {
    const rect = bounds(id);
    return (rect.left + rect.right) / 2;
  };
  const y = id => {
    const rect = bounds(id);
    return (rect.top + rect.bottom) / 2;
  };
  const route = (from, to) => elements.find(item =>
    item.attrs["data-from"] === graph.id + "/" + from && item.attrs["data-to"] === graph.id + "/" + to
  ).attrs.d.match(/[ML][^ML]+/g).map(point => point.slice(1).trim().split(/\s+/).map(Number));

  const axis = x("decide");
  for (const id of ["begin", "join", "end"]) assert.equal(x(id), axis, id + " must be centered on the main axis");
  assert.equal(x("left") + x("right"), 2 * axis, "Branches must be symmetric around the main axis");
  assert.equal(y("left"), y("right"), "Branches must occupy one row");
  for (const [from, to] of [["begin", "decide"], ["join", "end"]]) {
    const line = route(from, to);
    assert.equal(line.length, 2, from + " -> " + to + " should be a straight line");
    assert.ok(line.every(point => point[0] === axis));
  }
  const leftBranch = route("decide", "left");
  const rightBranch = route("decide", "right");
  for (const line of [leftBranch, rightBranch]) {
    assert.equal(line.length, 2, "An unobstructed decision branch should drop straight from its diamond port");
    assert.equal(line[0][0], line[1][0], "The decision branch ports must be vertically aligned");
  }
  assert.equal(leftBranch[0][0] + rightBranch[0][0], 2 * axis, "Decision ports must be symmetric");
  assert.equal(route("left", "join")[1][1], route("right", "join")[1][1], "Branches must share a merge");
}

function checkInvalidCalls() {
  const main = model => model.graphs.find(graph => graph.id === "main");
  const firstReturn = model => main(model).edges.find(edge => edge.from === "first");
  const cases = [
    [model => { main(model).edges.splice(main(model).edges.indexOf(firstReturn(model)), 1); },
      /main\/first must connect exit "approved" exactly once/],
    [model => { main(model).edges.push({ ...firstReturn(model) }); },
      /main\/first must connect exit "approved" exactly once/],
    [model => { firstReturn(model).exit = "missing"; },
      /main\/first has unknown exit "missing"/],
    [model => { firstReturn(model).to = "missing"; },
      /main\/first connects to unknown successor "missing"/],
    [model => { main(model).nodes.find(node => node.id === "first").target = "missing"; },
      /main\/first calls unknown target "missing"/],
  ];
  for (const [mutate, expected] of cases) {
    const model = regressionFixture();
    mutate(model);
    assert.throws(() => verify(model), expected);
  }
}

try {
  const args = process.argv.slice(2);
  if (args.length !== 1) {
    process.stderr.write("Usage: node check-diagram.cjs MODEL.json | --self-test\n");
    process.exitCode = 2;
  } else {
    const regression = args[0] === "--self-test";
    const model = regression ? regressionFixture() : JSON.parse(fs.readFileSync(args[0], "utf8").replace(/^\uFEFF/, ""));
    const result = verify(model);
    if (regression) {
      assert.equal(result.deepest, 4);
      checkBranchAlignment();
      checkInvalidCalls();
    }
    console.log(JSON.stringify(result));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
