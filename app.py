import os
import json
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import pydot
from flask import Flask, abort, jsonify, render_template, request, send_from_directory
from werkzeug.exceptions import RequestEntityTooLarge


ROOT = Path(__file__).resolve().parent
EXAMPLES_DIR = ROOT / "examples"
CHECKER = ROOT / "model_checkers" / "stv_v2" / "stv"
CHECKER_V1 = ROOT / "model_checkers" / "stv_v1" / "stv.pyz"
MAX_INPUT_SIZE = 2 * 1024 * 1024
MAX_DOT_SIZE = 25 * 1024 * 1024
MAX_STV2_DOT_SIZE = 100 * 1024 * 1024
MAX_FORMULA_SIZE = 32 * 1024
MAX_OUTPUT_SIZE = 2 * 1024 * 1024
MAX_ASSUMPTIONS_SIZE = 16 * 1024 * 1024
TIMEOUT_SECONDS = 120
CONFIG_WARNING = "Warning: could not open the config file 'config.txt', using the defaults"

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 3 * MAX_INPUT_SIZE + 64 * 1024


class ModelError(Exception):
    pass


def dot_text(value):
    if not value:
        return ""
    if value.startswith('"') and value.endswith('"'):
        value = value[1:-1]
    return value.replace(r"\n", "\n").replace(r"\"", '"').replace(r"\\", "\\")


def parse_stv_graph(path, name, kind, checker):
    quoted = r'"(?:\\.|[^"\\])*"'
    identifier = rf'(?:{quoted}|[A-Za-z0-9_]+)'
    node_pattern = re.compile(rf'\s*({identifier})\[label=({quoted}), shape="(?:record|box)"\]\s*')
    edge_pattern = re.compile(rf'\s*({identifier})->({identifier})\[label=({quoted})(?:, color=({quoted}))?\]\s*')
    nodes, edges = [], []
    try:
        with path.open(encoding="utf-8") as source:
            header = [next(source, "").strip() for _ in range(14)]
            expected = [
                'edge[fontsize="10"]', 'node [', 'shape=circle,', 'width=auto,',
                'color="black",', 'fillcolor="#eeeeee",', 'style="filled,solid",',
                'fontsize=8,', 'fontname="Roboto"', ']', 'fontname=Consolas', 'layout=dot',
            ]
            if not header[0].startswith('digraph "') or not header[1].startswith('label="') or header[2:] != expected:
                raise ModelError(f"Could not parse the {name} graph: unexpected STV header.")
            closed = False
            for line in source:
                if line.strip() == "}":
                    closed = True
                    break
                match = edge_pattern.fullmatch(line)
                if match:
                    source_id, target_id, label, color = match.groups()
                    color = dot_text(color).lower()
                    edges.append({"data": {
                        "id": f"edge-{len(edges)}", "source": dot_text(source_id),
                        "target": dot_text(target_id), "label": dot_text(label),
                        "kind": "strategy" if color == "red" else "shared" if color == "blue" else "normal",
                    }})
                    continue
                match = node_pattern.fullmatch(line)
                if not match:
                    raise ModelError(f"Could not parse the {name} graph: unexpected STV statement.")
                node_id, label = map(dot_text, match.groups())
                nodes.append({"data": {
                    "id": node_id, "label": node_id, "details": label or node_id,
                    "initial": node_id == "0" if kind == "local" or checker == "v1" else re.fullmatch(r"(?:0;)+", node_id) is not None,
                }})
            if not closed or any(line.strip() for line in source):
                raise ModelError(f"Could not parse the {name} graph: incomplete STV graph.")
    except UnicodeError as exc:
        raise ModelError(f"Could not parse the {name} graph: {exc}") from exc
    ids = {node["data"]["id"] for node in nodes}
    if not nodes:
        raise ModelError(f"The {name} graph contains no states.")
    if len(ids) != len(nodes) or any(edge["data"]["source"] not in ids or edge["data"]["target"] not in ids for edge in edges):
        raise ModelError(f"The {name} graph contains duplicate or missing states.")
    return {"id": path.name, "name": name, "kind": kind, "nodes": nodes, "edges": edges}


