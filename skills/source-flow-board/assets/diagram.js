(() => {
  "use strict";

  const NS = "http://www.w3.org/2000/svg";
  const SIDE_GAP = 56;
  const TOP = 26;
  const FRAME_HEADER = 46;
  const FRAME_FOOTER = 30;
  const FRAME_PAD = 18;
  const ROW_GAP = 34;
  const ROUTE_GAP = 15;
  const PORT_INSET = 18;
  const TERMINAL_RADIUS = 8;
  const TERMINAL_LABEL_GAP = 20;

  function element(tag, attributes = {}, text) {
    const item = document.createElementNS(NS, tag);
    for (const [name, value] of Object.entries(attributes)) {
      item.setAttribute(name, value);
    }
    if (text !== undefined) item.textContent = text;
    return item;
  }

  function labelWeight(character) {
    return /[^\x00-\x7F]/u.test(character) ? 2 : 1;
  }

  function labelWidth(line, unit = 7.5) {
    return Array.from(line).reduce((width, character) => width + labelWeight(character) * unit, 0);
  }

  function splitLabel(text, limit = 30) {
    const lines = [];
    let line = "";
    let width = 0;
    for (const character of Array.from(text)) {
      const size = labelWeight(character);
      if (character === "\n" || width + size > limit) {
        lines.push(line);
        line = "";
        width = 0;
      }
      if (character === "\n") continue;
      line += character;
      width += size;
    }
    if (line || !lines.length) lines.push(line);
    return lines;
  }

  function rankGraph(graph) {
    const outgoing = new Map(graph.nodes.map(node => [node.id, []]));
    const indegree = new Map(graph.nodes.map(node => [node.id, 0]));
    const points = new Map(graph.nodes.map(node => [node.id, 0]));
    const feedback = new Set();
    const visiting = new Set();
    const visited = new Set();
    for (const edge of graph.edges) outgoing.get(edge.from).push(edge);

    function visit(id) {
      if (visited.has(id)) return;
      visiting.add(id);
      for (const edge of outgoing.get(id)) {
        if (visiting.has(edge.to)) feedback.add(edge);
        else visit(edge.to);
      }
      visiting.delete(id);
      visited.add(id);
    }

    if (graph.entry) visit(graph.entry);
    for (const node of graph.nodes) visit(node.id);
    for (const edge of graph.edges) {
      if (!feedback.has(edge)) indegree.set(edge.to, indegree.get(edge.to) + 1);
    }
    const queue = graph.nodes.filter(node => !indegree.get(node.id)).map(node => node.id);
    for (let index = 0; index < queue.length; index++) {
      const id = queue[index];
      for (const edge of outgoing.get(id)) {
        if (feedback.has(edge)) continue;
        points.set(edge.to, Math.max(points.get(edge.to), points.get(id) + 1));
        indegree.set(edge.to, indegree.get(edge.to) - 1);
        if (!indegree.get(edge.to)) queue.push(edge.to);
      }
    }
    return points;
  }

  function arrange(graphs, graphId, key, expanded, nodeScale, inline = false) {
    const graph = graphs.get(graphId);
    const levels = rankGraph(graph);
    const rows = [];
    const items = new Map();

    for (const node of graph.nodes) {
      const nodeKey = key + "/" + node.id;
      const terminal = node.kind === "start" || node.kind === "end";
      const lines = splitLabel(node.label, terminal ? 22 : 30);
      const terminalWidth = 2 * (TERMINAL_LABEL_GAP + 9 + nodeScale * Math.max(...lines.map(line => labelWidth(line))));
      const box = {
        node,
        key: nodeKey,
        lines,
        nodeScale,
        terminal,
        incoming: [],
        outgoing: [],
        column: 0,
        height: terminal ? Math.max(inline ? 30 : 38, lines.length * 18 + (inline ? 12 : 16))
          : node.kind === "decision" ? Math.max(inline ? 64 : 82, lines.length * 22 + 42)
            : Math.max(inline ? 38 : 52, lines.length * 20 + (inline ? 18 : 23)),
        width: terminal ? Math.max(190, terminalWidth)
          : node.kind === "decision" ? Math.max(286, nodeScale * Math.max(...lines.map(line => labelWidth(line))) * 1.8 + 55) : 230 * nodeScale + (node.target ? 30 : 0),
      };
      if (node.kind === "call" && expanded.has(nodeKey)) {
        box.child = arrange(graphs, node.target, nodeKey, expanded, nodeScale, true);
        const ends = box.child.graph.nodes.filter(item => item.kind === "end" &&
          graph.edges.some(edge => edge.from === node.id && edge.exit === item.id));
        box.ends = new Map(ends.map((end, index) => [end.id, index]));
        box.height = FRAME_HEADER + box.child.height + FRAME_FOOTER;
        box.width = Math.max(264, box.child.width + 2 * FRAME_PAD + ROUTE_GAP * ends.length);
      }
      const rowIndex = levels.get(node.id);
      rows[rowIndex] ??= { boxes: [], outgoing: [], incoming: [] };
      box.column = rows[rowIndex].boxes.length;
      box.rowIndex = rowIndex;
      rows[rowIndex].boxes.push(box);
      items.set(node.id, box);
    }

    const routes = graph.edges.map(edge => {
      const from = items.get(edge.from);
      const to = items.get(edge.to);
      const route = { edge, from, to };
      from.outgoing.push(route);
      to.incoming.push(route);
      rows[from.rowIndex].outgoing.push(route);
      rows[to.rowIndex].incoming.push(route);
      return route;
    });

    const leftRoutes = [];
    const rightRoutes = [];
    for (const route of routes) {
      if (route.to.rowIndex - route.from.rowIndex === 1) continue;
      const useLeft = route.from.column + route.to.column <
        (rows[route.from.rowIndex].boxes.length + rows[route.to.rowIndex].boxes.length) / 2 - 1;
      const gutter = useLeft ? leftRoutes : rightRoutes;
      gutter.push(route);
    }
    const leftSpace = 24 + leftRoutes.length * ROUTE_GAP;
    const rightSpace = 24 + rightRoutes.length * ROUTE_GAP;

    let width = 250;
    for (const row of rows) {
      row.width = row.boxes.reduce((sum, box) => sum + box.width, 0) + SIDE_GAP * (row.boxes.length - 1);
      row.height = Math.max(...row.boxes.map(box => box.height));
      width = Math.max(width, row.width);
    }
    for (const row of rows) {
      let x = leftSpace + (width - row.width) / 2;
      for (const box of row.boxes) {
        box.x = x;
        x += box.width + SIDE_GAP;
      }
    }

    let y = TOP + rows[0].incoming.filter(route => route.from.rowIndex >= route.to.rowIndex).length * ROUTE_GAP;
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index];
      for (const box of row.boxes) {
        box.y = y + (row.height - box.height) / 2;
        box.rowBottom = y + row.height;
      }
      const slots = routeSlots(row);
      slots.forEach((slot, index) => {
        for (const route of slot) route.outY = y + row.height + 13 + (index + 1) * ROUTE_GAP;
      });
      const arrivals = rows[index + 1]?.incoming.filter(route =>
        route.to.rowIndex - route.from.rowIndex !== 1) ?? [];
      const trackCount = slots.length + arrivals.length;
      const trackClearance = Math.min(2, Math.max(0, trackCount - 1)) * 10;
      y += row.height + (inline ? 16 : ROW_GAP) + trackClearance + ROUTE_GAP * trackCount;
      arrivals.forEach((route, index) => {
        route.inY = y - 14 - index * ROUTE_GAP;
      });
    }
    let firstArrival = 0;
    for (const route of rows[0].incoming) {
      if (route.from.rowIndex >= route.to.rowIndex) route.inY = TOP - 13 + firstArrival++ * ROUTE_GAP;
    }
    leftRoutes.forEach((route, index) => {
      route.gutterX = leftSpace - 12 - index * ROUTE_GAP;
    });
    rightRoutes.forEach((route, index) => {
      route.gutterX = leftSpace + width + 12 + index * ROUTE_GAP;
    });
    shortenForwardRoutes(routes, rows);
    assignRoutePorts(items, graphs);
    return { graph, items, routes, lastRow: rows.length - 1, width: leftSpace + width + rightSpace, height: y - 21 };
  }

  function shortenForwardRoutes(routes, rows) {
    const used = [];
    for (const route of routes) {
      const first = route.from.rowIndex;
      const last = route.to.rowIndex;
      if (last <= first + 1 || route.from.child || route.to.child) continue;
      const fromX = center(route.from);
      const toX = center(route.to);
      const obstacles = rows.slice(first + 1, last).flatMap(row => row.boxes);
      const tracks = [fromX, toX, (fromX + toX) / 2];
      for (const box of obstacles) tracks.push(box.x - ROUTE_GAP, box.x + box.width + ROUTE_GAP);
      const length = x => Math.abs(x - fromX) + Math.abs(x - toX);
      const candidates = tracks.filter(x =>
        length(x) < length(route.gutterX) &&
        obstacles.every(box => x <= box.x - ROUTE_GAP || x >= box.x + box.width + ROUTE_GAP) &&
        used.every(track => track.last <= first || track.first >= last || Math.abs(track.x - x) >= ROUTE_GAP));
      if (!candidates.length) continue;
      candidates.sort((a, b) => length(a) - length(b) || Math.abs(a - toX) - Math.abs(b - toX));
      route.gutterX = candidates[0];
      used.push({ first, last, x: route.gutterX });
    }
  }

  function center(box) {
    return box.x + box.width / 2;
  }

  function spreadPorts(box, routes, property, otherBox) {
    if (box.child || box.terminal || routes.length < 2) return;
    const preferred = route => route.gutterX ?? center(otherBox(route));
    const ordered = [...routes].sort((a, b) => preferred(a) - preferred(b));
    const middle = (ordered.length - 1) / 2;
    const spacing = Math.min(2 * ROUTE_GAP, (box.width / 2 - PORT_INSET) / middle);
    ordered.forEach((route, index) => {
      route[property] = center(box) + (index - middle) * spacing;
    });
  }

  function straightDecisionPort(route) {
    const { from, to } = route;
    if (route.gutterX !== undefined || to.child || to.incoming.length > 1) return;
    const target = center(to);
    const left = Math.max(from.x, to.x) + PORT_INSET;
    const right = Math.min(from.x + from.width, to.x + to.width) - PORT_INSET;
    if (left > right || (to.terminal && (target < left || target > right))) return;
    return Math.max(left, Math.min(target, right));
  }

  function assignRoutePorts(items, graphs) {
    for (const box of items.values()) {
      spreadPorts(box, box.incoming, "endX", route => route.from);
      if (box.node.kind === "call") {
        const exits = new Map(graphs.get(box.node.target).nodes.map(node => [node.id, node.label]));
        for (const route of box.outgoing) {
          const parallel = box.outgoing.filter(other => other.to === route.to);
          if (parallel.length > 1) {
            route.returnLabel = exits.get(route.edge.exit);
            route.parallelCount = parallel.length;
          }
        }
      }
      const outgoing = box.outgoing;
      if (box.node.kind === "decision" && outgoing.length) {
        const ports = outgoing.map(straightDecisionPort);
        const ordered = [...ports].sort((a, b) => a - b);
        if (ports.every(x => x !== undefined) &&
            ordered.every((x, index) => !index || x - ordered[index - 1] >= ROUTE_GAP)) {
          outgoing.forEach((route, index) => {
            route.startX = route.straightX = ports[index];
          });
          continue;
        }
      }
      spreadPorts(box, outgoing, "startX", route => route.to);
    }
  }

  function routeSlots(row) {
    const adjacent = row.outgoing.filter(route =>
      route.to.rowIndex === route.from.rowIndex + 1 && !route.from.child && !route.to.child);
    const paired = new Map();
    for (const route of adjacent) {
      if (paired.has(route)) continue;
      const mate = adjacent.find(other => {
        if (other === route || paired.has(other)) return false;
        if (route.from === other.from) {
          return (center(route.to) - center(route.from)) * (center(other.to) - center(route.from)) < 0;
        }
        if (route.to === other.to) {
          return (center(route.from) - center(route.to)) * (center(other.from) - center(route.to)) < 0;
        }
        return false;
      });
      if (mate) {
        paired.set(route, mate);
        paired.set(mate, route);
      }
    }
    const assigned = new Set();
    return row.outgoing.flatMap(route => {
      if (assigned.has(route)) return [];
      const mate = paired.get(route);
      if (mate) assigned.add(mate);
      return [mate ? [route, mate] : [route]];
    });
  }

  function world(box, dx, dy) {
    return { x: box.x + dx, y: box.y + dy };
  }

  function childOrigin(box, dx, dy) {
    return world(box, dx + FRAME_PAD, dy + FRAME_HEADER);
  }

  function anchor(box, dx, dy, edgeSide, x = center(box)) {
    const top = edgeSide === "top";
    const slope = box.node.kind === "decision" ? Math.abs(x - center(box)) * box.height / box.width : 0;
    const y = box.terminal
      ? box.height / 2 + (top ? -TERMINAL_RADIUS : TERMINAL_RADIUS)
      : top ? slope : box.height - slope;
    return { x: dx + x, y: dy + box.y + y };
  }

  function startOfEdge(box, exitId, dx, dy, x) {
    if (!box.child) return { key: box.key, points: [anchor(box, dx, dy, "bottom", x)] };
    const terminal = box.child.items.get(exitId);
    const origin = childOrigin(box, dx, dy);
    const point = anchor(terminal, origin.x, origin.y, "bottom");
    const bottom = dy + box.y + box.height;
    if (terminal.rowIndex === box.child.lastRow) {
      return { key: terminal.key, points: [point, { x: point.x, y: bottom }] };
    }
    const channelX = origin.x + box.child.width + ROUTE_GAP * box.ends.get(exitId);
    const bendY = origin.y + terminal.rowBottom + 11;
    return {
      key: terminal.key,
      points: [point, { x: point.x, y: bendY }, { x: channelX, y: bendY }, { x: channelX, y: bottom }],
    };
  }

  function endOfEdge(box, dx, dy, x) {
    if (!box.child) return { key: box.key, points: [anchor(box, dx, dy, "top", x)] };
    const origin = childOrigin(box, dx, dy);
    const terminal = box.child.items.get(box.child.graph.entry);
    const point = anchor(terminal, origin.x, origin.y, "top");
    const frame = world(box, dx, dy);
    const captionEnd = frame.x + 59 + labelWidth(box.lines[0]);
    if (point.x > captionEnd + 12) {
      return { key: terminal.key, points: [{ x: point.x, y: frame.y }, point] };
    }
    const entryX = Math.min(frame.x + box.width - FRAME_PAD, captionEnd + 12);
    const bendY = frame.y + FRAME_HEADER;
    return {
      key: terminal.key,
      points: [{ x: entryX, y: frame.y }, { x: entryX, y: bendY }, { x: point.x, y: bendY }, point],
    };
  }

  function simplifyPath(points) {
    const corners = [];
    for (const point of points) {
      const last = corners.at(-1);
      const prior = corners.at(-2);
      if (last && last.x === point.x && last.y === point.y) continue;
      if (prior && ((prior.x === last.x && last.x === point.x) || (prior.y === last.y && last.y === point.y))) {
        corners.pop();
      }
      corners.push(point);
    }
    return corners;
  }

  function drawRoute(route, dx, dy, width, layer) {
    const { edge, from, to } = route;
    const endX = route.endX ?? route.straightX;
    const source = startOfEdge(from, edge.exit, dx, dy, route.startX);
    const target = endOfEdge(to, dx, dy, endX);
    const start = source.points.at(-1);
    const end = target.points[0];
    const exitY = dy + route.outY;
    const entryY = route.gutterX === undefined ? exitY : dy + route.inY;
    const points = [...source.points, { x: start.x, y: exitY }];
    if (route.gutterX !== undefined) {
      const gutterX = dx + route.gutterX;
      points.push({ x: gutterX, y: exitY }, { x: gutterX, y: entryY });
    }
    points.push({ x: end.x, y: entryY }, ...target.points);
    const path = simplifyPath(points).map((point, index) => (index ? "L" : "M") + point.x + " " + point.y).join(" ");
    const link = element("path", {
      class: "flow-edge" + (route.from.child || route.to.child ? " flow-slot-wire" : "")
        + (route.from.child ? " flow-return-wire" : ""),
      d: path,
      "marker-end": "url(#flow-arrow)",
      "data-from": source.key,
      "data-to": target.key,
    });
    const label = edge.label || route.returnLabel;
    if (label) link.append(element("title", {}, label));
    layer.append(link);
    if (!label) return;
    const labelTrackX = route.gutterX === undefined ? end.x : dx + route.gutterX;
    let x = start.x + 12;
    let y = exitY - 5;
    let textAnchor = "start";
    if (!edge.label) {
      const left = endX !== undefined ? endX < center(to) : start.x < dx + center(from);
      const leg = endX !== undefined ? end : start;
      x = leg.x + (left ? -8 : 8);
      textAnchor = left ? "end" : "start";
      if (route.parallelCount === 2) y = (start.y + end.y) / 2;
      if (start.x !== end.x) y = endX !== undefined ? (entryY + end.y) / 2 : (start.y + exitY) / 2;
      const extent = labelWidth(label, 6);
      if (left ? x - extent < dx : x + extent > dx + width) return;
    } else if (route.straightX !== undefined) {
      const left = start.x < dx + center(from);
      x = start.x + (left ? -8 : 8);
      y = (start.y + end.y) / 2;
      textAnchor = left ? "end" : "start";
    } else if ((route.gutterX === undefined || from.node.kind === "decision") &&
        Math.abs(labelTrackX - start.x) >= 65) {
      x = (start.x + labelTrackX) / 2;
      textAnchor = "middle";
    }
    layer.append(element("text", {
      x, y, class: "flow-edge-label", "text-anchor": textAnchor,
    }, label));
  }

  function bindAction(group, graphId, box, action, onAction, accessibleName = box.node.label) {
    group.setAttribute("tabindex", "0");
    group.setAttribute("role", "button");
    group.setAttribute("aria-label", accessibleName);
    group.addEventListener("click", event => onAction(event, graphId, box.node, box.key, action));
    group.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onAction(event, graphId, box.node, box.key, action);
      }
    });
  }

  function drawNode(box, graphId, x, y, inside, layer, onAction) {
    const node = box.node;
    const group = element("g", {
      class: "flow-shape kind-" + node.kind,
      transform: "translate(" + x + " " + y + ")",
      "data-key": box.key,
      "data-kind": node.kind,
      "data-source": node.source ? "" : "none",
    });
    group.append(element("title", {}, node.label));
    if (box.terminal) {
      const axis = box.width / 2;
      group.append(element("rect", { class: "flow-hit", x: axis - TERMINAL_RADIUS - 5,
        width: axis + TERMINAL_RADIUS + 5, height: box.height }));
      group.append(element("circle", { class: "flow-body", cx: axis, cy: box.height / 2, r: TERMINAL_RADIUS }));
      if (node.kind === "end") {
        group.append(element("circle", { class: "flow-end-ring", cx: axis, cy: box.height / 2, r: 3.5 }));
      }
    } else if (node.kind === "decision") {
      const corners = [box.width / 2 + ",0", box.width + "," + box.height / 2,
        box.width / 2 + "," + box.height, "0," + box.height / 2];
      group.append(element("polygon", { class: "flow-body", points: corners.join(" ") }));
    } else {
      group.append(element("rect", { class: "flow-body", width: box.width, height: box.height, rx: 5 }));
    }
    const labelX = box.width / 2 + (box.terminal ? TERMINAL_LABEL_GAP : node.target ? -15 : 0);
    const text = element("text", {
      class: "flow-node-label",
      style: box.nodeScale > 1 ? "font-size:" + 15 * box.nodeScale + "px" : undefined,
      x: labelX,
      "text-anchor": box.terminal ? "start" : "middle",
      "dominant-baseline": "middle",
    });
    box.lines.forEach((line, index) => {
      text.append(element("tspan", {
        x: labelX,
        y: box.height / 2 + (index - (box.lines.length - 1) / 2) * 19,
      }, line));
    });
    group.append(text);
    if (node.target || node.source || node.detail || (box.terminal && !inside)) {
      if (node.target) {
        group.append(element("text", {
          x: box.width - 17, y: 17, class: "flow-action-mark", "text-anchor": "middle",
        }, "↗"));
        if (node.kind === "call") {
          group.append(element("text", {
            x: box.width - 17, y: 18, class: "flow-expand-mark", "text-anchor": "middle",
          }, "+"));
        }
      }
      bindAction(group, graphId, box, "node", onAction);
    }
    layer.append(group);
  }

  function drawDiagram(diagram, dx, dy, depth, layers, onAction) {
    for (const box of diagram.items.values()) {
      const { x, y } = world(box, dx, dy);
      if (!box.child) {
        drawNode(box, diagram.graph.id, x, y, depth > 0, layers.nodes, onAction);
        continue;
      }
      const frame = element("g", {
        "data-key": box.key,
        "data-kind": "frame",
        "data-frame": "true",
      });
      frame.append(element("rect", {
        class: "flow-frame",
        x, y, width: box.width, height: box.height, rx: 10,
      }));
      layers.frames.append(frame);
      const caption = element("g", {
        class: "flow-frame-label",
        transform: "translate(" + (x + 12) + " " + (y + 9) + ")",
        "data-collapse": box.key,
      });
      caption.append(element("title", {}, "收起 " + box.node.label));
      caption.append(element("rect", { width: 30, height: 28, rx: 5 }));
      caption.append(element("text", { x: 15, y: 15, "text-anchor": "middle" }, "−"));
      caption.append(element("text", { x: 42, y: 15, class: "flow-frame-name" }, box.lines[0]));
      bindAction(caption, diagram.graph.id, box, "collapse", onAction, "收起 " + box.node.label);
      layers.nodes.append(caption);
      const origin = childOrigin(box, dx, dy);
      drawDiagram(box.child, origin.x, origin.y, depth + 1, layers, onAction);
    }
    for (const route of diagram.routes) drawRoute(route, dx, dy, diagram.width, layers.edges);
  }

  const style = [
    '.flow-frame{fill:none;stroke:#4a887a;stroke-width:1.6}',
    '.flow-edge{fill:none;stroke:#58786f;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}',
    '.flow-arrow{fill:#58786f}',
    '.flow-slot-wire{stroke:#4a8a78;stroke-dasharray:5 3;stroke-width:1.6}',
    '.flow-return-wire{stroke:#986f42;stroke-width:1.4}',
    '.flow-edge-label{fill:#24433d;font:12px "Microsoft YaHei UI",system-ui,sans-serif;paint-order:stroke;stroke:#f8faf9;stroke-width:4;stroke-linejoin:round;pointer-events:none}',
    '.flow-body{fill:#f8fbfa;stroke:#54766e;stroke-width:1.5}',
    '.kind-call .flow-body,.kind-link .flow-body{fill:#edf5f2;stroke:#26796d}',
    '.kind-decision .flow-body{fill:#fdf3d8;stroke:#8c6425}',
    '.kind-start .flow-body,.flow-end-ring{fill:#214f45;stroke:#214f45}',
    '.kind-end .flow-body{fill:#f8faf9;stroke:#214f45;stroke-width:1.6}',
    '.flow-hit{fill:transparent}',
    '.flow-node-label,.flow-action-mark,.flow-expand-mark,.flow-frame-label text{font:15px "Microsoft YaHei UI",system-ui,sans-serif;fill:#24433d;pointer-events:none}',
    '.flow-action-mark,.flow-expand-mark{fill:#006358}',
    '.flow-expand-mark,.shift-held .kind-call .flow-action-mark{display:none}',
    '.shift-held .kind-call .flow-expand-mark{display:inline;font-size:18px;font-weight:700}',
    '.flow-shape[role=button],.flow-frame-label{cursor:pointer;outline:none}',
    '.flow-shape[role=button]:is(:hover,:focus-visible) .flow-body{fill:#d6eee7;stroke:#005950;stroke-width:2.5}',
    '.kind-decision[role=button]:is(:hover,:focus-visible) .flow-body{fill:#ffebbc;stroke:#7c571c}',
    '.ctrl-held .flow-shape[data-source=""]:hover .flow-body{fill:#e6efff;stroke:#385bad;stroke-width:2.4}',
    '.flow-frame-label text{dominant-baseline:middle;paint-order:stroke;stroke:#f8faf9;stroke-width:3;fill:#244e43}',
    '.flow-frame-label .flow-frame-name{font-size:16px;font-weight:700}',
    '.flow-frame-label rect{fill:#eef6f2;stroke:#a9cbc0}',
    '.flow-frame-label:is(:hover,:focus-visible) rect{fill:#d8ebe3;stroke:#367d6b}',
  ].join("\n");

  window.drawFlow = function drawFlow(svg, model, graphId, expanded, onAction) {
    const graphs = new Map(model.graphs.map(graph => [graph.id, graph]));
    const diagram = arrange(graphs, graphId, graphId, expanded, expanded.size ? 1.24 : 1);
    const layers = { frames: element("g"), edges: element("g"), nodes: element("g") };
    const defs = element("defs");
    const marker = element("marker", {
      id: "flow-arrow", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 6,
      markerHeight: 6, orient: "auto-start-reverse",
    });
    marker.append(element("path", { class: "flow-arrow", d: "M 0 0 L 10 5 L 0 10 z" }));
    defs.append(marker);
    drawDiagram(diagram, 0, 0, 0, layers, onAction);
    svg.replaceChildren(element("style", {}, style), defs, layers.frames, layers.edges, layers.nodes);
    svg.setAttribute("viewBox", "0 0 " + diagram.width + " " + diagram.height);
    svg.setAttribute("width", diagram.width);
    svg.setAttribute("height", diagram.height);
  };
})();
