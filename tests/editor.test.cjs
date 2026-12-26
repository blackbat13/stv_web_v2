const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "static", "app.js"), "utf8");
const template = fs.readFileSync(path.join(root, "templates", "index.html"), "utf8");

function createApp(requestAnimationFrame = callback => callback()) {
  const elements = new Map();
  const requests = [];
  const layouts = [];
  const responseGraphs = [
    { id: "global", name: "Global model", kind: "global", nodes: [{ data: { id: "a" } }, { data: { id: "b" } }, { data: { id: "c" } }], edges: [{ data: { source: "a", target: "b" } }, { data: { source: "b", target: "c" } }, { data: { source: "c", target: "a" } }] },
    { id: "local", name: "Agent", kind: "local", nodes: [{ data: { id: "a" } }, { data: { id: "b" } }], edges: [{ data: { source: "a", target: "b" } }, { data: { source: "a", target: "b" } }] },
    { id: "local-2", name: "Other", kind: "local", nodes: [{ data: { id: "a" } }], edges: [] },
  ];
  const responseData = { formula: "<<A>><>(x == 1)", result: true, graphs: responseGraphs, checker_seconds: 0.1234 };
  const assumptionsData = { specifications: [
    { name: "model-global.stv", content: "SEMANTICS: asynchronous\nAgent A:\ninit q0\nFORMULA: <<A>><>a==1\n" },
    { name: "model-assumption-first.stv", content: "SEMANTICS: synchronous\nAgent A:\ninit q0\nFORMULA: <<A>><>a==1\n" },
  ] };
  const downloads = [];
  function element(selector) {
    if (!elements.has(selector)) {
      elements.set(selector, {
        value: "", _textContent: "", disabled: false, hidden: false, files: [], options: [{}, {}],
        get textContent() { return this._textContent; },
        set textContent(value) { this._textContent = String(value); },
        listeners: {},
        addEventListener(type, handler) { this.listeners[type] = handler; },
        async emit(type) { return this.listeners[type](); },
        replaceChildren(...options) { this.value = options[0]?.value || ""; },
        showModal() { this.open = true; },
        close() { this.open = false; if (this.listeners.close) this.listeners.close(); },
        focus() {},
      });
    }
    return elements.get(selector);
  }
  const graph = {
    listeners: {},
    png(options) { this.exportOptions = options; return new Blob(["png"], { type: "image/png" }); },
    renderer() { return this.graphRenderer || (this.graphRenderer = {
      usePaths() {}, getCachedZSortedEles() { return []; }, drawElements() {},
    }); },
    on(event, selector, handler) { this.listeners[`${event}:${selector}`] = handler; },
    destroy() {},
    nodes() {
      const nodes = this.currentNodes;
      nodes.positions = callback => nodes.forEach(node => node.position(callback(node)));
      return nodes;
    },
    fit() { this.fitCount = (this.fitCount || 0) + 1; },
    edges() { return { data() {} }; },
    collection() { return { ids: [], merge(nodes) { this.ids.push(...nodes); } }; },
    elements() {
      return { boundingBox() { return { x1: 0, y1: 0, w: 100, h: 100 }; }, components() { return [
        { nodes() { return { roots() { return []; }, first() { return ["cyclic"]; } }; } },
        { nodes() { return { roots() { return ["root"]; }, first() { return ["unused"]; } }; } },
      ]; } };
    },
    layout(options) {
      layouts.push({ options, busy: element("#layout-select").disabled });
      if (this.failLayout) throw new Error("layout failed");
      return { run() {
        if (graph.nextLayoutPositions) {
          graph.nodes().forEach((node, index) => node.position(graph.nextLayoutPositions[index]));
          graph.nextLayoutPositions = null;
        }
        if (graph.layoutDelay) setTimeout(options.stop, graph.layoutDelay); else options.stop();
      } };
    },
  };
  const editor = {
    value: "",
    getInputField() { return { setAttribute() {} }; },
    getValue() { return this.value; },
    setValue(value) { this.value = value; this.change(); },
    clearHistory() {},
    setOption() {},
    refresh() {},
    focus() {},
    on(_event, handler) { this.change = handler; },
    type(value) { this.value = value; this.change(); },
  };
  const context = {
    document: { querySelector: element, createElement() { return { click() { downloads.push({ href: this.href, name: this.download }); } }; } },
    Option: function (text, value) { this.text = text; this.value = value; },
    Blob, FormData, TextDecoder, TypeError, SyntaxError,
    URL: { createObjectURL(blob) { downloads.push(blob); return "blob:test"; }, revokeObjectURL() {} },
    requestAnimationFrame,
    C2S: function () { this.fillRect = () => {}; this.translate = () => {}; this.getSerializedSvg = () => "<svg></svg>"; },
    CodeMirror: { fromTextArea() { return editor; } },
    cytoscape(options) {
      graph.styles = options.style;
      graph.currentNodes = options.elements.filter(item => !item.data.source).map((item, index) => {
        let position = { x: index * 10, y: index * 20 };
        return { id: () => item.data.id, position(value) {
          if (value) position = { ...value };
          return position;
        } };
      });
      return graph;
    },
    async fetch(url, options) {
      if (url === "/api/assumptions") {
        requests.push({ url, specification: await options.body.get("file").text(), checker: options.body.get("checker") });
        return { ok: true, async json() { return assumptionsData; } };
      }
      const request = {
        specification: options.body.get("file") ? await options.body.get("file").text() : null,
        action: options.body.get("action"),
        formula: options.body.get("formula"),
        epsilon: options.body.get("epsilon"),
        onTheFly: options.body.get("on_the_fly"),
        counterexample: options.body.get("counterexample"),
        naturalStrategy: options.body.get("natural_strategy"),
      };
      if (options.body.get("checker") === "v1") {
        request.checker = options.body.get("checker");
        request.algorithm = options.body.get("algorithm");
        request.reduce = options.body.get("reduce");
        request.reductionVars = options.body.get("reduction_vars");
        if (options.body.get("synchronous")) {
          request.synchronous = options.body.get("synchronous");
          request.parameters = Object.fromEntries([...options.body.entries()].filter(([name]) =>
            ["horses", "castle_sizes", "castle_life", "cards_available", "end_cards",
              "hand_north", "hand_east", "hand_south", "hand_west"].includes(name)));
        }
      }
      requests.push(request);
      return {
        ok: true,
        async json() {
          return responseData;
        },
      };
    },
  };
  element("#layout-select").value = template.match(/<option value="([^"]+)" selected>Layered<\/option>/)[1];
  element("#export-format").value = "png";
  element("#export-format").disabled = true;
  element("#export-graph").disabled = true;
  element("#reset-positions").disabled = true;
  element("#checker-select").value = "v2";
  element("#algorithm").value = "fixpoint";
  vm.runInNewContext(source, context);
  return { element, requests, editor, layouts, graph, responseGraphs, responseData, assumptionsData, downloads, context };
}

