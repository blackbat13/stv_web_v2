const fileInput = document.querySelector("#model-file");
const exampleSelect = document.querySelector("#example-select");
const generateButton = document.querySelector("#generate");
const verifyButton = document.querySelector("#verify");
const select = document.querySelector("#graph-select");
const layoutSelect = document.querySelector("#layout-select");
const layoutButton = document.querySelector("#layout");
const resetPositionsButton = document.querySelector("#reset-positions");
const fitButton = document.querySelector("#fit");
const exportFormat = document.querySelector("#export-format");
const exportButton = document.querySelector("#export-graph");
const resultBox = document.querySelector("#result");
const errorBox = document.querySelector("#error");
const warningsBox = document.querySelector("#checker-warnings");
const details = document.querySelector("#details");
const formulaInput = document.querySelector("#formula");
const checkerSelect = document.querySelector("#checker-select");
const algorithmSelect = document.querySelector("#algorithm");
const synchronousSelect = document.querySelector("#synchronous-model");
const synchronousFields = {
  tianji: ["horses"],
  castles: ["castle-sizes", "castle-life"],
  bridge: ["cards-available", "end-cards", "hand-north", "hand-east", "hand-south", "hand-west"],
};
const synchronousFormulas = {
  tianji: "<<TianJi>> F win", castles: "<<c0>> F defeated_2", bridge: "<<N>> F win",
};
const reduceOption = document.querySelector("#reduce");
const reductionVarsInput = document.querySelector("#reduction-vars");
const epsilonOption = document.querySelector("#epsilon");
const onTheFlyOption = document.querySelector("#on-the-fly");
const counterexampleOption = document.querySelector("#counterexample");
const naturalStrategyOption = document.querySelector("#natural-strategy");
const naturalStrategyButton = document.querySelector("#show-natural-strategy");
const counterexampleButton = document.querySelector("#show-counterexample");
const outputDialog = document.querySelector("#output-dialog");
const specificationEditor = CodeMirror.fromTextArea(document.querySelector("#specification"), {
  mode: "stv",
  lineNumbers: true,
  lineWrapping: false,
  maxHighlightLength: 2 * 1024 * 1024,
  inputStyle: "textarea"
});
specificationEditor.getInputField().setAttribute("aria-label", "Model specification");
specificationEditor.getInputField().setAttribute("aria-describedby", "editor-help");
const editorDialog = document.querySelector("#editor-dialog");
const openEditorButton = document.querySelector("#open-editor");
const modelSource = document.querySelector("#model-source");
const assumptionsButton = document.querySelector("#generate-assumptions");
const assumptionSelect = document.querySelector("#assumption-select");
const loadAssumptionButton = document.querySelector("#load-assumption");
const downloadAssumptionButton = document.querySelector("#download-assumption");
const MAX_SPECIFICATION_SIZE = 2 * 1024 * 1024;
const MAX_LOOP_ADJUSTMENT_NODES = 500;
const MAX_LOOP_ADJUSTMENT_EDGES = 1500;
const MAX_LOOP_INCIDENT_SAMPLES = 100;
const GROUP_GRAPH_NODES = 1000;
const GROUP_GRAPH_EDGES = 5000;
let sourceName = "";
let loadingSpecification = false;
let specificationChanged = false;
let graphs = [];
let generated = false;
let cy = null;
let adjustLoops = null;
let groupedGraph = null;
let layoutPositions = null;
let naturalStrategyText = "";
let counterexampleText = "";
let previousFormulaVariables = [];
let assumptionSpecifications = [];

function showError(message) {
  errorBox.textContent = message;
  errorBox.hidden = !message;
}

function setBusy(busy) {
  const hasSpecification = !!specificationEditor.getValue().trim();
  const synchronous = checkerSelect.value === "v1" && synchronousSelect.value;
  fileInput.disabled = busy || !!synchronous;
  exampleSelect.disabled = busy || !!synchronous || exampleSelect.options.length <= 1;
  openEditorButton.disabled = busy || !!synchronous;
  specificationEditor.setOption("readOnly", busy);
  formulaInput.disabled = busy || !!synchronous || !hasSpecification;
  generateButton.disabled = busy || (!synchronous && !hasSpecification);
  assumptionsButton.disabled = busy || !!synchronous || !hasSpecification || checkerSelect.value !== "v1";
  assumptionSelect.disabled = busy || !assumptionSpecifications.length;
  loadAssumptionButton.disabled = busy || !assumptionSpecifications.length;
  downloadAssumptionButton.disabled = busy || !assumptionSpecifications.length;
  verifyButton.disabled = busy || (!synchronous && (!hasSpecification || !formulaInput.value.trim()));
  checkerSelect.disabled = busy;
  synchronousSelect.disabled = busy;
  for (const fields of Object.values(synchronousFields)) {
    for (const id of fields) document.querySelector(`#${id}`).disabled = busy;
  }
  algorithmSelect.disabled = busy;
  reduceOption.disabled = busy;
  reductionVarsInput.disabled = busy || !reduceOption.checked;
  epsilonOption.disabled = busy;
  onTheFlyOption.disabled = busy || naturalStrategyOption.checked;
  counterexampleOption.disabled = busy;
  naturalStrategyOption.disabled = busy || onTheFlyOption.checked;
  select.disabled = busy || !graphs.length;
  layoutSelect.disabled = busy || !cy || !!groupedGraph;
  layoutButton.disabled = busy || !cy || !!groupedGraph;
  resetPositionsButton.disabled = busy || !cy || !layoutPositions || !!groupedGraph;
  fitButton.disabled = busy || !cy;
  exportFormat.disabled = busy || !cy;
  exportButton.disabled = busy || !cy;
  document.querySelector("#loading").hidden = !busy;
}