def parse_graph(path, name, kind, *, checker="v2"):
    try:
        with path.open(encoding="utf-8") as source:
            first = source.readline()
            second = source.readline()
    except UnicodeError as exc:
        raise ModelError(f"Could not parse the {name} graph: {exc}") from exc
    if first.startswith('digraph "') and second.lstrip().startswith(('label="GlobalModel of ', 'label="LocalModel of ')):
        limit = MAX_STV2_DOT_SIZE if checker == "v2" else MAX_DOT_SIZE
        if path.stat().st_size > limit:
            raise ModelError(f"The {name} graph exceeds the {limit // (1024 * 1024)} MB display limit.")
        return parse_stv_graph(path, name, kind, checker)
    if path.stat().st_size > MAX_DOT_SIZE:
        raise ModelError(f"The {name} graph is too large to display.")
    try:
        graphs = pydot.graph_from_dot_file(str(path), encoding="utf-8")
    except (ValueError, TypeError, UnicodeError) as exc:
        raise ModelError(f"Could not parse the {name} graph: {exc}") from exc
    if not graphs or len(graphs) != 1:
        raise ModelError(f"Could not parse the {name} graph.")
    graph = graphs[0]
    nodes = []
    for node in graph.get_nodes():
        node_id = dot_text(node.get_name())
        if node_id in {"node", "edge", "graph", "", r"\n"}:
            continue
        nodes.append({
            "data": {
                "id": node_id,
                "label": node_id,
                "details": dot_text(node.get_label()) or node_id,
                "initial": (kind == "local" and node_id == "0") or (
                    kind == "global" and (
                        node_id == "0" if checker == "v1" else re.fullmatch(r"(?:0;)+", node_id) is not None
                    )
                ),
            }
        })
    edges = []
    for index, edge in enumerate(graph.get_edges()):
        color = dot_text(edge.get_color()).lower()
        edges.append({
            "data": {
                "id": f"edge-{index}",
                "source": dot_text(edge.get_source()),
                "target": dot_text(edge.get_destination()),
                "label": dot_text(edge.get_label()),
                "kind": "strategy" if color == "red" else "shared" if color == "blue" else "normal",
            }
        })
    if not nodes:
        raise ModelError(f"The {name} graph contains no states.")
    ids = {node["data"]["id"] for node in nodes}
    if any(edge["data"]["source"] not in ids or edge["data"]["target"] not in ids for edge in edges):
        raise ModelError(f"The {name} graph contains transitions with missing states.")
    return {"id": path.name, "name": name, "kind": kind, "nodes": nodes, "edges": edges}


def extract_formula(specification):
    match = re.search(
        r"^[ \t]*FORMULA[ \t]*:[ \t]*(.*?)(?=^[ \t]*Agent[ \t]+[^\r\n:]+[ \t]*:|\Z)",
        specification,
        re.MULTILINE | re.DOTALL,
    )
    return match.group(1).strip() if match else ""


def replace_formula(specification, formula):
    pattern = r"^[ \t]*FORMULA[ \t]*:[ \t]*.*?(?=^[ \t]*Agent[ \t]+[^\r\n:]+[ \t]*:|\Z)"
    replacement = f"FORMULA: {formula}\n\n"
    if re.search(pattern, specification, re.MULTILINE | re.DOTALL):
        return re.sub(pattern, lambda _: replacement, specification, count=1, flags=re.MULTILINE | re.DOTALL)
    return specification.rstrip() + "\n\n" + replacement


def requires_v1(specification):
    return re.search(r"^[ \t]*(?:SEMANTICS[ \t]*:|Group[ \t]+[^\r\n:]+[ \t]*:)", specification, re.MULTILINE) is not None


SYNCHRONOUS_FORMULAS = {
    "tianji": "<<TianJi>> F win",
    "castles": "<<c0>> F defeated_2",
    "bridge": "<<N>> F win",
}