test("synchronous models submit parameters without a specification or formula and invalidate stale results", async () => {
  const app = createApp();
  app.editor.type("FORMULA: <<A>><>x==1\nAgent A:\ninit q0");
  await app.element("#done-editing").emit("click");
  app.element("#checker-select").value = "v1";
  await app.element("#checker-select").emit("change");
  for (const [model, fields, formula] of [
    ["tianji", { horses: "2" }, "<<TianJi>> F win"],
    ["castles", { castle_sizes: "1 1 1", castle_life: "1 1 1" }, "<<c0>> F defeated_2"],
    ["bridge", { cards_available: "1", end_cards: "1", hand_north: "144", hand_east: "143", hand_south: "142", hand_west: "141" }, "<<N>> F win"],
  ]) {
    app.element("#synchronous-model").value = model;
    await app.element("#synchronous-model").emit("change");
    for (const [key, value] of Object.entries(fields)) app.element(`#${key.replaceAll("_", "-")}`).value = value;
    assert.equal(app.element("#formula").value, formula);
    assert.equal(app.element("#formula").disabled, true);
    assert.equal(app.element("#model-file").disabled, true);
    assert.equal(app.element("#example-select").disabled, true);
    await app.element("#generate").emit("click");
    await app.element("#verify").emit("click");
    for (const request of app.requests.slice(-2)) {
      assert.equal(request.synchronous, model);
      assert.equal(request.specification, null);
      assert.equal(request.formula, null);
      assert.deepEqual(request.parameters, fields);
    }
    await app.element(`#${Object.keys(fields)[0].replaceAll("_", "-")}`).emit("input");
    assert.equal(app.element("#graph-select").disabled, true);
    assert.equal(app.element("#result").hidden, true);
  }
  app.element("#synchronous-model").value = "";
  await app.element("#synchronous-model").emit("change");
  assert.equal(app.element("#formula").value, "<<A>><>x==1");
  assert.equal(app.element("#model-file").disabled, false);
  assert.equal(app.element("#example-select").disabled, false);
});

test("loading an example updates the editor, checker, formula and stale results", async () => {
  const app = createApp();
  app.editor.type("FORMULA: <<A>> F old\nAgent A:\ninit q0");
  await app.element("#done-editing").emit("click");
  await app.element("#generate").emit("click");
  await app.element("#verify").emit("click");
  const content = "SEMANTICS: asynchronous\nAgent A:\ninit q0\nFORMULA: <<A>> F win";
  app.context.fetch = async url => {
    assert.equal(url, "/api/example?name=Category%2Fmodel%20%26%20one.stv");
    assert.equal(app.element("#example-select").disabled, true);
    return { ok: true, async json() { return { content }; } };
  };
  app.element("#example-select").value = "Category/model & one.stv";
  await app.element("#example-select").emit("change");
  assert.equal(app.editor.getValue(), content);
  assert.equal(app.element("#checker-select").value, "v1");
  assert.equal(app.element("#formula").value, "<<A>> F win");
  assert.equal(app.element("#result").hidden, true);
  assert.equal(app.element("#graph-select").disabled, true);
  assert.equal(app.element("#example-select").value, "");
  assert.match(app.element("#model-source").textContent, /original file will not be changed/);
});

test("an example load failure preserves the current specification", async () => {
  const app = createApp();
  app.editor.type("Existing text");
  app.context.fetch = async () => ({ ok: false, async json() { return { error: "Example not found." }; } });
  app.element("#example-select").value = "removed.stv";
  await app.element("#example-select").emit("change");
  assert.equal(app.editor.getValue(), "Existing text");
  assert.match(app.element("#error").textContent, /Example not found/);
  assert.equal(app.element("#example-select").disabled, false);
});

test("synchronous generation and verification work with an empty editor", async () => {
  const app = createApp();
  app.element("#checker-select").value = "v1";
  await app.element("#checker-select").emit("change");
  app.element("#synchronous-model").value = "tianji";
  app.element("#horses").value = "1";
  await app.element("#synchronous-model").emit("change");
  assert.equal(app.element("#generate").disabled, false);
  assert.equal(app.element("#verify").disabled, false);
  await app.element("#generate").emit("click");
  await app.element("#verify").emit("click");
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[0].specification, null);
});