function clearVerification() {
  resultBox.hidden = true;
  document.querySelector("#verification-time").textContent = "—";
  document.querySelector("#verification-time-label").textContent = "Last verification run";
  naturalStrategyText = "";
  counterexampleText = "";
  naturalStrategyButton.hidden = true;
  counterexampleButton.hidden = true;
  warningsBox.hidden = true;
  warningsBox.textContent = "";
  if (outputDialog.open) outputDialog.close();
  for (const graph of graphs) {
    for (const edge of graph.edges) {
      if (edge.data.kind === "strategy") edge.data.kind = "normal";
    }
  }
  if (cy) cy.edges('[kind = "strategy"]').data("kind", "normal");
  if (groupedGraph) groupedGraph.refresh();
}

function reset(keepFormula = false) {
  clearVerification();
  document.querySelector("#generation-time").textContent = "—";
  graphs = [];
  generated = false;
  if (!keepFormula) formulaInput.value = "";
  if (cy) cy.destroy();
  cy = null;
  adjustLoops = null;
  groupedGraph = null;
  layoutPositions = null;
  select.replaceChildren(new Option("No model generated", ""));
  document.querySelector("#empty").hidden = false;
  document.querySelector("#canvas-hint").hidden = true;
  document.querySelector("#state-count").textContent = "—";
  document.querySelector("#transition-count").textContent = "—";
  document.querySelector("#agent-count").textContent = "—";
  document.querySelector("#graph-title").textContent = "Explore your model";
  document.querySelector("#graph-subtitle").textContent = "A clearer view of your system's state space.";
  document.querySelector("#breadcrumb").textContent = "OVERVIEW";
  details.textContent = "Select an element in the graph to see its details.";
  showError("");
  setBusy(false);
}

function formatRunTime(seconds) {
  return seconds > 0 && seconds < 0.001 ? "< 0.001 s" : `${seconds.toFixed(3)} s`;
}

function extractFormula(specification) {
  const match = specification.match(/^[ \t]*FORMULA[ \t]*:[ \t]*([\s\S]*?)(?=^[ \t]*Agent[ \t]+[^\r\n:]+[ \t]*:|(?![\s\S]))/m);
  return match ? match[1].trim() : "";
}

function requiresV1(specification) {
  return /^[ \t]*(?:SEMANTICS[ \t]*:|Group[ \t]+[^\r\n:]+[ \t]*:)/m.test(specification);
}

function updateCheckerDisplay() {
  const isV1 = checkerSelect.value === "v1";
  const synchronous = isV1 && synchronousSelect.value;
  document.querySelector("#checker-version").textContent = isV1 ? "STV v1" : "STV v2";
  document.querySelector("#v1-generation-options").hidden = !isV1;
  document.querySelector("#v1-verification-options").hidden = !isV1;
  document.querySelector("#v2-generation-options").hidden = isV1;
  document.querySelector("#v2-verification-options").hidden = isV1;
  document.querySelector("#specification-source").hidden = !!synchronous;
  document.querySelector("#synchronous-options").hidden = !synchronous;
  document.querySelector("#v1-specification-options").hidden = !!synchronous;
  for (const name of Object.keys(synchronousFields)) {
    document.querySelector(`#${name}-options`).hidden = synchronous !== name;
  }
  document.querySelector("#formula-help").textContent = synchronous
    ? "This model uses a fixed winning condition; the formula cannot be edited."
    : "Enter the expression without the FORMULA: prefix.";
  document.querySelector("#formula-intro").textContent = synchronous
    ? "The selected model's built-in winning condition is shown below."
    : "Edit the formula to check. Changes do not modify your specification file.";
}

function selectV1ForSpecification(text) {
  if (requiresV1(text)) {
    checkerSelect.value = "v1";
    updateCheckerDisplay();
  }
}

async function generateAssumptions() {
  const text = specificationEditor.getValue();
  if (!text.trim() || checkerSelect.value !== "v1") return;
  const specification = new Blob([text], { type: "text/plain;charset=utf-8" });
  if (specification.size > MAX_SPECIFICATION_SIZE) {
    showError("The specification must be no larger than 2 MB.");
    return;
  }
  showError("");
  setBusy(true);
  const body = new FormData();
  body.append("file", specification, "model.stv");
  body.append("checker", "v1");
  try {
    const response = await fetch("/api/assumptions", { method: "POST", body });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "The request failed.");
    if (!Array.isArray(data.specifications) || !data.specifications.length) {
      throw new Error("The checker did not produce any specifications.");
    }
    assumptionSpecifications = data.specifications;
    assumptionSelect.replaceChildren(...assumptionSpecifications.map((item, index) => new Option(item.name, String(index))));
    document.querySelector("#assumption-results").hidden = false;
  } catch (error) {
    showError(error.message || "Could not reach the server.");
  } finally {
    setBusy(false);
  }
}