def synchronous_arguments(model, form):
    fields = {
        "tianji": ("horses",),
        "castles": ("castle_sizes", "castle_life"),
        "bridge": ("cards_available", "end_cards", "hand_north", "hand_east", "hand_south", "hand_west"),
    }
    if model not in fields:
        raise ModelError("Choose a valid synchronous model.")
    if any(form.get(name) is not None for name in set().union(*fields.values()) - set(fields[model])):
        raise ModelError("Parameters for other synchronous models are not allowed.")
    arguments = []
    for name in fields[model]:
        value = form.get(name, "").strip()
        parts = re.split(r"[\s,]+", value) if value else []
        expected = 3 if name.startswith("castle_") else None if name.startswith("hand_") else 1
        if not parts or (expected is not None and len(parts) != expected) or any(
            not re.fullmatch(r"[0-9]{1,6}", part) for part in parts
        ):
            raise ModelError(f"Invalid value for {name.replace('_', ' ')}.")
        if name.startswith("hand_"):
            arguments.extend(["--hand", ",".join(parts)])
        else:
            arguments.extend(["--" + name.replace("_", "-"), *parts])
    return arguments


def generate_assumptions(content):
    if not CHECKER_V1.is_file():
        raise ModelError(f"Model checker not found: {CHECKER_V1}")
    with tempfile.TemporaryDirectory(prefix="stv-assumptions-") as directory:
        workdir = Path(directory)
        (workdir / "model.stv").write_bytes(content)
        try:
            with tempfile.TemporaryFile(mode="w+b") as output:
                completed = subprocess.run(
                    [sys.executable, str(CHECKER_V1.resolve()), "model.stv", "--generate-assumptions", "output"],
                    cwd=workdir, stdout=output, stderr=subprocess.STDOUT,
                    timeout=TIMEOUT_SECONDS, check=False,
                )
                output.seek(0)
                log = output.read(MAX_OUTPUT_SIZE + 1)
        except subprocess.TimeoutExpired as exc:
            raise ModelError(f"Model checker timed out after {TIMEOUT_SECONDS} seconds.") from exc
        except OSError as exc:
            raise ModelError(f"Could not run model checker: {exc}") from exc
        if len(log) > MAX_OUTPUT_SIZE:
            raise ModelError("The model checker output exceeds the 2 MB limit.")
        if completed.returncode:
            raise ModelError(f"Model checker failed (exit {completed.returncode}):\n{log.decode('utf-8', errors='replace').strip()}")
        output_dir = workdir / "output"
        paths = sorted(output_dir.glob("model-*.stv"))
        if not paths or not any(path.name == "model-global.stv" for path in paths):
            raise ModelError("The checker did not produce the expected assumption specifications.")
        try:
            if sum(path.stat().st_size for path in paths) > MAX_ASSUMPTIONS_SIZE:
                raise ModelError("The generated specifications exceed the 16 MB total limit.")
            specifications = []
            for path in paths:
                if path.stat().st_size > MAX_INPUT_SIZE:
                    raise ModelError("A generated specification exceeds the 2 MB limit.")
                text = path.read_bytes().decode("utf-8")
                specifications.append({"name": path.name, "content": text})
        except (OSError, UnicodeError) as exc:
            raise ModelError(f"Could not read generated specification: {exc}") from exc
        return specifications


def run_bisimulation(contents):
    if not CHECKER_V1.is_file():
        raise ModelError(f"Model checker not found: {CHECKER_V1}")
    with tempfile.TemporaryDirectory(prefix="stv-bisimulation-") as directory:
        workdir = Path(directory)
        for name, content in zip(("first.stv", "second.stv", "mapping.txt"), contents):
            (workdir / name).write_bytes(content)
        try:
            with tempfile.TemporaryFile(mode="w+b") as output:
                completed = subprocess.run(
                    [sys.executable, str(ROOT / "bisimulation_worker.py"), str(CHECKER_V1.resolve())],
                    cwd=workdir, stdout=output, stderr=subprocess.STDOUT,
                    timeout=TIMEOUT_SECONDS, check=False,
                )
                output.seek(0)
                log = output.read(MAX_OUTPUT_SIZE + 1)
        except subprocess.TimeoutExpired as exc:
            raise ModelError(f"Model checker timed out after {TIMEOUT_SECONDS} seconds.") from exc
        except OSError as exc:
            raise ModelError(f"Could not run model checker: {exc}") from exc
        if len(log) > MAX_OUTPUT_SIZE:
            raise ModelError("The model checker output exceeds the 2 MB limit.")
        if completed.returncode:
            raise ModelError(f"Bisimulation check failed:\n{log.decode('utf-8', errors='replace').strip()}")
        try:
            result_path = workdir / "result.json"
            if result_path.stat().st_size > MAX_ASSUMPTIONS_SIZE:
                raise ModelError("The state mapping exceeds the 16 MB display limit.")
            result = json.loads(result_path.read_text(encoding="utf-8"))
            graphs = [parse_graph(workdir / f"model-{i}.dot", f"Model {i + 1}", "global", checker="v1")
                      for i in range(2)]
        except (OSError, UnicodeError, ValueError) as exc:
            raise ModelError(f"Could not read bisimulation output: {exc}") from exc
        result["graphs"] = graphs
        return result