test("assumption outputs can be downloaded or loaded and remain restricted to v1", async () => {
  const app = createApp();
  const input = "Group first:\nAgent A:\ninit q0\nFORMULA: <<A>><>a==1";
  app.editor.type(input);
  await app.element("#done-editing").emit("click");
  assert.equal(app.element("#checker-select").value, "v1");
  await app.element("#generate-assumptions").emit("click");
  assert.equal(app.requests[0].specification, input);
  assert.equal(app.requests[0].checker, "v1");
  assert.equal(app.element("#assumption-results").hidden, false);
  app.element("#assumption-select").value = "1";
  await app.element("#download-assumption").emit("click");
  assert.equal(await app.downloads[0].text(), app.assumptionsData.specifications[1].content);
  assert.equal(app.downloads[1].name, "model-assumption-first.stv");
  await app.element("#load-assumption").emit("click");
  assert.equal(app.editor.getValue(), app.assumptionsData.specifications[1].content);
  assert.equal(app.element("#formula").value, "<<A>><>a==1");
  await app.element("#generate").emit("click");
  await app.element("#verify").emit("click");
  assert.equal(app.requests[1].checker, "v1");
  assert.equal(app.requests[2].checker, "v1");
  assert.equal(app.requests[2].specification, app.assumptionsData.specifications[1].content);
  app.element("#checker-select").value = "v2";
  await app.element("#checker-select").emit("change");
  assert.equal(app.element("#checker-select").value, "v1");
  assert.match(app.element("#error").textContent, /require STV v1/);
});

test("file picker accepts both txt and stv specifications", () => {
  const template = fs.readFileSync(path.join(root, "templates", "index.html"), "utf8");
  const input = template.match(/<input\b[^>]*\bid="model-file"[^>]*>/);
  assert.ok(input);
  const accept = input[0].match(/\baccept="([^"]*)"/);
  assert.ok(accept);
  const types = accept[1].split(",");
  assert.ok(types.includes(".txt"));
  assert.ok(types.includes(".stv"));
});

for (const extension of ["txt", "stv"]) test(`loaded ${extension} file edits are used for generation and verification`, async () => {
  const app = createApp();
  const samplePath = path.join(root, "model_checkers", "stv_v2", "sample_input", "Voters1Candidates2.txt");
  const original = fs.readFileSync(samplePath, "utf8");
  const bytes = Buffer.from(original);
  app.element("#model-file").files = [{
    name: `sample.${extension}`, size: bytes.length,
    async arrayBuffer() { return bytes; },
  }];
  await app.element("#model-file").emit("change");
  assert.equal(app.editor.getValue().replace(/\r\n/g, "\n"), original.replace(/\r\n/g, "\n"));
  const edited = app.editor.getValue() + "\n";
  app.editor.type(edited);
  await app.element("#generate").emit("click");
  await app.element("#verify").emit("click");
  assert.deepEqual(app.requests.map(request => request.specification), [edited, edited]);
  assert.equal(app.requests[1].formula, "<<A>><>(x == 1)");
  assert.equal(fs.readFileSync(samplePath, "utf8"), original);
  app.editor.type(app.editor.getValue() + "\n");
  assert.equal(app.element("#verify").disabled, true);
  assert.equal(app.element("#graph-select").disabled, true);
  assert.equal(app.element("#result").hidden, true);
});

test("pasted specifications work without a file and reject oversized input", async () => {
  const app = createApp();
  await app.element("#open-editor").emit("click");
  assert.equal(app.element("#editor-dialog").open, true);
  app.editor.type("Agent A:\ninit q0");
  await app.element("#done-editing").emit("click");
  await app.element("#generate").emit("click");
  assert.equal(app.requests[0].specification, "Agent A:\ninit q0");
  app.editor.type("é".repeat(1024 * 1024 + 1));
  await app.element("#generate").emit("click");
  assert.equal(app.requests.length, 1);
  assert.match(app.element("#error").textContent, /no larger than 2 MB/);
  app.editor.type("");
  assert.equal(app.element("#generate").disabled, true);
});

test("invalid UTF-8 input does not replace the current specification", async () => {
  const app = createApp();
  app.editor.type("Existing text");
  app.element("#model-file").files = [{
    name: "invalid.txt", size: 1,
    async arrayBuffer() { return new Uint8Array([255]); },
  }];
  await app.element("#model-file").emit("change");
  assert.equal(app.editor.getValue(), "Existing text");
  assert.match(app.element("#error").textContent, /UTF-8/);
});

test("the formula is loaded from specifications before or after agents", () => {
  const { extractFormula } = createApp().context;
  assert.equal(extractFormula("FORMULA: <<A>><>\r\n(x == 1)\r\nAgent A:\r\ninit q0"), "<<A>><>\r\n(x == 1)");
  assert.equal(extractFormula("Agent A:\ninit q0\nFORMULA: <<A>><>(x == 1)"), "<<A>><>(x == 1)");
  assert.equal(extractFormula("Agent A:\ninit q0"), "");
});