function selectedAssumption() {
  return assumptionSpecifications[Number(assumptionSelect.value)];
}

function updateReductionVariables() {
  const expression = formulaInput.value.replace(/#[^\n]*/g, "")
    .replace(/^[\s\S]*?<\s*<[\s\S]*?>\s*>\s*(?:<\s*>|\[\s*\]|FG|GF|F|G)/, "");
  const variables = [...new Set(expression.match(/[A-Za-z_][A-Za-z_0-9]*/g) || [])];
  const extras = reductionVarsInput.value.split(/[\s,]+/).filter(name => name && !previousFormulaVariables.includes(name));
  reductionVarsInput.value = [...new Set([...variables, ...extras])].join(", ");
  previousFormulaVariables = variables;
}

function showOutput(title, text) {
  document.querySelector("#output-title").textContent = title;
  document.querySelector("#output-content").textContent = text;
  outputDialog.showModal();
}

function loopLabelMargins(direction) {
  return {
    "text-margin-x": 14 * Math.sin(direction),
    "text-margin-y": -14 * Math.cos(direction)
  };
}

function setupLoopAdjustment(instance, graph) {
  if (graph.nodes.length > MAX_LOOP_ADJUSTMENT_NODES || graph.edges.length > MAX_LOOP_ADJUSTMENT_EDGES) return null;

  const loops = new Map();
  for (const edge of graph.edges) {
    const { id, source, target } = edge.data;
    if (source === target) {
      if (!loops.has(source)) loops.set(source, { edges: [], incident: [] });
      loops.get(source).edges.push(id);
    }
  }
  if (!loops.size) return null;

  const affected = new Map();
  for (const id of loops.keys()) affected.set(id, new Set([id]));
  for (const edge of graph.edges) {
    const { id, source, target } = edge.data;
    if (source === target) continue;
    for (const [node, neighbor] of [[source, target], [target, source]]) {
      if (!loops.has(node)) continue;
      loops.get(node).incident.push({ id, source: node === source, neighbor });
      if (!affected.has(neighbor)) affected.set(neighbor, new Set());
      affected.get(neighbor).add(node);
    }
  }

  function adjust(ids = loops.keys()) {
    const updates = [];
    for (const id of ids) {
      const { edges, incident } = loops.get(id);
      const position = instance.getElementById(id).position();
      const angles = [];
      const sampleCount = Math.min(incident.length, MAX_LOOP_INCIDENT_SAMPLES);
      for (let i = 0; i < sampleCount; i++) {
        const index = sampleCount === 1 ? 0 : Math.floor(i * (incident.length - 1) / (sampleCount - 1));
        const item = incident[index];
        const edge = instance.getElementById(item.id);
        const endpoint = item.source ? edge.sourceEndpoint() : edge.targetEndpoint();
        let dx = endpoint && endpoint.x - position.x;
        let dy = endpoint && endpoint.y - position.y;
        if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) {
          const neighbor = instance.getElementById(item.neighbor).position();
          dx = neighbor.x - position.x;
          dy = neighbor.y - position.y;
        }
        if (Number.isFinite(dx) && Number.isFinite(dy) && (dx !== 0 || dy !== 0)) {
          angles.push((Math.atan2(dy, dx) + 2 * Math.PI) % (2 * Math.PI));
        }
      }
      if (!angles.length) continue;
      angles.sort((a, b) => a - b);
      let widest = -1;
      let direction = 0;
      for (let i = 0; i < angles.length; i++) {
        const next = i + 1 < angles.length ? angles[i + 1] : angles[0] + 2 * Math.PI;
        const gap = next - angles[i];
        if (gap > widest) {
          widest = gap;
          direction = angles[i] + gap / 2;
        }
      }
      // Cytoscape measures loop direction clockwise from up, rather than from the x-axis.
      const loopDirection = (direction + Math.PI / 2) % (2 * Math.PI);
      updates.push({
        edges,
        direction: `${loopDirection * 180 / Math.PI}deg`,
        labelMargins: loopLabelMargins(loopDirection),
        sweep: `${-Math.max(30, Math.min(90, widest * 0.8 * 180 / Math.PI))}deg`
      });
    }
    instance.batch(() => {
      for (const update of updates) {
        for (const id of update.edges) {
          instance.getElementById(id).style({
            "loop-direction": update.direction, "loop-sweep": update.sweep, ...update.labelMargins
          });
        }
      }
    });
  }

  const pending = new Set();
  let scheduled = false;
  instance.on("dragfree", "node", event => {
    const ids = affected.get(event.target.id());
    if (!ids) return;
    for (const id of ids) pending.add(id);
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      try {
        if (!instance.destroyed()) adjust(pending);
      } catch (error) {
        showError(`Could not adjust self-loops: ${error.message}`);
      } finally {
        pending.clear();
      }
    });
  });
  return adjust;
}