def run_checker(content, verify, formula=None, *, on_the_fly=False, epsilon=False, counterexample=False,
                natural_strategy=False, checker="v2", algorithm="fixpoint", reduce=False, reduction_vars=(),
                synchronous=None, synchronous_args=()):
    if checker not in {"v1", "v2"}:
        raise ModelError("Unknown model checker.")
    if synchronous and (checker != "v1" or synchronous not in SYNCHRONOUS_FORMULAS or content or formula is not None or reduce or reduction_vars):
        raise ModelError("Synchronous models require STV v1 and do not support specifications, formula overrides or reduction.")
    if checker == "v2" and requires_v1(content.decode("utf-8")):
        raise ModelError("Specifications with SEMANTICS or Group headers require STV v1.")
    if checker == "v1" and (on_the_fly or epsilon or counterexample or natural_strategy):
        raise ModelError("The selected options are not supported by STV v1.")
    if checker == "v2" and (reduce or reduction_vars or algorithm != "fixpoint"):
        raise ModelError("The selected options are only supported by STV v1.")
    if algorithm not in {"fixpoint", "domino"}:
        raise ModelError("Invalid verification algorithm.")
    if reduction_vars and not reduce:
        raise ModelError("Reduction variables require partial-order reduction.")
    if any(not re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]*", name) for name in reduction_vars):
        raise ModelError("Reduction variables must be valid identifiers.")
    if on_the_fly and (not verify or natural_strategy):
        raise ModelError("On-the-fly verification cannot be combined with natural strategy generation.")
    if not verify and (counterexample or natural_strategy):
        raise ModelError("Counterexamples and natural strategies require verification.")
    executable = CHECKER_V1 if checker == "v1" else Path(os.environ.get("STV_CHECKER", str(CHECKER)))
    if not executable.is_file():
        raise ModelError(f"Model checker not found: {executable}")
    with tempfile.TemporaryDirectory(prefix="stv-web-") as directory:
        workdir = Path(directory)
        if checker == "v1" and formula is not None:
            content = replace_formula(content.decode("utf-8"), formula).encode("utf-8")
        if checker == "v2":
            content = content.replace(b"\r\n", b"\n").replace(b"\r", b"\n")
        if not synchronous:
            (workdir / "model.txt").write_bytes(content)
        if checker == "v1":
            command = [sys.executable, str(executable.resolve())]
            command.extend(["--synchronous", synchronous, *synchronous_args] if synchronous else ["model.txt"])
            command.extend(["--dot-dir", "."])
            if verify:
                command.extend(["--verify", "--algorithm", algorithm])
            if reduce:
                command.append("--reduce")
                for name in reduction_vars:
                    command.extend(["--reduction-var", name])
        else:
            mode = "2" if on_the_fly else "3" if verify else "1"
            command = [str(executable.resolve()), "-f", "model.txt", "-m", mode]
            if not on_the_fly:
                command.append("--OUTPUT_DOT_FILES")
            if epsilon:
                command.append("--ADD_EPSILON_TRANSITIONS")
            if counterexample:
                command.append("--COUNTEREXAMPLE")
            if natural_strategy:
                command.append("--NATURAL_STRATEGY")
            if verify and formula is not None:
                command.extend(["--OVERWRITE_FORMULA", f"FORMULA: {formula}"])
        try:
            with tempfile.TemporaryFile(mode="w+b") as output:
                started = time.perf_counter()
                completed = subprocess.run(
                    command,
                    cwd=workdir,
                    stdout=output,
                    stderr=subprocess.STDOUT,
                    timeout=TIMEOUT_SECONDS,
                    check=False,
                )
                checker_seconds = time.perf_counter() - started
                output.seek(0)
                output_bytes = output.read(MAX_OUTPUT_SIZE + 1)
        except subprocess.TimeoutExpired as exc:
            raise ModelError(f"Model checker timed out after {TIMEOUT_SECONDS} seconds.") from exc
        except OSError as exc:
            raise ModelError(f"Could not run model checker: {exc}") from exc
        if len(output_bytes) > MAX_OUTPUT_SIZE:
            raise ModelError("The model checker output exceeds the 2 MB limit.")
        log = output_bytes.decode("utf-8", errors="replace")
        if completed.returncode != 0:
            raise ModelError(f"Model checker failed (exit {completed.returncode}):\n{log.strip()}")

        warnings = [line for line in log.splitlines() if line.startswith("Warning:") and line != CONFIG_WARNING]
        result_log = "\n".join(line for line in log.splitlines() if not line.startswith("Warning:"))
        result = None
        strategy_text = None
        counterexample_text = None
        verification_details = None
        if verify:
            if checker == "v1":
                pattern = r"^Verdict: (true|false|inconclusive)[ \t]*$" if algorithm == "fixpoint" else r"^Domino DFS: (True|False);"
                match = re.search(pattern, result_log, re.MULTILINE)
                if not match:
                    raise ModelError(f"The checker did not report a valid verification result:\n{log.strip()}")
                verdict = match.group(1).lower()
                result = None if verdict == "inconclusive" else verdict == "true"
                verification_details = "\n".join(
                    line for line in result_log.splitlines()
                    if line.startswith(("Upper approximation", "Lower approximation", "Domino DFS", "Strategy (", "  "))
                )
                output_text = ""
            else:
                match = re.search(r"^Verification result:[ \t]*(\S+)[ \t]*$", result_log, re.MULTILINE)
                if not match or match.group(1) not in {"TRUE", "FALSE"}:
                    raise ModelError(f"The checker did not report a TRUE or FALSE verification result:\n{log.strip()}")
                result = match.group(1) == "TRUE"
                output_text = result_log[match.end():].strip()
            if natural_strategy:
                if result:
                    if not output_text:
                        raise ModelError("The checker did not report the requested natural strategy.")
                    strategy_text = output_text
                else:
                    marker = re.search(r"(?m)^No natural strategy present\.[ \t]*$", output_text)
                    if not marker:
                        raise ModelError(f"The checker did not report the requested natural strategy:\n{log.strip()}")
                    strategy_text = marker.group(0).strip()
                    output_text = (output_text[:marker.start()] + output_text[marker.end():]).strip()
            if counterexample and not result:
                counterexample_text = output_text or None

        if on_the_fly:
            return {
                "graphs": [], "result": result, "natural_strategy": strategy_text,
                "counterexample": counterexample_text, "warnings": warnings,
                "checker_seconds": checker_seconds,
            }

        global_path = workdir / f"{synchronous or 'model'}-GlobalModel.dot"
        local_paths = sorted(workdir.glob("model-LocalModel_*.dot"))
        if not global_path.is_file() or (not synchronous and not local_paths):
            expected = "global model" if synchronous else "global and local models"
            raise ModelError(f"The checker did not produce the expected {expected}.\n{log.strip()}")
        def read_graph(path, name, kind):
            if checker == "v1":
                return parse_graph(path, name, kind, checker="v1")
            return parse_graph(path, name, kind)

        graphs = [read_graph(global_path, "Global model", "global")]
        graphs.extend(
            read_graph(path, path.stem.removeprefix("model-LocalModel_"), "local")
            for path in local_paths
        )
        if result is not True:
            for graph in graphs:
                for edge in graph["edges"]:
                    if edge["data"]["kind"] == "strategy":
                        edge["data"]["kind"] = "normal"
        return {
            "graphs": graphs, "result": result, "natural_strategy": strategy_text,
            "counterexample": counterexample_text, "warnings": warnings,
            "checker_seconds": checker_seconds, "verification_details": verification_details,
        }