test("v1 options track formula variables and invalidate stale models", async () => {
  const app = createApp();
  app.editor.type("FORMULA: <<A>><>((x == 1) && (y == z)) # comment\nAgent A:\ninit q0");
  await app.element("#done-editing").emit("click");
  await app.element("#generate").emit("click");
  app.element("#checker-select").value = "v1";
  await app.element("#checker-select").emit("change");
  assert.equal(app.element("#graph-select").disabled, true);
  assert.equal(app.element("#v1-verification-options").hidden, false);
  assert.equal(app.element("#v2-verification-options").hidden, true);
  assert.equal(app.element("#reduction-vars").value, "x, y, z");
  app.element("#reduction-vars").value += ", extra";
  app.element("#reduce").checked = true;
  await app.element("#reduce").emit("change");
  app.element("#formula").value = "<<A>>[]((x == 2) || (new_var == 0))";
  await app.element("#formula").emit("input");
  assert.equal(app.element("#reduction-vars").value, "x, new_var, extra");
  app.element("#algorithm").value = "domino";
  app.responseData.result = null;
  app.responseData.verification_details = "Upper approximation: True\nLower approximation: False";
  await app.element("#verify").emit("click");
  assert.equal(app.requests[1].checker, "v1");
  assert.equal(app.requests[1].algorithm, "domino");
  assert.equal(app.requests[1].reduce, "1");
  assert.equal(app.requests[1].reductionVars, "x, new_var, extra");
  assert.equal(app.requests[1].epsilon, null);
  assert.match(app.element("#result").textContent, /INCONCLUSIVE/);
  assert.match(app.element("#result").textContent, /Upper approximation/);
  app.element("#formula").value = "<<A>><>(x == 4)";
  await app.element("#formula").emit("input");
  assert.equal(app.element("#graph-select").disabled, true);
});

test("on-the-fly verification works without generating models and uses the editable formula", async () => {
  const app = createApp();
  const text = "FORMULA: <<A>><>\n(x == 1)\n\nAgent A:\ninit q0";
  await app.element("#open-editor").emit("click");
  app.editor.type(text);
  await app.element("#done-editing").emit("click");
  assert.equal(app.element("#formula").value, "<<A>><>\n(x == 1)");
  assert.equal(app.element("#verify").disabled, false);
  app.element("#on-the-fly").checked = true;
  await app.element("#on-the-fly").emit("change");
  assert.equal(app.element("#natural-strategy").disabled, true);
  assert.equal(app.element("#verify").disabled, false);
  app.element("#formula").value = "<<A>><>(x == 2)";
  app.element("#counterexample").checked = true;
  app.responseData.result = false;
  app.responseData.graphs = [];
  app.responseData.counterexample = "States:\nq0\nDecisions:\ngo";
  app.responseData.warnings = ["Warning: deadlock"];
  await app.element("#verify").emit("click");
  assert.deepEqual(app.requests[0], {
    specification: text, action: "verify", formula: "<<A>><>(x == 2)",
    epsilon: "0", onTheFly: "1", counterexample: "1", naturalStrategy: "0",
  });
  assert.equal(app.element("#graph-select").disabled, true);
  assert.match(app.element("#result").textContent, /FALSE/);
  assert.equal(app.element("#show-counterexample").hidden, false);
  assert.equal(app.element("#checker-warnings").textContent, "Warning: deadlock");
  assert.equal(app.element("#checker-warnings").hidden, false);
  assert.equal(app.element("#output-title").textContent, "Counterexample");
  assert.match(app.element("#output-content").textContent, /States:/);
  assert.equal(app.element("#output-dialog").open, true);
  await app.element("#done-output").emit("click");
  await app.element("#show-counterexample").emit("click");
  assert.equal(app.element("#output-dialog").open, true);
});

test("natural strategy verification can generate models directly", async () => {
  const app = createApp();
  app.editor.type("FORMULA: <<A>><>(x == 1)\nAgent A:\ninit q0");
  await app.element("#done-editing").emit("click");
  app.element("#natural-strategy").checked = true;
  await app.element("#natural-strategy").emit("change");
  app.responseData.natural_strategy = "x == 0 --> go\nComplexity after reduction: 1";
  await app.element("#verify").emit("click");
  assert.equal(app.requests[0].action, "verify");
  assert.equal(app.requests[0].naturalStrategy, "1");
  assert.equal(app.element("#graph-select").disabled, false);
  assert.match(app.element("#output-content").textContent, /x == 0 --> go/);
});

test("verification output dialogs and epsilon changes invalidate stale results", async () => {
  const app = createApp();
  app.editor.type("Agent A:\ninit q0");
  await app.element("#generate").emit("click");
  app.element("#natural-strategy").checked = true;
  await app.element("#natural-strategy").emit("change");
  assert.equal(app.element("#on-the-fly").disabled, true);
  app.element("#counterexample").checked = true;
  app.responseData.result = false;
  app.responseData.natural_strategy = "No natural strategy present.";
  app.responseData.counterexample = "States:\nq0";
  await app.element("#verify").emit("click");
  assert.equal(app.requests[1].naturalStrategy, "1");
  assert.equal(app.requests[1].counterexample, "1");
  assert.equal(app.element("#output-title").textContent, "Natural strategy");
  assert.equal(app.element("#output-content").textContent, "No natural strategy present.");
  assert.equal(app.element("#output-dialog").open, true);
  await app.element("#done-output").emit("click");
  await app.element("#show-counterexample").emit("click");
  assert.equal(app.element("#output-title").textContent, "Counterexample");
  app.element("#formula").value = "modified formula";
  await app.element("#formula").emit("input");
  assert.equal(app.element("#output-dialog").open, false);
  assert.equal(app.element("#show-natural-strategy").hidden, true);
  assert.equal(app.element("#show-counterexample").hidden, true);
  app.element("#epsilon").checked = true;
  await app.element("#epsilon").emit("change");
  assert.equal(app.element("#formula").value, "modified formula");
  assert.equal(app.element("#graph-select").disabled, true);
  await app.element("#generate").emit("click");
  assert.equal(app.requests[2].epsilon, "1");
});