function runLayout(animate = false) {
  if (!cy) return Promise.resolve();
  const name = layoutSelect.value;
  const options = { name, fit: true, padding: 55, animate: name === "cose" && animate };
  if (name === "cose") {
    Object.assign(options, { randomize: true, nodeRepulsion: 4000, idealEdgeLength: 80, numIter: 1000 });
  } else if (name === "breadthfirst") {
    const roots = cy.collection();
    cy.elements().components().forEach(component => {
      const nodes = component.nodes();
      const candidates = nodes.roots();
      roots.merge(candidates.length ? candidates : nodes.first());
    });
    Object.assign(options, { directed: true, roots });
  }
  return new Promise((resolve, reject) => {
    const instance = cy;
    instance.layout({ ...options, stop: () => {
      try {
        if (instance === cy) {
          if (adjustLoops) {
            adjustLoops();
            instance.fit(undefined, 55);
          }
          layoutPositions = new Map(instance.nodes().map(node => {
            const { x, y } = node.position();
            return [node.id(), { x, y }];
          }));
        }
        resolve();
      } catch (error) {
        reject(error);
      }
    } }).run();
  });
}

function createGroupedModel(graph) {
  const nodes = graph.nodes;
  const indices = new Map(nodes.map((node, index) => [node.data.id, index]));
  let prefix = "__stv_group_";
  while (nodes.some(node => node.data.id.startsWith(prefix)) ||
         graph.edges.some(edge => edge.data.id && edge.data.id.startsWith(prefix))) prefix += "_";
  let capacity = 1;
  let side = 100;
  while (capacity < nodes.length) {
    capacity *= 16;
    side *= 4;
  }

  function snapshot(zoom, extent, previousSignature) {
    const groups = [];
    function visit(start, size, x, y, width, forceSplit) {
      if (start >= nodes.length) return;
      const end = Math.min(start + size, nodes.length);
      const visible = !extent || (x + width >= extent.x1 && x <= extent.x2 && y + width >= extent.y1 && y <= extent.y2);
      if (size > 1 && (forceSplit || (visible && width * zoom >= 180))) {
        const childSize = size / 16;
        const childWidth = width / 4;
        for (let i = 0; i < 16; i++) {
          visit(start + i * childSize, childSize, x + (i % 4) * childWidth, y + Math.floor(i / 4) * childWidth, childWidth, false);
        }
      } else {
        groups.push({ start, end, x: x + width / 2, y: y + width / 2 });
      }
    }
    visit(0, capacity, 0, 0, side, true);
    const signature = groups.map(group => `${group.start}-${group.end}`).join(",");
    if (signature === previousSignature) return { signature };
    const assignment = new Int32Array(nodes.length);
    const elements = [];
    for (let i = 0; i < groups.length; i++) {
      const group = groups[i];
      assignment.fill(i, group.start, group.end);
      if (group.end - group.start === 1) {
        group.id = nodes[group.start].data.id;
        elements.push({ data: nodes[group.start].data, position: { x: group.x, y: group.y }, grabbable: false });
      } else {
        group.id = `${prefix}node_${group.start}_${group.end}`;
        elements.push({ data: {
          id: group.id, label: `${group.end - group.start} states`, grouped: true,
          count: group.end - group.start,
          initial: nodes.slice(group.start, group.end).some(node => node.data.initial),
          internal: 0
        }, position: { x: group.x, y: group.y }, grabbable: false });
      }
    }
    const aggregated = new Map();
    for (const edge of graph.edges) {
      const source = groups[assignment[indices.get(edge.data.source)]];
      const target = groups[assignment[indices.get(edge.data.target)]];
      if (source === target && source.end - source.start > 1) {
        elements[assignment[indices.get(edge.data.source)]].data.internal++;
      } else {
        const key = `${source.start}:${target.start}:${edge.data.kind}`;
        let item = aggregated.get(key);
        if (!item) {
          item = { first: edge, individual: source.end - source.start === 1 && target.end - target.start === 1, data: {
            id: `${prefix}edge_${aggregated.size}`, source: source.id, target: target.id,
            kind: edge.data.kind, grouped: true, count: 0,
            sourceStart: source.start, sourceEnd: source.end,
            targetStart: target.start, targetEnd: target.end
          } };
          aggregated.set(key, item);
        }
        item.data.count++;
      }
    }
    for (const item of aggregated.values()) {
      elements.push(item.individual && item.data.count === 1 ? item.first : { data: item.data });
    }
    return { elements, signature };
  }
  function describeEdge(data, offset = 0) {
    const matches = [];
    let index = 0;
    for (const edge of graph.edges) {
      const source = indices.get(edge.data.source);
      const target = indices.get(edge.data.target);
      if (source >= data.sourceStart && source < data.sourceEnd &&
          target >= data.targetStart && target < data.targetEnd && edge.data.kind === data.kind) {
        if (index >= offset && matches.length < 30) matches.push(`${edge.data.source} → ${edge.data.target}: ${edge.data.label || "Unlabelled transition"}`);
        index++;
      }
    }
    return `${data.count} transitions\n${matches.join("\n")}${data.count > 30 ? `\nShowing ${offset + 1}–${offset + matches.length} of ${data.count}. Click again for more.` : ""}`;
  }
  return { snapshot, describeEdge };
}

