const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function createApp() {
  const elements = new Map();
  const requests = [];
  const graphs = [];
  const downloads = [];
  const data = {
    forward: true, backward: true, mapping: { 0: [0, 1], 1: [1] },
    graphs: [
      { nodes: [{ data: { id: "0", details: "first zero" } }, { data: { id: "1", details: "first one" } }], edges: [] },
      { nodes: [{ data: { id: "0", details: "second zero" } }, { data: { id: "1", details: "second one" } }, { data: { id: "2", details: "unmapped" } }], edges: [] }
    ]
  };
  function element(selector) {
    if (!elements.has(selector)) elements.set(selector, {
      files: [], listeners: {}, hidden: false, textContent: "",
      addEventListener(name, callback) { this.listeners[name] = callback; },
      async emit(name, event = {}) { return this.listeners[name](event); },
      showModal() { this.open = true; }, close() { this.open = false; }
    });
    return elements.get(selector);
  }
  const editor = {
    text: "", getValue() { return this.text; },
    setValue(value) { this.text = value; this.change(); },
    on(_event, callback) { this.change = callback; },
    getInputField() { return { setAttribute() {} }; },
    clearHistory() {}, refresh() {}, setOption() {}
  };
  const context = {
    document: { querySelector: element, createElement() { return { click() { downloads.push(this.download); } }; } },
    CodeMirror: { fromTextArea() { return editor; } },
    cytoscape(options) {
      const nodes = new Map(options.elements.map(item => [item.data.id, {
        classes: new Set(), data(key, value) { if (value !== undefined) item.data[key] = value; return item.data[key]; }, id() { return item.data.id; },
        addClass(name) { this.classes.add(name); }
      }]));
      const graph = {
        initialLayout: options.layout,
        layouts: [],
        nodes() { return {
          removeClass() { for (const node of nodes.values()) node.classes.clear(); },
          forEach(callback) { nodes.forEach(callback); }
        }; },
        getElementById(id) { return nodes.get(id); },
        collection() { return { merge() {} }; },
        elements() { return { components() { return [{ nodes() { return { roots() { return []; }, first() { return []; } }; } }]; } }; },
        on(_event, _selector, callback) { this.tap = id => callback({ target: nodes.get(id) }); },
        layout(options) { this.layouts.push(options); return { run() {} }; },
        destroy() { this.destroyed = true; }, resize() {}, fit() {}
      };
      graphs.push(graph);
      return graph;
    },
    Blob, FormData, TextDecoder, TypeError,
    requestAnimationFrame(callback) { callback(); },
    URL: { createObjectURL(blob) { downloads.push(blob); return "blob:test"; }, revokeObjectURL() {} },
    async fetch(url, { body }) {
      requests.push({ url, checker: body.get("checker"), mapping: await body.get("mapping").text() });
      return { ok: true, async json() { return data; } };
    }
  };
  element("#bisim-layout-first").value = "breadthfirst";
  element("#bisim-layout-second").value = "breadthfirst";
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "static", "bisimulation.js"), "utf8"), context);
  return { element, editor, graphs, requests, downloads, data };
}

test("checks edited mapping with v1 and highlights exact pairs in both directions", async () => {
  const app = createApp();
  await app.element("#open-bisimulation").emit("click");
  app.element("#bisim-first").files = [new Blob(["first"])];
  app.element("#bisim-second").files = [new Blob(["second"])];
  app.element("#bisim-mapping-file").files = [new Blob(["* -> *"])];
  await app.element("#bisim-mapping-file").emit("change");
  app.editor.setValue("A=q0 -> A=q1");
  await app.element("#bisim-download").emit("click");
  assert.equal(await app.downloads[0].text(), "A=q0 -> A=q1");
  assert.equal(app.downloads[1], "mapping.txt");
  await app.element("#bisim-check").emit("click");
  assert.equal(app.graphs[0].initialLayout.fit, false);
  assert.equal(app.requests[0].checker, "v1");
  assert.equal(app.requests[0].mapping, "A=q0 -> A=q1");
  assert.match(app.element("#bisim-verdict").textContent, /^A-BISIMILAR/);
  app.graphs[0].tap("0");
  assert.ok(app.graphs[0].getElementById("0").classes.has("selected-state"));
  assert.ok(app.graphs[1].getElementById("0").classes.has("mapped-state"));
  assert.ok(app.graphs[1].getElementById("1").classes.has("mapped-state"));
  app.graphs[1].tap("1");
  assert.ok(app.graphs[0].getElementById("0").classes.has("mapped-state"));
  assert.ok(app.graphs[0].getElementById("1").classes.has("mapped-state"));
  assert.match(app.element("#bisim-selection").textContent, /second one/);
  app.editor.setValue("* -> *");
  assert.equal(app.element("#bisim-results").hidden, true);
  assert.ok(app.graphs.every(graph => graph.destroyed));
});

test("layouts are independent and all mapping labels show exact many-to-many relations", async () => {
  const app = createApp();
  app.element("#bisim-first").files = [new Blob(["first"])];
  app.element("#bisim-second").files = [new Blob(["second"])];
  app.editor.setValue("* -> *");
  await app.element("#bisim-check").emit("click");
  assert.equal(app.graphs[0].layouts[0].name, "breadthfirst");
  assert.equal(app.graphs[1].layouts[0].name, "breadthfirst");
  app.element("#bisim-layout-first").value = "circle";
  await app.element("#bisim-layout-first").emit("change");
  app.element("#bisim-layout-second").value = "grid";
  await app.element("#bisim-layout-second").emit("change");
  assert.deepEqual(app.graphs.map(graph => graph.layouts.map(layout => layout.name)), [
    ["breadthfirst", "circle"], ["breadthfirst", "grid"]
  ]);
  app.element("#bisim-show-all").checked = true;
  await app.element("#bisim-show-all").emit("change");
  assert.equal(app.graphs[0].getElementById("0").data("displayLabel"), "0\n↔ 0, 1");
  assert.equal(app.graphs[0].getElementById("1").data("displayLabel"), "1\n↔ 1");
  assert.equal(app.graphs[1].getElementById("1").data("displayLabel"), "1\n↔ 0, 1");
  assert.equal(app.graphs[1].getElementById("2").data("displayLabel"), "2\n↔ none");
  app.graphs[0].tap("1");
  assert.ok(app.graphs[1].getElementById("1").classes.has("mapped-state"));
  assert.ok(!app.graphs[1].getElementById("0").classes.has("mapped-state"));
  app.element("#bisim-show-all").checked = false;
  await app.element("#bisim-show-all").emit("change");
  assert.equal(app.graphs[0].getElementById("0").data("displayLabel"), "0");
  assert.ok(app.graphs[1].getElementById("1").classes.has("mapped-state"));
  await app.element("#bisim-check").emit("click");
  assert.equal(app.graphs[2].layouts[0].name, "circle");
  assert.equal(app.graphs[3].layouts[0].name, "grid");
});

test("reports missing inputs and a negative result", async () => {
  const app = createApp();
  await app.element("#bisim-check").emit("click");
  assert.match(app.element("#bisim-error").textContent, /both models/);
  app.element("#bisim-first").files = [new Blob(["first"])];
  app.element("#bisim-second").files = [new Blob(["second"])];
  app.editor.setValue("* -> *");
  app.data.backward = false;
  await app.element("#bisim-check").emit("click");
  assert.match(app.element("#bisim-verdict").textContent, /^NOT A-BISIMILAR/);
  await app.element("#bisim-second").emit("change");
  assert.equal(app.element("#bisim-results").hidden, true);
});