test("on-the-fly verification preserves an existing graph without stale strategy markings", async () => {
  const app = createApp();
  app.editor.type("Agent A:\ninit q0");
  await app.element("#generate").emit("click");
  app.responseGraphs[0].edges[0].data.kind = "strategy";
  app.element("#on-the-fly").checked = true;
  await app.element("#on-the-fly").emit("change");
  assert.equal(app.responseGraphs[0].edges[0].data.kind, "normal");
  app.responseData.graphs = [];
  await app.element("#verify").emit("click");
  assert.equal(app.element("#graph-select").disabled, false);
  assert.equal(app.element("#state-count").textContent, "3");
  assert.match(app.element("#result").textContent, /no strategy graph was generated/);
});

test("run times use checker measurements and follow result validity", async () => {
  const app = createApp();
  app.editor.type("Agent A:\ninit q0");
  app.graph.layoutDelay = 25;
  await app.element("#generate").emit("click");
  assert.equal(app.element("#generation-time").textContent, "0.123 s");
  assert.equal(app.element("#verification-time").textContent, "—");

  app.responseData.checker_seconds = 2.3456;
  await app.element("#verify").emit("click");
  assert.equal(app.element("#generation-time").textContent, "0.123 s");
  assert.equal(app.element("#verification-time").textContent, "2.346 s");
  assert.match(app.element("#verification-time-label").textContent, /includes generation/);

  app.element("#graph-select").value = "local";
  await app.element("#graph-select").emit("change");
  assert.equal(app.element("#generation-time").textContent, "0.123 s");
  assert.equal(app.element("#verification-time").textContent, "2.346 s");
  await app.element("#formula").emit("input");
  assert.equal(app.element("#verification-time").textContent, "—");
  assert.equal(app.element("#generation-time").textContent, "0.123 s");
  app.element("#on-the-fly").checked = true;
  await app.element("#on-the-fly").emit("change");
  app.responseData.checker_seconds = 0.0004;
  await app.element("#verify").emit("click");
  assert.equal(app.element("#verification-time").textContent, "< 0.001 s");
  assert.match(app.element("#verification-time-label").textContent, /on-the-fly/);
  app.element("#epsilon").checked = true;
  await app.element("#epsilon").emit("change");
  assert.equal(app.element("#generation-time").textContent, "—");
  assert.equal(app.element("#verification-time").textContent, "—");
  app.responseData.checker_seconds = 1;
  await app.element("#generate").emit("click");
  app.editor.type("Agent A:\ninit q1");
  assert.equal(app.element("#generation-time").textContent, "—");
  assert.equal(app.element("#verification-time").textContent, "—");
});

test("invalid checker timing is reported rather than displayed", async () => {
  const app = createApp();
  app.editor.type("Agent A:\ninit q0");
  for (const timing of [undefined, -1, Infinity, "1"]) {
    app.responseData.checker_seconds = timing;
    await app.element("#generate").emit("click");
    assert.match(app.element("#error").textContent, /valid run time/);
    assert.equal(app.element("#generation-time").textContent, "—");
  }
});

test("non-JSON server errors report the HTTP status instead of a JSON parser error", async () => {
  const app = createApp();
  app.editor.type("Agent A:\ninit q0");
  app.context.fetch = async () => ({
    ok: false, status: 502,
    async json() { throw new SyntaxError("Unexpected token '<'"); },
  });
  await app.element("#generate").emit("click");
  assert.match(app.element("#error").textContent, /invalid response \(HTTP 502\)/);
  assert.equal(app.element("#generate").disabled, false);
});

test("statistics follow the selected model and clear when its specification changes", async () => {
  const app = createApp();
  app.editor.type("Agent A:\ninit q0");
  await app.element("#generate").emit("click");
  assert.equal(app.element("#state-count").textContent, "3");
  assert.equal(app.element("#transition-count").textContent, "3");
  assert.equal(app.element("#agent-count").textContent, "2");

  app.element("#graph-select").value = "local";
  await app.element("#graph-select").emit("change");
  assert.equal(app.element("#state-count").textContent, "2");
  assert.equal(app.element("#transition-count").textContent, "2");
  assert.equal(app.element("#agent-count").textContent, "2");

  app.element("#graph-select").value = "local-2";
  await app.element("#graph-select").emit("change");
  assert.equal(app.element("#state-count").textContent, "1");
  assert.equal(app.element("#transition-count").textContent, "0");
  assert.equal(app.element("#agent-count").textContent, "2");

  app.element("#graph-select").value = "local";
  await app.element("#graph-select").emit("change");
  app.responseGraphs[1].nodes.push({ data: { id: "c" } });
  app.responseGraphs[1].edges.pop();
  await app.element("#verify").emit("click");
  assert.equal(app.element("#state-count").textContent, "3");
  assert.equal(app.element("#transition-count").textContent, "1");
  assert.equal(app.element("#agent-count").textContent, "2");

  app.editor.type("Changed specification");
  for (const id of ["#state-count", "#transition-count", "#agent-count"]) {
    assert.equal(app.element(id).textContent, "—");
  }
});

test("selected layout is applied, reapplied and preserved across model switches", async () => {
  const app = createApp();
  app.editor.type("Agent A:\ninit q0");
  await app.element("#generate").emit("click");
  assert.equal(app.layouts[0].options.name, "breadthfirst");
  assert.equal(app.layouts[0].options.directed, true);
  assert.deepEqual(app.layouts[0].options.roots.ids, ["cyclic", "root"]);

  app.element("#layout-select").value = "cose";
  await app.element("#layout-select").emit("change");
  assert.equal(app.layouts[1].options.name, "cose");
  assert.equal(app.layouts[1].busy, true);
  assert.equal(app.element("#layout-select").disabled, false);
  await app.element("#layout").emit("click");
  assert.equal(app.layouts[2].options.name, "cose");

  for (const name of ["circle", "grid"]) {
    app.element("#layout-select").value = name;
    await app.element("#layout-select").emit("change");
    assert.equal(app.layouts.at(-1).options.name, name);
  }
  app.element("#graph-select").value = "local";
  await app.element("#graph-select").emit("change");
  assert.equal(app.layouts.at(-1).options.name, "grid");
  assert.equal(app.requests.length, 1);

  app.graph.failLayout = true;
  await app.element("#layout").emit("click");
  assert.match(app.element("#error").textContent, /Could not arrange model: layout failed/);
  assert.equal(app.element("#layout-select").disabled, false);
  assert.equal(app.element("#loading").hidden, true);
});