function graphAsDot(graph) {
  const quote = value => `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r\n?|\n/g, "\\n")}"`;
  const lines = ["digraph model {"];
  for (const { data } of graph.nodes) {
    const attributes = [`label=${quote(data.label)}`, `tooltip=${quote(data.details)}`];
    if (data.initial) attributes.push('shape="box"', 'style="rounded,filled"', 'fillcolor="#dcf4e8"', 'color="#168459"');
    lines.push(`  ${quote(data.id)} [${attributes.join(", ")}];`);
  }
  for (const { data } of graph.edges) {
    const color = data.kind === "strategy" ? "#e35d55" : data.kind === "shared" ? "#648fc4" : "#a7b3c4";
    lines.push(`  ${quote(data.source)} -> ${quote(data.target)} [label=${quote(data.label || "")}, color="${color}"];`);
  }
  lines.push("}");
  return lines.join("\n") + "\n";
}

function exportGraph() {
  const graph = graphs.find(item => item.id === select.value);
  if (!cy || !graph) throw new Error("No model is available.");
  const format = exportFormat.value;
  let blob;
  if (format === "png") {
    blob = cy.png({ full: true, bg: "#ffffff", output: "blob" });
    if (!(blob instanceof Blob) || !blob.size) throw new Error("Could not render the PNG image.");
  } else if (format === "svg") {
    const renderer = cy.renderer();
    const usePaths = renderer.usePaths;
    let svg;
    try {
      const bounds = cy.elements().boundingBox();
      const context = new C2S(Math.ceil(bounds.w), Math.ceil(bounds.h));
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, Math.ceil(bounds.w), Math.ceil(bounds.h));
      context.translate(-bounds.x1, -bounds.y1);
      // The SVG canvas cannot render Cytoscape's cached Path2D objects.
      renderer.usePaths = () => false;
      renderer.drawElements(context, renderer.getCachedZSortedEles());
      svg = context.getSerializedSvg();
    } finally {
      renderer.usePaths = usePaths;
    }
    if (!svg || !svg.includes("<svg")) throw new Error("Could not render the SVG image.");
    blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  } else if (format === "dot") {
    blob = new Blob([graphAsDot(graph)], { type: "text/vnd.graphviz;charset=utf-8" });
  } else {
    throw new Error("Unsupported export format.");
  }
  const name = graph.kind === "global" ? "global-model" : `${graph.name}-local-model`;
  const filename = name.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^\.+/, "").slice(0, 100) || "model";
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = `${filename}.${format}`;
    link.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function displayGraph(animate = false) {
  const graph = graphs.find(item => item.id === select.value);
  if (!graph) return;
  layoutPositions = null;
  if (cy) {
    cy.destroy();
    cy = null;
    adjustLoops = null;
    groupedGraph = null;
  }
  const useGroups = graph.nodes.length > GROUP_GRAPH_NODES || graph.edges.length > GROUP_GRAPH_EDGES;
  let selectedGroupEdge = null;
  let selectedGroupOffset = 0;
  const title = graph.kind === "global" ? "Global model" : `${graph.name} · Local model`;
  document.querySelector("#graph-title").textContent = title;
  document.querySelector("#graph-subtitle").textContent = useGroups
    ? "Large model: zoom in to separate grouped states. Internal transitions are counted on each group."
    : graph.kind === "global" ? "The combined state space of the system." : `The state space of agent ${graph.name}.`;
  document.querySelector("#breadcrumb").textContent = graph.kind === "global" ? "GLOBAL MODEL" : "LOCAL MODEL";
  document.querySelector("#state-count").textContent = graph.nodes.length;
  document.querySelector("#transition-count").textContent = graph.edges.length;
  document.querySelector("#agent-count").textContent = checkerSelect.value === "v1" && synchronousSelect.value
    ? "—" : graphs.filter(item => item.kind === "local").length;
  document.querySelector("#empty").hidden = true;
  document.querySelector("#canvas-hint").hidden = false;
  details.textContent = "Select an element in the graph to see its details.";
  cy = cytoscape({
    container: document.querySelector("#graph"),
    elements: useGroups ? [] : [...graph.nodes, ...graph.edges],
    minZoom: useGroups ? 0.00001 : 0.05,
    maxZoom: 3,
    style: [
      { selector: "node", style: {
        "label": "data(label)", "background-color": "#f8fbff", "border-color": "#627eac",
        "border-width": 1.5, "color": "#253a5b", "font-size": 11, "font-weight": 600,
        "text-valign": "center", "text-halign": "center", "width": 48, "height": 48,
        "text-max-width": 65, "text-wrap": "ellipsis"
      }},
      { selector: "node[?initial]", style: {
        "shape": "round-rectangle", "background-color": "#dcf4e8",
        "border-color": "#168459", "border-width": 3
      }},
      { selector: "node[?grouped]", style: {
        "shape": "round-rectangle", "width": 72, "height": 48,
        "background-color": "#e6edff", "border-width": 2, "text-max-width": 70
      }},
      { selector: "node[?grouped][?initial]", style: {
        "background-color": "#dcf4e8", "border-color": "#168459", "border-width": 3
      }},
      { selector: "edge", style: {
        "curve-style": "bezier", "width": 1.5, "line-color": "#a7b3c4",
        "target-arrow-color": "#a7b3c4", "target-arrow-shape": "triangle",
        "arrow-scale": 0.8, "label": graph.edges.length <= 100 ? "data(label)" : "",
        "font-size": 9, "color": "#6a7890", "text-rotation": "autorotate",
        "text-background-opacity": 0, "text-margin-y": -14
      }},
      { selector: "edge:loop", style: {
        "loop-direction": "-45deg", ...loopLabelMargins(-Math.PI / 4)
      }},
      { selector: 'edge[kind = "shared"]', style: { "line-color": "#648fc4", "target-arrow-color": "#648fc4" }},
      { selector: 'edge[kind = "strategy"]', style: { "line-color": "#e35d55", "target-arrow-color": "#e35d55", "width": 3 }},
      { selector: ":selected", style: { "overlay-color": "#4369db", "overlay-opacity": 0.15, "overlay-padding": 7 }}
    ]
  });
  cy.on("tap", "node", event => {
    const node = event.target;
    selectedGroupEdge = null;
    if (node.data("grouped") === true) {
      details.textContent = `${node.data("count")} grouped states\n${node.data("internal")} internal transitions\nZoom in to see individual states.`;
      return;
    }
    details.textContent = `${node.data("initial") ? "Initial state" : "State"} ${node.id()}\n${node.data("details").replace(/[{}]/g, "").replace(/\|/g, " · ")}`;
  });
  cy.on("tap", "edge", event => {
    const edge = event.target;
    if (edge.data("grouped") === true) {
      const data = edge.data();
      if (selectedGroupEdge === edge.id()) selectedGroupOffset = selectedGroupOffset + 30 >= data.count ? 0 : selectedGroupOffset + 30;
      else selectedGroupOffset = 0;
      selectedGroupEdge = edge.id();
      details.textContent = groupedGraph.describeEdge(data, selectedGroupOffset);
      return;
    }
    selectedGroupEdge = null;
    details.textContent = `${edge.data("source")} → ${edge.data("target")}\n${edge.data("label") || "Unlabelled transition"}\n${edge.data("kind") === "strategy" ? "Strategy transition" : edge.data("kind") === "shared" ? "Shared transition" : "Transition"}`;
  });
  if (useGroups) {
    const instance = cy;
    const model = createGroupedModel(graph);
    let signature = "";
    let timer;
    const render = (zoom, extent, force = false) => {
      const next = model.snapshot(zoom, extent, force ? null : signature);
      if (force || next.signature !== signature) {
        selectedGroupEdge = null;
        signature = next.signature;
        instance.batch(() => {
          instance.elements().remove();
          instance.add(next.elements);
        });
      }
      if (zoom) {
        instance.nodes("[?grouped]").style({
          "width": 54 / zoom, "height": 36 / zoom, "font-size": 10 / zoom,
          "text-max-width": 52 / zoom, "border-width": 2 / zoom
        });
        instance.edges("[?grouped]").style("width", 1.5 / zoom);
      }
    };
    groupedGraph = { refresh: () => render(instance.zoom(), instance.extent(), true), describeEdge: model.describeEdge };
    render(0, null);
    instance.fit(undefined, 55);
    instance.on("viewport", () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (instance !== cy) return;
        try {
          render(instance.zoom(), instance.extent());
        } catch (error) {
          showError(`Could not update grouped model: ${error.message}`);
        }
      }, 120);
    });
    groupedGraph.refresh();
    return;
  }
  adjustLoops = setupLoopAdjustment(cy, graph);
  await runLayout(animate);
}