@app.get("/")
def index():
    return render_template("index.html", examples=example_paths())


def example_paths():
    root = EXAMPLES_DIR.resolve()
    return sorted(
        (path.relative_to(root).as_posix() for path in root.rglob("*")
         if path.is_file() and path.suffix.lower() in {".stv", ".txt"}
         and path.resolve().is_relative_to(root)),
        key=str.casefold,
    )


@app.get("/api/example")
def example():
    name = request.args.get("name", "")
    if name not in example_paths():
        return jsonify(error="Example not found. Reload the page to update the list."), 404
    try:
        with (EXAMPLES_DIR / name).open("rb") as source:
            content = source.read(MAX_INPUT_SIZE + 1)
        if len(content) > MAX_INPUT_SIZE:
            return jsonify(error="The example must be no larger than 2 MB."), 400
        text = content.decode("utf-8")
    except UnicodeDecodeError:
        return jsonify(error="The example must be UTF-8 text."), 400
    except OSError:
        app.logger.exception("Could not read example %s", name)
        return jsonify(error="Could not read the example. Reload the page and try again."), 500
    return jsonify(content=text)


@app.get("/assets/cytoscape.min.js")
def cytoscape():
    return send_from_directory(ROOT / "node_modules" / "cytoscape" / "dist", "cytoscape.min.js")