test("reset positions restores the last layout without rerunning it", async () => {
  const app = createApp();
  assert.equal(app.element("#reset-positions").disabled, true);
  app.editor.type("Agent A:\ninit q0");
  await app.element("#generate").emit("click");
  assert.equal(app.element("#reset-positions").disabled, false);
  const nodes = app.graph.nodes();
  nodes[0].position({ x: 99, y: 77 });
  await app.element("#reset-positions").emit("click");
  assert.deepEqual(nodes[0].position(), { x: 0, y: 0 });
  assert.equal(app.layouts.length, 1);
  assert.equal(app.graph.fitCount, 1);

  app.graph.nextLayoutPositions = [{ x: 42, y: 24 }, { x: 30, y: 40 }, { x: 50, y: 60 }];
  app.element("#layout-select").value = "cose";
  await app.element("#layout-select").emit("change");
  nodes[0].position({ x: -1, y: -2 });
  await app.element("#reset-positions").emit("click");
  assert.deepEqual(nodes[0].position(), { x: 42, y: 24 });
  assert.equal(app.layouts.length, 2);

  app.element("#graph-select").value = "local";
  await app.element("#graph-select").emit("change");
  const localNodes = app.graph.nodes();
  localNodes[0].position({ x: 100, y: 200 });
  await app.element("#reset-positions").emit("click");
  assert.deepEqual(localNodes[0].position(), { x: 0, y: 0 });
  app.editor.type("Changed specification");
  assert.equal(app.element("#reset-positions").disabled, true);
});

test("reset positions restores real Cytoscape nodes and readjusts self-loops", async t => {
  const app = createApp();
  const cytoscape = require("cytoscape");
  let instance;
  app.context.cytoscape = options => {
    instance = cytoscape({ ...options, container: undefined, headless: true, styleEnabled: true });
    return instance;
  };
  t.after(() => { if (instance) instance.destroy(); });
  app.responseGraphs[0].nodes = ["a", "b"].map(id => ({ data: { id, label: id, details: id } }));
  app.responseGraphs[0].edges = [
    { data: { id: "edge", source: "a", target: "b", label: "edge", kind: "normal" } },
  ];
  app.editor.type("Agent A:\ninit q0");
  await app.element("#generate").emit("click");
  assert.equal(app.element("#error").textContent, "");
  const b = instance.getElementById("b");
  const initial = { ...b.position() };
  // Cytoscape runs outside the VM and requires position objects from its own realm.
  app.context.hostPosition = position => ({ ...position });
  vm.runInNewContext("layoutPositions = new Map([...layoutPositions].map(([id, position]) => [id, hostPosition(position)]))", app.context);
  app.context.adjustCount = 0;
  vm.runInNewContext("adjustLoops = () => { adjustCount++; }", app.context);
  b.position({ x: initial.x + 123, y: initial.y - 456 });
  await app.element("#reset-positions").emit("click");
  assert.equal(app.element("#error").textContent, "");
  assert.deepEqual(b.position(), initial);
  assert.equal(app.context.adjustCount, 1);
});