async function submit(action) {
  const text = specificationEditor.getValue();
  const synchronous = checkerSelect.value === "v1" && synchronousSelect.value;
  if (!synchronous && !text.trim()) return;
  showError("");
  const specification = new Blob([text], { type: "text/plain;charset=utf-8" });
  if (!synchronous && specification.size > MAX_SPECIFICATION_SIZE) {
    showError("The specification must be no larger than 2 MB.");
    return;
  }
  clearVerification();
  if (action === "generate") document.querySelector("#generation-time").textContent = "—";
  setBusy(true);
  const isV1 = checkerSelect.value === "v1";
  const onTheFly = !isV1 && action === "verify" && onTheFlyOption.checked;
  const body = new FormData();
  if (synchronous) {
    body.append("synchronous", synchronous);
    for (const id of synchronousFields[synchronous]) {
      body.append(id.replaceAll("-", "_"), document.querySelector(`#${id}`).value);
    }
  } else {
    body.append("file", specification, "model.txt");
  }
  body.append("action", action);
  body.append("checker", isV1 ? "v1" : "v2");
  if (isV1) {
    if (!synchronous) {
      body.append("reduce", reduceOption.checked ? "1" : "0");
      if (reduceOption.checked) body.append("reduction_vars", reductionVarsInput.value);
      if ((action === "verify" || reduceOption.checked) && formulaInput.value.trim()) body.append("formula", formulaInput.value);
    }
    if (action === "verify") body.append("algorithm", algorithmSelect.value);
  } else {
    body.append("epsilon", epsilonOption.checked ? "1" : "0");
  }
  if (action === "verify") {
    if (!isV1) {
      body.append("formula", formulaInput.value);
      body.append("on_the_fly", onTheFly ? "1" : "0");
      body.append("counterexample", counterexampleOption.checked ? "1" : "0");
      body.append("natural_strategy", naturalStrategyOption.checked ? "1" : "0");
    }
  }
  try {
    const response = await fetch("/api/models", { method: "POST", body });
    let data;
    try {
      data = await response.json();
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new Error(`The server returned an invalid response (HTTP ${response.status}). Check the server logs and request timeout.`);
    }
    if (!response.ok) throw new Error(data.error || "The request failed.");
    if (typeof data.checker_seconds !== "number" || !Number.isFinite(data.checker_seconds) || data.checker_seconds < 0) {
      throw new Error("The model checker did not report a valid run time.");
    }
    warningsBox.textContent = (data.warnings || []).join("\n");
    warningsBox.hidden = !warningsBox.textContent;
    if (!onTheFly) {
      const previous = select.value;
      if (action === "generate" && !generated && !formulaInput.value.trim()) formulaInput.value = data.formula;
      graphs = data.graphs;
      generated = true;
      select.replaceChildren(...graphs.map(graph => new Option(graph.kind === "global" ? "Global model" : `${graph.name} · Local model`, graph.id)));
      if (graphs.some(graph => graph.id === previous)) select.value = previous;
      await displayGraph();
    }
    if (action === "generate") {
      document.querySelector("#generation-time").textContent = formatRunTime(data.checker_seconds);
    } else {
      document.querySelector("#verification-time-label").textContent = onTheFly
        ? "Last on-the-fly verification" : "Last verification (includes generation)";
      document.querySelector("#verification-time").textContent = formatRunTime(data.checker_seconds);
    }
    resultBox.hidden = action !== "verify";
    if (action === "verify") {
      resultBox.className = `result ${data.result === true ? "success" : "negative"}`;
      resultBox.textContent = data.result === null
        ? "INCONCLUSIVE · The approximations disagree."
        : data.result
          ? onTheFly ? "TRUE · Verified on the fly; no strategy graph was generated."
            : isV1 ? "TRUE · Red transitions mark a validated strategy when available."
              : "TRUE · Strategy found. Red transitions mark the strategy in the global model."
          : "FALSE · No strategy found for this formula.";
      if (data.verification_details) resultBox.textContent += `\n${data.verification_details}`;
      if (!isV1 && data.result === false && counterexampleOption.checked && !data.counterexample) {
        resultBox.textContent += " STV did not report a counterexample.";
      }
      naturalStrategyText = data.natural_strategy || "";
      counterexampleText = data.counterexample || "";
      naturalStrategyButton.hidden = !naturalStrategyText;
      counterexampleButton.hidden = !counterexampleText;
      if (naturalStrategyText) showOutput("Natural strategy", naturalStrategyText);
      else if (counterexampleText) showOutput("Counterexample", counterexampleText);
    }
  } catch (error) {
    showError(error.message || "Could not reach the server.");
  } finally {
    setBusy(false);
  }
}