@app.get("/assets/canvas2svg.js")
def canvas2svg():
    return send_from_directory(ROOT / "node_modules" / "canvas2svg", "canvas2svg.js")


@app.get("/assets/codemirror/<filename>")
def codemirror_asset(filename):
    if filename not in {"codemirror.js", "codemirror.css"}:
        abort(404)
    return send_from_directory(ROOT / "node_modules" / "codemirror" / "lib", filename)


@app.post("/api/assumptions")
def assumptions():
    if request.form.get("checker") != "v1":
        return jsonify(error="Assume-guarantee reasoning requires STV v1."), 400
    upload = request.files.get("file")
    if not upload or not upload.filename:
        return jsonify(error="Choose an assumption specification file."), 400
    content = upload.stream.read(MAX_INPUT_SIZE + 1)
    if not content or len(content) > MAX_INPUT_SIZE:
        return jsonify(error="The file must be non-empty and no larger than 2 MB."), 400
    try:
        content.decode("utf-8")
    except UnicodeDecodeError:
        return jsonify(error="The assumption specification must be UTF-8 text."), 400
    try:
        return jsonify(specifications=generate_assumptions(content))
    except ModelError as exc:
        app.logger.warning("Assumption generation failed: %s", exc)
        return jsonify(error=str(exc)), 422


@app.post("/api/bisimulation")
def bisimulation():
    if request.form.get("checker") != "v1":
        return jsonify(error="A-bisimulation checking requires STV v1."), 400
    contents = []
    for name in ("first", "second", "mapping"):
        upload = request.files.get(name)
        if not upload or not upload.filename:
            return jsonify(error=f"Choose the {name} file."), 400
        content = upload.stream.read(MAX_INPUT_SIZE + 1)
        if not content or len(content) > MAX_INPUT_SIZE:
            return jsonify(error=f"The {name} file must be non-empty and no larger than 2 MB."), 400
        try:
            content.decode("utf-8")
        except UnicodeDecodeError:
            return jsonify(error=f"The {name} file must be UTF-8 text."), 400
        contents.append(content)
    try:
        return jsonify(run_bisimulation(contents))
    except ModelError as exc:
        app.logger.warning("Bisimulation request failed: %s", exc)
        return jsonify(error=str(exc)), 422