test("exports selected graph images and reconstructed DOT, and disables export on reset", async () => {
  const app = createApp();
  assert.equal(app.element("#export-graph").disabled, true);
  app.editor.type("Agent A:\ninit q0");
  const local = app.responseGraphs[1];
  local.name = "Agent / A";
  local.nodes[0].data = { id: 'a"\\', label: "A", details: "line 1\nline 2", initial: true };
  local.nodes[1].data = { id: "b", label: "B", details: "B" };
  local.edges = [
    { data: { source: 'a"\\', target: "b", label: 'go "now"', kind: "strategy" } },
    { data: { source: 'a"\\', target: "b", label: "other", kind: "shared" } },
  ];
  await app.element("#generate").emit("click");
  assert.equal(app.element("#export-graph").disabled, false);
  await app.element("#export-graph").emit("click");
  assert.equal(app.downloads[0].type, "image/png");
  assert.equal(app.downloads[1].name, "global-model.png");
  assert.equal(app.graph.exportOptions.full, true);

  app.element("#graph-select").value = "local";
  await app.element("#graph-select").emit("change");
  app.element("#export-format").value = "svg";
  await app.element("#export-graph").emit("click");
  assert.equal(await app.downloads[2].text(), "<svg></svg>");
  assert.equal(app.downloads[3].name, "Agent-A-local-model.svg");
  app.element("#export-format").value = "dot";
  await app.element("#export-graph").emit("click");
  const dot = await app.downloads[4].text();
  assert.match(dot, /"a\\"\\\\" \[label="A", tooltip="line 1\\nline 2", shape="box"/);
  assert.match(dot, /label="go \\"now\\"", color="#e35d55"/);
  assert.match(dot, /label="other", color="#648fc4"/);
  assert.equal((dot.match(/ -> /g) || []).length, 2);
  assert.equal(app.downloads[5].name, "Agent-A-local-model.dot");

  app.editor.type("Agent B:\ninit q0");
  assert.equal(app.element("#export-graph").disabled, true);
  assert.equal(app.element("#export-format").disabled, true);
});

test("reports export errors and restores the SVG renderer", async () => {
  const app = createApp();
  app.editor.type("Agent A:\ninit q0");
  await app.element("#generate").emit("click");
  app.element("#export-format").value = "svg";
  const renderer = app.graph.renderer();
  const usePaths = renderer.usePaths;
  renderer.drawElements = () => { throw new Error("render failed"); };
  await app.element("#export-graph").emit("click");
  assert.equal(renderer.usePaths, usePaths);
  assert.match(app.element("#error").textContent, /Could not export model: render failed/);
  assert.equal(app.downloads.length, 0);
});

test("DOT exports original states and transitions rather than grouped elements", () => {
  const app = createApp();
  const nodes = Array.from({ length: 1001 }, (_, i) => ({ data: {
    id: `${i}`, label: `${i}`, details: `state ${i}`, initial: i === 0,
  } }));
  const edges = Array.from({ length: 1000 }, (_, i) => ({ data: {
    source: `${i}`, target: `${i + 1}`, label: "go", kind: "normal",
  } }));
  const dot = app.context.graphAsDot({ nodes, edges });
  assert.equal((dot.match(/ -> /g) || []).length, 1000);
  assert.equal((dot.match(/tooltip=/g) || []).length, 1001);
  assert.doesNotMatch(dot, /grouped|states"/);
});

test("self-loops avoid incident edges and update after a neighboring node moves", () => {
  const frames = [];
  const app = createApp(callback => frames.push(callback));
  const positions = { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, c: { x: 0, y: -100 }, d: { x: 200, y: 200 } };
  const styles = new Map();
  const elements = {
    a: { position: () => positions.a },
    b: { position: () => positions.b },
    c: { position: () => positions.c },
    d: { position: () => positions.d },
    loop: { style: value => styles.set("loop", value) },
    loop2: { style: value => styles.set("loop2", value) },
    isolated: { style: value => styles.set("isolated", value) },
    out: { sourceEndpoint: () => ({ x: positions.b.x / 5, y: positions.b.y / 5 }) },
    incoming: { targetEndpoint: () => ({ x: positions.c.x / 5, y: positions.c.y / 5 }) },
  };
  let onDragFree;
  const instance = {
    getElementById: id => elements[id],
    batch: callback => callback(),
    on: (_event, _selector, handler) => { onDragFree = handler; },
    destroyed: () => false,
  };
  const graph = {
    nodes: [{}, {}, {}, {}],
    edges: [
      { data: { id: "loop", source: "a", target: "a" } },
      { data: { id: "loop2", source: "a", target: "a" } },
      { data: { id: "isolated", source: "d", target: "d" } },
      { data: { id: "out", source: "a", target: "b" } },
      { data: { id: "incoming", source: "c", target: "a" } },
    ],
  };
  const adjust = app.context.setupLoopAdjustment(instance, graph);
  adjust();
  const direction = () => parseFloat(styles.get("loop")["loop-direction"]);
  const outside = () => {
    const style = styles.get("loop");
    const angle = direction() * Math.PI / 180;
    return style["text-margin-x"] * Math.sin(angle) - style["text-margin-y"] * Math.cos(angle);
  };
  assert.ok(Math.abs(direction() - 225) < 0.001);
  assert.ok(outside() > 10);
  assert.equal(styles.get("loop2")["loop-direction"], styles.get("loop")["loop-direction"]);
  assert.equal(styles.has("isolated"), false);
  positions.b = { x: -100, y: 0 };
  elements.out.sourceEndpoint = () => ({ x: NaN, y: NaN });
  onDragFree({ target: { id: () => "b" } });
  onDragFree({ target: { id: () => "c" } });
  assert.equal(frames.length, 1);
  frames[0]();
  assert.ok(Math.abs(direction() - 135) < 0.001);
  assert.ok(outside() > 10);
});

test("default loop labels are offset outward without changing ordinary edge labels", async () => {
  const app = createApp();
  app.editor.type("Agent A:\ninit q0");
  await app.element("#generate").emit("click");
  const cy = require("cytoscape")({
    headless: true, styleEnabled: true, style: app.graph.styles,
    elements: [
      { data: { id: "a" } }, { data: { id: "b" } },
      { data: { id: "loop", source: "a", target: "a", label: "loop" } },
      { data: { id: "edge", source: "a", target: "b", label: "edge" } },
    ],
  });
  const loop = cy.getElementById("loop");
  const angle = loop.pstyle("loop-direction").pfValue;
  const x = loop.pstyle("text-margin-x").pfValue;
  const y = loop.pstyle("text-margin-y").pfValue;
  assert.ok(x * Math.sin(angle) - y * Math.cos(angle) > 10);
  assert.equal(cy.getElementById("edge").pstyle("text-margin-y").pfValue, -14);
  cy.destroy();
});

test("initial states are visually distinct and identified in details across model switches", async () => {
  const app = createApp();
  app.responseGraphs[0].nodes[0].data.initial = true;
  app.responseGraphs[1].nodes[0].data.initial = true;
  app.editor.type("Agent A:\ninit q0");
  await app.element("#generate").emit("click");
  for (const id of ["global", "local"]) {
    app.element("#graph-select").value = id;
    await app.element("#graph-select").emit("change");
    const cy = require("cytoscape")({
      headless: true, styleEnabled: true, style: app.graph.styles,
      elements: app.responseGraphs.find(graph => graph.id === id).nodes.map(node => ({
        data: { ...node.data, label: node.data.id }
      })),
    });
    const initial = cy.getElementById("a");
    const ordinary = cy.getElementById("b");
    assert.equal(initial.pstyle("shape").value, "round-rectangle");
    assert.notEqual(initial.pstyle("border-color").strValue, ordinary.pstyle("border-color").strValue);
    app.graph.listeners["tap:node"]({ target: { id: () => "a", data: key => key === "initial" ? true : "{initial}" } });
    assert.match(app.element("#details").textContent, /^Initial state a/);
    app.graph.listeners["tap:node"]({ target: { id: () => "b", data: key => key === "initial" ? false : "{other}" } });
    assert.match(app.element("#details").textContent, /^State b/);
    cy.destroy();
  }
});

test("loop label offsets remain outside across all directions", () => {
  const app = createApp();
  for (let i = 0; i < 32; i++) {
    const angle = i * Math.PI / 16;
    const margins = app.context.loopLabelMargins(angle);
    const x = margins["text-margin-x"];
    const y = margins["text-margin-y"];
    assert.ok(x * Math.sin(angle) - y * Math.cos(angle) > 4.5);
    assert.ok(Math.abs(x * Math.cos(angle) + y * Math.sin(angle)) < 1e-9);
  }
});

test("self-loop adjustment is bounded by both graph size thresholds", () => {
  const app = createApp();
  const instance = { on() {} };
  const loop = { data: { id: "loop", source: "a", target: "a" } };
  const other = { data: { id: "other", source: "b", target: "c" } };
  const graph = { nodes: Array(500).fill({}), edges: [loop, ...Array(1499).fill(other)] };
  assert.equal(typeof app.context.setupLoopAdjustment(instance, graph), "function");
  assert.equal(app.context.setupLoopAdjustment(instance, { ...graph, nodes: Array(501).fill({}) }), null);
  assert.equal(app.context.setupLoopAdjustment(instance, { ...graph, edges: [...graph.edges, other] }), null);
});

test("self-loop adjustment limits geometry reads for highly connected states", () => {
  const app = createApp();
  let endpointReads = 0;
  let style;
  const elements = {
    a: { position: () => ({ x: 0, y: 0 }) },
    b: { position: () => ({ x: 100, y: 0 }) },
    loop: { style: value => { style = value; } },
    edge: { sourceEndpoint: () => { endpointReads++; return { x: 24, y: 0 }; } },
  };
  const instance = {
    getElementById: id => elements[id],
    batch: callback => callback(),
    on() {},
  };
  const graph = {
    nodes: [{}, {}],
    edges: [
      { data: { id: "loop", source: "a", target: "a" } },
      ...Array.from({ length: 201 }, () => ({ data: { id: "edge", source: "a", target: "b" } })),
    ],
  };
  app.context.setupLoopAdjustment(instance, graph)();
  assert.equal(endpointReads, 100);
  assert.ok(Number.isFinite(parseFloat(style["loop-direction"])));
});

test("large-model groups preserve counts and reveal states and transitions on zoom", () => {
  const { context } = createApp();
  const graph = {
    nodes: Array.from({ length: 256 }, (_, i) => ({ data: { id: String(i), details: `state ${i}`, initial: i === 0 } })),
    edges: [
      { data: { id: "a", source: "0", target: "1", label: "first", kind: "shared" } },
      { data: { id: "b", source: "0", target: "1", label: "second", kind: "shared" } },
      { data: { id: "c", source: "0", target: "16", label: "strategy", kind: "strategy" } },
    ],
  };
  const model = context.createGroupedModel(graph);
  const overview = model.snapshot(0, null).elements;
  const groups = overview.filter(element => element.data.grouped && element.data.count === 16);
  assert.equal(groups.length, 16);
  assert.equal(groups[0].data.initial, true);
  assert.equal(groups[0].data.internal, 2);
  assert.equal(overview.find(element => element.data.kind === "strategy").data.count, 1);
  const zoomed = model.snapshot(3, { x1: 0, y1: 0, x2: 450, y2: 450 }).elements;
  assert.ok(zoomed.some(element => element.data.id === "0" && element.data.details === "state 0"));
  const parallel = zoomed.find(element => element.data.grouped && element.data.count === 2);
  assert.ok(parallel);
  assert.match(model.describeEdge(parallel.data), /first/);
  assert.match(model.describeEdge(parallel.data), /second/);
  assert.ok(zoomed.some(element => element.data.kind === "strategy"));
});

test("group identifiers cannot collide with state or transition identifiers", () => {
  const { context } = createApp();
  const graph = {
    nodes: Array.from({ length: 20 }, (_, i) => ({ data: { id: i === 0 ? "__stv_group_node_0_16" : String(i) } })),
    edges: [{ data: { id: "__stv_group__edge_0", source: "__stv_group_node_0_16", target: "19", kind: "normal" } }],
  };
  const elements = context.createGroupedModel(graph).snapshot(0, null).elements;
  assert.equal(new Set(elements.map(element => element.data.id)).size, elements.length);
});

test("aggregated parallel transitions can be inspected beyond the first page", () => {
  const { context } = createApp();
  const graph = {
    nodes: [{ data: { id: "a" } }, { data: { id: "b" } }],
    edges: Array.from({ length: 35 }, (_, i) => ({
      data: { id: `e${i}`, source: "a", target: "b", kind: "normal", label: `action-${i}` }
    })),
  };
  const model = context.createGroupedModel(graph);
  const edge = model.snapshot(3, null).elements.find(element => element.data.grouped);
  assert.match(model.describeEdge(edge.data), /Showing 1–30 of 35/);
  assert.match(model.describeEdge(edge.data, 30), /action-34/);
  assert.match(model.describeEdge(edge.data, 30), /Showing 31–35 of 35/);
});