function loadSpecification(text, name, description) {
  loadingSpecification = true;
  try {
    specificationEditor.setValue(text);
    specificationEditor.clearHistory();
  } finally {
    loadingSpecification = false;
  }
  sourceName = name;
  document.querySelector("#file-label").textContent = name;
  modelSource.textContent = description;
  selectV1ForSpecification(text);
  specificationChanged = false;
  reset();
  formulaInput.value = extractFormula(text);
  updateReductionVariables();
}

exampleSelect.addEventListener("change", async () => {
  const name = exampleSelect.value;
  if (!name) return;
  setBusy(true);
  try {
    const response = await fetch(`/api/example?name=${encodeURIComponent(name)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load the example.");
    if (typeof data.content !== "string") throw new Error("The server returned an invalid example.");
    loadSpecification(data.content, name, `Loaded example ${name}. The original file will not be changed.`);
  } catch (error) {
    showError(`Could not load example: ${error.message}`);
  } finally {
    exampleSelect.value = "";
    setBusy(false);
  }
});

fileInput.addEventListener("change", async () => {
  const file = fileInput.files[0];
  if (!file) return;
  setBusy(true);
  try {
    if (file.size > MAX_SPECIFICATION_SIZE) throw new Error("The specification file must be no larger than 2 MB.");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    loadSpecification(text, file.name, `Loaded from ${file.name}. The original file will not be changed.`);
  } catch (error) {
    showError(error instanceof TypeError ? "The specification file must be UTF-8 text." : `Could not load file: ${error.message}`);
  } finally {
    fileInput.value = "";
    setBusy(false);
  }
});
openEditorButton.addEventListener("click", () => {
  editorDialog.showModal();
  specificationEditor.refresh();
  specificationEditor.focus();
});
document.querySelector("#close-editor").addEventListener("click", () => editorDialog.close());
document.querySelector("#done-editing").addEventListener("click", () => editorDialog.close());
editorDialog.addEventListener("close", () => {
  if (specificationChanged) {
    selectV1ForSpecification(specificationEditor.getValue());
    formulaInput.value = extractFormula(specificationEditor.getValue());
    updateReductionVariables();
    specificationChanged = false;
  }
  setBusy(false);
});
specificationEditor.on("change", () => {
  if (loadingSpecification) return;
  specificationChanged = true;
  if (generated || graphs.length) reset();
  else {
    clearVerification();
    formulaInput.value = "";
    showError("");
    setBusy(false);
  }
  modelSource.textContent = sourceName
    ? `Edited from ${sourceName}. The original file will not be changed.`
    : "Specification written in the editor. Changes last until the page is reloaded.";
});
formulaInput.addEventListener("input", () => {
  updateReductionVariables();
  if (checkerSelect.value === "v1" && reduceOption.checked) reset(true);
  else clearVerification();
  showError("");
  details.textContent = "Select an element in the graph to see its details.";
  setBusy(false);
});
checkerSelect.addEventListener("change", () => {
  if (checkerSelect.value === "v2" && requiresV1(specificationEditor.getValue())) {
    checkerSelect.value = "v1";
    updateCheckerDisplay();
    showError("Specifications with SEMANTICS or Group headers require STV v1.");
    setBusy(false);
    return;
  }
  if (checkerSelect.value === "v2" && synchronousSelect.value) {
    synchronousSelect.value = "";
    formulaInput.value = extractFormula(specificationEditor.getValue());
  }
  updateCheckerDisplay();
  updateReductionVariables();
  reset(true);
});
synchronousSelect.addEventListener("change", () => {
  formulaInput.value = synchronousSelect.value
    ? synchronousFormulas[synchronousSelect.value] : extractFormula(specificationEditor.getValue());
  updateCheckerDisplay();
  updateReductionVariables();
  reset(true);
});
for (const fields of Object.values(synchronousFields)) {
  for (const id of fields) document.querySelector(`#${id}`).addEventListener("input", () => reset(true));
}
assumptionsButton.addEventListener("click", generateAssumptions);
loadAssumptionButton.addEventListener("click", () => {
  const item = selectedAssumption();
  if (!item) return;
  loadingSpecification = true;
  try {
    specificationEditor.setValue(item.content);
    specificationEditor.clearHistory();
  } finally {
    loadingSpecification = false;
  }
  sourceName = item.name;
  document.querySelector("#file-label").textContent = item.name;
  modelSource.textContent = `Loaded generated specification ${item.name}.`;
  checkerSelect.value = "v1";
  updateCheckerDisplay();
  specificationChanged = false;
  reset();
  formulaInput.value = extractFormula(item.content);
  updateReductionVariables();
  setBusy(false);
});
downloadAssumptionButton.addEventListener("click", () => {
  const item = selectedAssumption();
  if (!item) return;
  const url = URL.createObjectURL(new Blob([item.content], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = item.name;
  link.click();
  URL.revokeObjectURL(url);
});
reduceOption.addEventListener("change", () => {
  document.querySelector("#reduction-options").hidden = !reduceOption.checked;
  updateReductionVariables();
  reset(true);
});
reductionVarsInput.addEventListener("input", () => reset(true));
algorithmSelect.addEventListener("change", () => {
  clearVerification();
  showError("");
  setBusy(false);
});
epsilonOption.addEventListener("change", () => reset(true));
for (const option of [onTheFlyOption, counterexampleOption, naturalStrategyOption]) {
  option.addEventListener("change", () => {
    clearVerification();
    showError("");
    setBusy(false);
  });
}
naturalStrategyButton.addEventListener("click", () => showOutput("Natural strategy", naturalStrategyText));
counterexampleButton.addEventListener("click", () => showOutput("Counterexample", counterexampleText));
document.querySelector("#close-output").addEventListener("click", () => outputDialog.close());
document.querySelector("#done-output").addEventListener("click", () => outputDialog.close());
generateButton.addEventListener("click", () => submit("generate"));
verifyButton.addEventListener("click", () => submit("verify"));
async function showLoading(title, errorPrefix, action) {
  showError("");
  document.querySelector("#loading-title").textContent = title;
  setBusy(true);
  try {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await action();
  } catch (error) {
    showError(`${errorPrefix}: ${error.message}`);
  } finally {
    document.querySelector("#loading-title").textContent = "Working on your model";
    setBusy(false);
  }
}

select.addEventListener("change", () => showLoading("Loading model", "Could not load model", () => displayGraph(true)));
layoutSelect.addEventListener("change", () => showLoading("Arranging model", "Could not arrange model", () => runLayout(true)));
layoutButton.addEventListener("click", () => showLoading("Arranging model", "Could not arrange model", () => runLayout(true)));
resetPositionsButton.addEventListener("click", () => showLoading("Restoring model", "Could not restore positions", () => {
  if (!cy || !layoutPositions || groupedGraph) throw new Error("No saved layout is available.");
  cy.nodes().positions(node => layoutPositions.get(node.id()));
  if (adjustLoops) adjustLoops();
  cy.fit(undefined, 55);
}));
fitButton.addEventListener("click", () => cy && cy.fit(undefined, 55));
exportButton.addEventListener("click", () => {
  showError("");
  try {
    exportGraph();
  } catch (error) {
    showError(`Could not export model: ${error.message}`);
  }
});
