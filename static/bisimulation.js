(() => {
  const $ = selector => document.querySelector(selector);
  const dialog = $("#bisimulation-dialog");
  const first = $("#bisim-first");
  const second = $("#bisim-second");
  const mappingFile = $("#bisim-mapping-file");
  const check = $("#bisim-check");
  const download = $("#bisim-download");
  const error = $("#bisim-error");
  const status = $("#bisim-status");
  const results = $("#bisim-results");
  const selection = $("#bisim-selection");
  const showAll = $("#bisim-show-all");
  const layouts = [$("#bisim-layout-first"), $("#bisim-layout-second")];
  const maxSize = 2 * 1024 * 1024;
  const editor = CodeMirror.fromTextArea($("#bisim-mapping"), {
    mode: "stv-mapping", lineNumbers: true, lineWrapping: false, inputStyle: "textarea"
  });
  editor.getInputField().setAttribute("aria-label", "State mapping");
  let instances = [];
  let busy = false;
  let mappingLoading = false;
  let mappings = [{}, {}];

  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
  }

  function clearResults() {
    for (const graph of instances) graph.destroy();
    instances = [];
    mappings = [{}, {}];
    results.hidden = true;
    selection.textContent = "Select a state to inspect its mapped counterparts.";
  }

  function setBusy(value) {
    busy = value;
    first.disabled = second.disabled = mappingFile.disabled = value;
    check.disabled = value;
    download.disabled = value;
    editor.setOption("readOnly", value);
    status.textContent = value ? "Checking with STV v1…" : "";
  }

  function markSelection(index, id) {
    const matches = mappings[index][id] || [];
    for (const graph of instances) graph.nodes().removeClass("selected-state mapped-state");
    instances[index].getElementById(id).addClass("selected-state");
    for (const other of matches) instances[1 - index].getElementById(other).addClass("mapped-state");
    const details = instances[index].getElementById(id).data("details");
    selection.textContent = `Model ${index + 1}, state ${id} → model ${2 - index}: ${matches.length ? matches.join(", ") : "no mapped states"}\n${details}`;
  }

  function updateMappingLabels() {
    instances.forEach((instance, index) => {
      instance.nodes().forEach(node => {
        const id = node.id();
        const matches = mappings[index][id] || [];
        node.data("displayLabel", showAll.checked
          ? `${id}\n↔ ${matches.length ? matches.join(", ") : "none"}`
          : id);
      });
    });
  }

  function applyLayout(index) {
    if (!instances[index]) return;
    const name = layouts[index].value;
    const options = { name, fit: true, padding: 25 };
    if (name === "breadthfirst") {
      const roots = instances[index].collection();
      instances[index].elements().components().forEach(component => {
        const nodes = component.nodes();
        const candidates = nodes.roots();
        roots.merge(candidates.length ? candidates : nodes.first());
      });
      Object.assign(options, { directed: true, roots });
    }
    if (name === "cose") Object.assign(options, { randomize: true, nodeRepulsion: 4000, idealEdgeLength: 80, numIter: 1000 });
    instances[index].layout(options).run();
  }

  async function display(data) {
    clearResults();
    results.hidden = false;
    const verdict = $("#bisim-verdict");
    verdict.className = `result ${data.forward && data.backward ? "success" : "negative"}`;
    verdict.textContent = `${data.forward && data.backward ? "A-BISIMILAR" : "NOT A-BISIMILAR"} UNDER THIS MAPPING · First → second: ${data.forward}; second → first: ${data.backward}.`;
    for (const [source, targets] of Object.entries(data.mapping)) {
      mappings[0][source] = targets.map(String);
      for (const target of targets) {
        const key = String(target);
        if (!mappings[1][key]) mappings[1][key] = [];
        mappings[1][key].push(source);
      }
    }
    data.graphs.forEach((graph, index) => {
      const instance = cytoscape({
        container: $(index === 0 ? "#bisim-graph-first" : "#bisim-graph-second"),
        elements: [...graph.nodes, ...graph.edges],
        layout: { name: "preset", fit: false },
        style: [
          { selector: "node", style: { label: "data(displayLabel)", "background-color": "#f8fbff", "border-color": "#627eac", "border-width": 2, "text-valign": "center", "text-halign": "center", "text-wrap": "wrap", "text-max-width": 160, width: "label", height: "label", padding: 10, "min-width": 30, "min-height": 30 } },
          { selector: "node[?initial]", style: { shape: "round-rectangle", "border-color": "#168459", "border-width": 3 } },
          { selector: "node.mapped-state", style: { "background-color": "#ffd76a", "border-color": "#9b6500", "border-width": 4 } },
          { selector: "node.selected-state", style: { "background-color": "#b2cbff", "border-color": "#315cce", "border-width": 4 } },
          { selector: "edge", style: { "curve-style": "bezier", "target-arrow-shape": "triangle", "line-color": "#a7b3c4", "target-arrow-color": "#a7b3c4", label: graph.edges.length <= 100 ? "data(label)" : "", "font-size": 9 } },
          { selector: 'edge[kind = "shared"]', style: { "line-color": "#648fc4", "target-arrow-color": "#648fc4" } }
        ]
      });
      instances.push(instance);
      instance.on("tap", "node", event => markSelection(index, event.target.id()));
    });
    updateMappingLabels();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    instances.forEach((instance, index) => {
      instance.resize();
      applyLayout(index);
    });
  }

  layouts.forEach((layout, index) => layout.addEventListener("change", () => {
    try {
      applyLayout(index);
      showError("");
    } catch (exception) {
      showError(`Could not arrange model ${index + 1}: ${exception.message}`);
    }
  }));
  showAll.addEventListener("change", updateMappingLabels);
  $("#open-bisimulation").addEventListener("click", () => {
    dialog.showModal();
    editor.refresh();
    instances.forEach(graph => { graph.resize(); graph.fit(undefined, 25); });
  });
  $("#close-bisimulation").addEventListener("click", () => { if (!busy) dialog.close(); });
  dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  for (const input of [first, second]) input.addEventListener("change", () => {
    clearResults();
    showError("");
  });
  editor.on("change", () => {
    if (!mappingLoading) clearResults();
    showError("");
  });
  mappingFile.addEventListener("change", async () => {
    const file = mappingFile.files[0];
    if (!file) return;
    setBusy(true);
    clearResults();
    try {
      if (file.size > maxSize) throw new Error("The mapping file must be no larger than 2 MB.");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      mappingLoading = true;
      try { editor.setValue(text); editor.clearHistory(); } finally { mappingLoading = false; }
      showError("");
    } catch (exception) {
      showError(exception instanceof TypeError ? "The mapping file must be UTF-8 text." : exception.message);
    } finally {
      setBusy(false);
    }
  });
  download.addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob([editor.getValue()], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "mapping.txt";
    link.click();
    URL.revokeObjectURL(url);
  });
  check.addEventListener("click", async () => {
    const files = [first.files[0], second.files[0]];
    const text = editor.getValue();
    if (!files[0] || !files[1] || !text.trim()) {
      showError("Choose both models and load or enter a mapping.");
      return;
    }
    const mapping = new Blob([text], { type: "text/plain;charset=utf-8" });
    if (files.some(file => file.size > maxSize) || mapping.size > maxSize) {
      showError("Each file must be no larger than 2 MB.");
      return;
    }
    clearResults();
    showError("");
    setBusy(true);
    const body = new FormData();
    body.append("first", files[0]);
    body.append("second", files[1]);
    body.append("mapping", mapping, "mapping.txt");
    body.append("checker", "v1");
    try {
      const response = await fetch("/api/bisimulation", { method: "POST", body });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "The request failed.");
      await display(data);
    } catch (exception) {
      clearResults();
      showError(exception.message || "Could not reach the server.");
    } finally {
      setBusy(false);
    }
  });
})();