@app.post("/api/models")
def models():
    upload = request.files.get("file")
    action = request.form.get("action")
    synchronous = request.form.get("synchronous", "")
    if not synchronous and (not upload or not upload.filename):
        return jsonify(error="Choose a model specification file."), 400
    if action not in {"generate", "verify"}:
        return jsonify(error="Choose a valid action."), 400
    checker = request.form.get("checker", "v2")
    if checker not in {"v1", "v2"}:
        return jsonify(error="Choose a valid model checker."), 400
    synchronous_args = ()
    if synchronous:
        if checker != "v1" or (upload and upload.filename) or request.form.get("formula") is not None:
            return jsonify(error="Synchronous models require STV v1 and cannot use a specification or formula override."), 400
        try:
            synchronous_args = synchronous_arguments(synchronous, request.form)
        except ModelError as exc:
            return jsonify(error=str(exc)), 400
    options = {}
    for name in ("on_the_fly", "epsilon", "counterexample", "natural_strategy"):
        value = request.form.get(name, "0")
        if value not in {"0", "1"}:
            return jsonify(error=f"Invalid value for {name}."), 400
        options[name] = value == "1"
    reduce = request.form.get("reduce", "0")
    algorithm = request.form.get("algorithm", "fixpoint")
    reduction_vars = request.form.get("reduction_vars", "").replace(",", " ").split()
    if reduce not in {"0", "1"} or algorithm not in {"fixpoint", "domino"}:
        return jsonify(error="Invalid STV v1 options."), 400
    if any(not re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]*", name) for name in reduction_vars):
        return jsonify(error="Reduction variables must be valid identifiers."), 400
    if reduction_vars and reduce != "1":
        return jsonify(error="Reduction variables require partial-order reduction."), 400
    if checker == "v1" and any(options.values()):
        return jsonify(error="The selected options are not supported by STV v1."), 400
    if checker == "v2" and (reduce == "1" or reduction_vars or algorithm != "fixpoint"):
        return jsonify(error="The selected options are only supported by STV v1."), 400
    if synchronous and (reduce == "1" or reduction_vars):
        return jsonify(error="Synchronous models do not support partial-order reduction."), 400
    if action != "verify" and (options["on_the_fly"] or options["counterexample"] or options["natural_strategy"]):
        return jsonify(error="On-the-fly verification, counterexamples and natural strategies require verification."), 400
    if options["on_the_fly"] and options["natural_strategy"]:
        return jsonify(error="Natural strategies require generating the global model; disable on-the-fly verification."), 400
    content = b""
    specification = ""
    if not synchronous:
        content = upload.stream.read(MAX_INPUT_SIZE + 1)
        if not content or len(content) > MAX_INPUT_SIZE:
            return jsonify(error="The file must be non-empty and no larger than 2 MB."), 400
        try:
            specification = content.decode("utf-8")
        except UnicodeDecodeError:
            return jsonify(error="The model specification must be UTF-8 text."), 400
    formula = request.form.get("formula") if not synchronous and (action == "verify" or checker == "v1") else None
    if formula is not None and (not formula.strip() or "\0" in formula or len(formula.encode("utf-8")) > MAX_FORMULA_SIZE):
        return jsonify(error="The formula must be non-empty, contain no null bytes, and be no larger than 32 KB."), 400
    try:
        if checker == "v1":
            options.update(checker=checker, algorithm=algorithm, reduce=reduce == "1", reduction_vars=reduction_vars)
        if synchronous:
            options.update(synchronous=synchronous, synchronous_args=synchronous_args)
        result = run_checker(content, action == "verify", formula, **options)
        if action == "generate":
            result["formula"] = SYNCHRONOUS_FORMULAS[synchronous] if synchronous else formula if formula is not None else extract_formula(specification)
        return jsonify(result)
    except ModelError as exc:
        app.logger.warning("Model checker request failed: %s", exc)
        message = "\n".join(
            line for line in str(exc).splitlines()
            if line != CONFIG_WARNING
        )
        return jsonify(error=message), 422


@app.errorhandler(RequestEntityTooLarge)
def too_large(_error):
    return jsonify(error="The request is too large; each file must be no larger than 2 MB."), 413


if __name__ == "__main__":
    app.run()
