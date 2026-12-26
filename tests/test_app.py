import html
import io
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app import CHECKER, CHECKER_V1, MAX_FORMULA_SIZE, MAX_INPUT_SIZE, MAX_OUTPUT_SIZE, ROOT, ModelError, app, extract_formula, parse_graph, run_checker


SAMPLE = Path(__file__).resolve().parents[1] / "model_checkers" / "stv_v2" / "sample_input" / "Voters1Candidates2.txt"
ASSUMPTION = b"""Group first:
Agent A:
LOCAL: [a]
INITIAL: [a:=0]
init q0
go: q0 [a==0] -> q1 [a:=1]
FORMULA: <<A>><>a==1

Group second:
Agent B:
LOCAL: [b]
INITIAL: [b:=0]
init q0
go: q0 [b==0] -> q1 [b:=1]
FORMULA: <<B>><>b==1

Group environment:
Agent C:
init q0
idle: q0 -> q0
"""


class RequestTests(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()

    def upload(self, content, action="generate", formula=None, **options):
        data = {"file": (io.BytesIO(content), "model.txt"), "action": action}
        if formula is not None:
            data["formula"] = formula
        data.update(options)
        return self.client.post(
            "/api/models",
            data=data,
        )

    def test_bad_requests(self):
        self.assertEqual(self.client.post("/api/models").status_code, 400)
        self.assertEqual(self.upload(b"").status_code, 400)
        self.assertEqual(self.upload(b"\xff").status_code, 400)
        self.assertEqual(self.upload(b"x", "unknown").status_code, 400)
        self.assertIn(self.upload(b"x" * (MAX_INPUT_SIZE + 1)).status_code, (400, 413))
        for formula in ("", "  ", "x\0y", "x" * (MAX_FORMULA_SIZE + 1)):
            self.assertEqual(self.upload(b"model", "verify", formula).status_code, 400)

    def test_specification_guide_is_linked_and_served(self):
        page = self.client.get("/").get_data(as_text=True)
        self.assertEqual(page.count('href="/static/specification-guide.html"'), 2)
        response = self.client.get("/static/specification-guide.html")
        self.assertEqual(response.status_code, 200)
        self.assertIn("Model specification format", response.get_data(as_text=True))
        response.close()
        response = self.client.get("/static/specification-guide.css")
        self.assertEqual(response.status_code, 200)
        response.close()

    def test_examples_are_discovered_on_reload_and_only_listed_files_can_be_loaded(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "Category").mkdir()
            example = root / "Category" / "Model & one.stv"
            example.write_bytes(b"FORMULA: <<A>> F win\n")
            (root / "notes.md").write_text("not a model", encoding="utf-8")
            with patch("app.EXAMPLES_DIR", root):
                page = self.client.get("/").get_data(as_text=True)
                self.assertIn("Category/Model &amp; one.stv", page)
                self.assertNotIn("notes.md", page)
                response = self.client.get("/api/example", query_string={"name": "Category/Model & one.stv"})
                self.assertEqual(response.get_json()["content"], "FORMULA: <<A>> F win\n")
                for name in ("../app.py", "notes.md", "missing.stv"):
                    self.assertEqual(self.client.get("/api/example", query_string={"name": name}).status_code, 404)
                example.unlink()
                (root / "new.txt").write_text("new model", encoding="utf-8")
                page = self.client.get("/").get_data(as_text=True)
                self.assertNotIn("Model &amp; one.stv", page)
                self.assertIn("new.txt", page)
                self.assertEqual(self.client.get("/api/example", query_string={"name": "Category/Model & one.stv"}).status_code, 404)

    def test_example_rejects_invalid_utf8_and_oversized_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "invalid.stv").write_bytes(b"\xff")
            (root / "large.stv").write_bytes(b"x" * (MAX_INPUT_SIZE + 1))
            with patch("app.EXAMPLES_DIR", root):
                for name, message in (("invalid.stv", "UTF-8"), ("large.stv", "2 MB")):
                    response = self.client.get("/api/example", query_string={"name": name})
                    self.assertEqual(response.status_code, 400)
                    self.assertIn(message, response.get_json()["error"])

    @unittest.skipUnless((ROOT / "node_modules" / "codemirror" / "lib" / "codemirror.js").is_file(), "Requires npm install")
    def test_editor_assets(self):
        for filename in ("codemirror.js", "codemirror.css"):
            response = self.client.get(f"/assets/codemirror/{filename}")
            self.assertEqual(response.status_code, 200)
            response.close()
        self.assertEqual(self.client.get("/assets/codemirror/other.js").status_code, 404)

    @unittest.skipUnless((ROOT / "node_modules" / "canvas2svg" / "canvas2svg.js").is_file(), "Requires npm install")
    def test_graph_export_asset(self):
        response = self.client.get("/assets/canvas2svg.js")
        self.assertEqual(response.status_code, 200)
        response.close()

    def test_extract_formula_before_or_after_agents(self):
        self.assertEqual(extract_formula("Agent A:\ninit q0\nFORMULA: <<A>><>\n(x == 1)\n"), "<<A>><>\n(x == 1)")
        self.assertEqual(extract_formula("FORMULA: <<A>><>\n(x == 1)\n\nAgent A:\ninit q0\n"), "<<A>><>\n(x == 1)")
        self.assertEqual(extract_formula("Agent A:\ninit q0\n"), "")

    def test_initial_state_uses_stv_ids_not_node_order_or_incoming_edges(self):
        examples = (
            ("local", 'digraph G { 1; 0; 1 -> 0; }', "0"),
            ("global", 'digraph G { "0;1;"; "0;0;"; "0;1;" -> "0;0;"; }', "0;0;"),
            ("global", 'digraph G { "1;"; "0;"; "1;" -> "0;"; }', "0;"),
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "model.dot"
            for kind, dot, initial in examples:
                with self.subTest(kind=kind, initial=initial):
                    path.write_text(dot, encoding="utf-8")
                    graph = parse_graph(path, "model", kind)
                    self.assertEqual([node["data"]["id"] for node in graph["nodes"] if node["data"]["initial"]], [initial])
                    self.assertEqual(len(graph["edges"]), 1)

    def test_streamed_stv2_graph_preserves_parallel_edges_and_rejects_bad_statements(self):
        dot = '''digraph "A"{
label="GlobalModel of A"
edge[fontsize="10"]
node [
shape=circle,
width=auto,
color="black",
fillcolor="#eeeeee",
style="filled,solid",
fontsize=8,
fontname="Roboto"
]
fontname=Consolas
layout=dot
"0;"[label="start\\nstate", shape="record"]
"1;"[label="end", shape="record"]
"0;"->"1;"[label="first", color="blue"]
"0;"->"1;"[label="second", color="red"]
"1;"->"0;"[label="third", color="black"]
}
'''
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "model.dot"
            path.write_text(dot, encoding="utf-8")
            graph = parse_graph(path, "model", "global")
            self.assertEqual(graph["nodes"][0]["data"]["details"], "start\nstate")
            self.assertTrue(graph["nodes"][0]["data"]["initial"])
            self.assertEqual([edge["data"]["kind"] for edge in graph["edges"]], ["shared", "strategy", "normal"])
            path.write_text(dot.replace('label="second"', 'unsupported="second"'), encoding="utf-8")
            with self.assertRaisesRegex(ModelError, "unexpected STV statement"):
                parse_graph(path, "model", "global")

    def test_streamed_v1_graph_preserves_states_and_parallel_transitions(self):
        dot = '''digraph "A"{
label="GlobalModel of A"
edge[fontsize="10"]
node [
shape=circle,
width=auto,
color="black",
fillcolor="#eeeeee",
style="filled,solid",
fontsize=8,
fontname="Roboto"
]
fontname=Consolas
layout=dot
"0"[label="start", shape="record"]
"1"[label="end", shape="record"]
"0"->"1"[label="first", color="blue"]
"0"->"1"[label="second", color="red"]
}
'''
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "model.dot"
            path.write_text(dot, encoding="utf-8")
            with patch("app.pydot.graph_from_dot_file", side_effect=AssertionError("unexpected generic parser")):
                graph = parse_graph(path, "model", "global", checker="v1")
            self.assertEqual([node["data"]["id"] for node in graph["nodes"] if node["data"]["initial"]], ["0"])
            self.assertEqual([edge["data"]["kind"] for edge in graph["edges"]], ["shared", "strategy"])
            self.assertEqual([edge["data"]["label"] for edge in graph["edges"]], ["first", "second"])

    def test_v2_input_line_endings_are_normalized(self):
        def fake_run(command, **kwargs):
            self.assertEqual((Path(kwargs["cwd"]) / "model.txt").read_bytes(), b"one\ntwo\nthree\n")
            kwargs["stdout"].write(b"Verification result: TRUE\n")
            return subprocess.CompletedProcess(command, 0)

        with patch("app.subprocess.run", side_effect=fake_run):
            run_checker(b"one\r\ntwo\rthree\n", True, on_the_fly=True)

    def test_timeout_is_reported(self):
        with patch("app.subprocess.run", side_effect=subprocess.TimeoutExpired("stv", 120)):
            response = self.upload(b"model")
        self.assertEqual(response.status_code, 422)
        self.assertIn("timed out", response.json["error"])

    def test_checker_time_excludes_graph_parsing(self):
        def fake_run(command, **kwargs):
            self.assertEqual(clock.call_count, 1)
            workdir = Path(kwargs["cwd"])
            (workdir / "model-GlobalModel.dot").touch()
            (workdir / "model-LocalModel_A.dot").touch()
            kwargs["stdout"].write(b"Verification result: TRUE\n")
            return subprocess.CompletedProcess(command, 0)

        for action in ("generate", "verify"):
            with self.subTest(action=action), patch("app.time.perf_counter", side_effect=[100.0, 100.375]) as clock:
                def fake_parse(path, name, kind):
                    self.assertEqual(clock.call_count, 2)
                    return {"id": path.name, "name": name, "kind": kind, "nodes": [], "edges": []}

                with patch("app.subprocess.run", side_effect=fake_run), patch("app.parse_graph", side_effect=fake_parse):
                    response = self.upload(b"FORMULA: x", action)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json["checker_seconds"], 0.375)

    def test_on_the_fly_checker_time_is_reported(self):
        def fake_run(command, **kwargs):
            kwargs["stdout"].write(b"Verification result: TRUE\n")
            return subprocess.CompletedProcess(command, 0)

        with patch("app.time.perf_counter", side_effect=[10.0, 10.125]), patch("app.subprocess.run", side_effect=fake_run):
            response = self.upload(b"model", "verify", on_the_fly="1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["checker_seconds"], 0.125)
        self.assertEqual(response.json["graphs"], [])

    def test_oversized_checker_output_is_not_silently_truncated(self):
        def fake_run(command, **kwargs):
            kwargs["stdout"].write(b"x" * (MAX_OUTPUT_SIZE + 1))
            return subprocess.CompletedProcess(command, 0)

        with patch("app.subprocess.run", side_effect=fake_run):
            response = self.upload(b"model", "verify", on_the_fly="1")
        self.assertEqual(response.status_code, 422)
        self.assertIn("output exceeds", response.json["error"])

    def test_option_validation_and_forwarding(self):
        self.assertEqual(self.upload(b"model", "verify", on_the_fly="invalid").status_code, 400)
        self.assertEqual(self.upload(b"model", "verify", on_the_fly="1", natural_strategy="1").status_code, 400)
        self.assertEqual(self.upload(b"model", "generate", counterexample="1").status_code, 400)
        with patch("app.run_checker", return_value={"graphs": [], "result": False}) as checker:
            response = self.upload(b"model", "verify", formula="x", on_the_fly="1", epsilon="1", counterexample="1")
        self.assertEqual(response.status_code, 200)
        checker.assert_called_once_with(
            b"model", True, "x", on_the_fly=True, epsilon=True, counterexample=True, natural_strategy=False
        )

    def test_v1_option_validation(self):
        for options in (
            {"checker": "bad"}, {"checker": "v1", "epsilon": "1"},
            {"checker": "v1", "algorithm": "bad"}, {"checker": "v1", "reduce": "yes"},
            {"checker": "v1", "reduce": "1", "reduction_vars": "not-valid"},
            {"checker": "v1", "reduction_vars": "x"},
            {"checker": "v2", "reduce": "1"},
        ):
            with self.subTest(options=options):
                self.assertEqual(self.upload(b"model", "verify", formula="x", **options).status_code, 400)

    def test_assumptions_generate_and_run_v1_specifications(self):
        response = self.client.post("/api/assumptions", data={
            "file": (io.BytesIO(ASSUMPTION), "assumptions.stv"), "checker": "v1",
        })
        self.assertEqual(response.status_code, 200, response.json)
        specifications = {item["name"]: item["content"] for item in response.json["specifications"]}
        self.assertEqual(set(specifications), {
            "model-global.stv", "model-assumption-first.stv", "model-assumption-second.stv",
        })
        self.assertTrue(specifications["model-global.stv"].startswith("SEMANTICS: asynchronous"))
        first_other_agents = specifications["model-assumption-first.stv"].split("Agent B:", 1)[1]
        self.assertIn("LOCAL: []", first_other_agents)
        self.assertNotIn("b:=1", first_other_agents)
        for name, text in specifications.items():
            if name != "model-global.stv":
                self.assertTrue(text.startswith("SEMANTICS: synchronous"))
            for action in ("generate", "verify"):
                result = self.upload(text.encode(), action, checker="v1")
                self.assertEqual(result.status_code, 200, (name, action, result.json))
                if action == "verify":
                    self.assertIs(result.json["result"], True)
            self.assertEqual(self.upload(text.encode(), checker="v2").status_code, 422)

    def test_assumptions_validation(self):
        for checker, content, status in (
            ("v2", ASSUMPTION, 400), ("v1", b"", 400), ("v1", b"\xff", 400),
            ("v1", b"Agent A:\ninit q0\n", 422),
            ("v1", ASSUMPTION.replace(b"<<A>>", b"<<B>>"), 422),
        ):
            with self.subTest(checker=checker, content=content):
                response = self.client.post("/api/assumptions", data={
                    "file": (io.BytesIO(content), "model.stv"), "checker": checker,
                })
                self.assertEqual(response.status_code, status)
                self.assertTrue(response.json["error"])
        self.assertEqual(self.upload(ASSUMPTION, checker="v2").status_code, 422)

    def test_assumptions_timeout_is_reported(self):
        with patch("app.subprocess.run", side_effect=subprocess.TimeoutExpired("stv", 120)):
            response = self.client.post("/api/assumptions", data={
                "file": (io.BytesIO(ASSUMPTION), "model.stv"), "checker": "v1",
            })
        self.assertEqual(response.status_code, 422)
        self.assertIn("timed out", response.json["error"])

    def test_bisimulation_real_checker_and_resolved_mapping(self):
        first = b"""Agent A:
LOCAL: [x]
INITIAL: [x:=0]
init q0
go: q0 -> q1 [x:=1]
back: q1 -> q0 [x:=0]
FORMULA: <<A>><>x==1
"""
        second = first.replace(b"q0", b"open").replace(b"q1", b"closed")
        mapping = b"A=q0 -> A=open\nA=q1 -> A=closed\n"

        def compare(second_model, rules=mapping):
            return self.client.post("/api/bisimulation", data={
                "first": (io.BytesIO(first), "first.stv"),
                "second": (io.BytesIO(second_model), "second.stv"),
                "mapping": (io.BytesIO(rules), "mapping.txt"),
                "checker": "v1",
            })

        response = compare(second)
        self.assertEqual(response.status_code, 200, response.json)
        self.assertTrue(response.json["forward"])
        self.assertTrue(response.json["backward"])
        self.assertEqual(response.json["mapping"], {"0": [0], "1": [1]})
        self.assertEqual([len(graph["nodes"]) for graph in response.json["graphs"]], [2, 2])
        extra = second.replace(b"go: open", b"skip: open -> open\ngo: open")
        response = compare(extra)
        self.assertEqual(response.status_code, 200, response.json)
        self.assertFalse(response.json["forward"] and response.json["backward"])
        invalid = compare(second, b"A=missing -> *")
        self.assertEqual(invalid.status_code, 422)
        self.assertIn("mapping line 1", invalid.json["error"])

    def test_bisimulation_many_to_many_and_uncovered_second_state(self):
        model = b"""Agent A:
LOCAL: [x]
INITIAL: [x:=0]
init q0
go: q0 -> q1
back: q1 -> q0
FORMULA: <<A>><>x==0
"""
        def compare(mapping):
            return self.client.post("/api/bisimulation", data={
                "first": (io.BytesIO(model), "first.stv"),
                "second": (io.BytesIO(model), "second.stv"),
                "mapping": (io.BytesIO(mapping), "mapping.txt"), "checker": "v1",
            })
        response = compare(b"* -> *")
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual(response.json["mapping"], {"0": [0, 1], "1": [0, 1]})
        response = compare(b"* -> A=q0")
        self.assertEqual(response.status_code, 200, response.json)
        self.assertFalse(response.json["backward"])
        self.assertEqual(response.json["mapping"], {"0": [0], "1": [0]})

    def test_bisimulation_request_validation(self):
        def post(checker="v1", first=b"x", second=b"x", mapping=b"* -> *"):
            return self.client.post("/api/bisimulation", data={
                "first": (io.BytesIO(first), "first.stv"),
                "second": (io.BytesIO(second), "second.stv"),
                "mapping": (io.BytesIO(mapping), "mapping.txt"), "checker": checker,
            })
        self.assertEqual(post(checker="v2").status_code, 400)
        self.assertEqual(post(mapping=b"").status_code, 400)
        self.assertEqual(post(second=b"\xff").status_code, 400)
        self.assertIn(post(first=b"x" * (MAX_INPUT_SIZE + 1)).status_code, (400, 413))
        with patch("app.subprocess.run", side_effect=subprocess.TimeoutExpired("stv", 120)):
            self.assertIn("timed out", post().json["error"])

    def test_v1_inconclusive_is_not_false(self):
        def fake_run(command, **kwargs):
            workdir = Path(kwargs["cwd"])
            (workdir / "model-GlobalModel.dot").write_text('digraph G { "0"; }')
            (workdir / "model-LocalModel_A.dot").write_text('digraph G { "0"; }')
            kwargs["stdout"].write(
                b"Upper approximation (perfect information): True; time: 0.1s\n"
                b"Lower approximation (imperfect information): False; time: 0.1s\nVerdict: inconclusive\n"
            )
            return subprocess.CompletedProcess(command, 0)

        with patch("app.subprocess.run", side_effect=fake_run):
            response = self.upload(b"model", "verify", formula="x", checker="v1")
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json["result"])
        self.assertIn("Upper approximation", response.json["verification_details"])
        self.assertTrue(response.json["graphs"][0]["nodes"][0]["data"]["initial"])

    def test_warning_alone_is_not_a_counterexample(self):
        def fake_run(command, **kwargs):
            kwargs["stdout"].write(b"Verification result: FALSE\nWarning: deadlock\n")
            return subprocess.CompletedProcess(command, 0)

        with patch("app.subprocess.run", side_effect=fake_run):
            response = self.upload(b"model", "verify", on_the_fly="1", counterexample="1")
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json["counterexample"])
        self.assertEqual(response.json["warnings"], ["Warning: deadlock"])

    def test_only_expected_config_warning_is_hidden_from_response(self):
        warning = "Warning: could not open the config file 'config.txt', using the defaults"
        error = f"Model checker failed:\n{warning}\nWarning: another warning\nModel parse error: invalid"
        with patch("app.run_checker", side_effect=ModelError(error)):
            with self.assertLogs(app.logger, level="WARNING") as logs:
                response = self.upload(b"model")
        self.assertEqual(response.status_code, 422)
        self.assertNotIn(warning, response.json["error"])
        self.assertIn("Warning: another warning", response.json["error"])
        self.assertIn("Model parse error: invalid", response.json["error"])
        self.assertIn(warning, logs.output[0])


@unittest.skipUnless(sys.platform.startswith("linux") and CHECKER.is_file(), "Requires the Linux STV checker")
class CheckerIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sample = SAMPLE.read_bytes()

    def test_generate_and_verify_true(self):
        generated = run_checker(self.sample, False)
        self.assertIsNone(generated["result"])
        self.assertEqual([graph["name"] for graph in generated["graphs"]], ["Global model", "Coercer1", "Voter1"])
        self.assertEqual(len(generated["graphs"][0]["nodes"]), 15)
        for graph in generated["graphs"]:
            initial = [node["data"]["id"] for node in graph["nodes"] if node["data"]["initial"]]
            self.assertEqual(initial, ["0;0;" if graph["kind"] == "global" else "0"])
        self.assertTrue(all(edge["data"]["kind"] != "strategy" for edge in generated["graphs"][0]["edges"]))
        verified = run_checker(self.sample, True)
        self.assertIs(verified["result"], True)
        self.assertEqual([node["data"]["id"] for node in verified["graphs"][0]["nodes"] if node["data"]["initial"]], ["0;0;"])
        self.assertTrue(any(edge["data"]["kind"] == "strategy" for edge in verified["graphs"][0]["edges"]))
        voter = verified["graphs"][2]
        self.assertEqual(sum(edge["data"]["source"] == "1" and edge["data"]["target"] == "3" for edge in voter["edges"]), 2)

    def test_specification_guide_example(self):
        guide = (ROOT / "static" / "specification-guide.html").read_text(encoding="utf-8")
        example = html.unescape(re.search(r'<code id="guide-example">(.*?)</code>', guide, re.S).group(1))
        self.assertIs(run_checker(example.encode(), True, checker="v2")["result"], True)

    def test_verify_false_and_invalid_model(self):
        false_sample = self.sample[:self.sample.index(b"FORMULA:")] + b"FORMULA: <<Coercer1>><>((Voter1_vote == 99))\n"
        verified = run_checker(false_sample, True)
        self.assertIs(verified["result"], False)
        self.assertTrue(all(edge["data"]["kind"] != "strategy" for edge in verified["graphs"][0]["edges"]))
        with app.test_client() as client:
            response = client.post("/api/models", data={"file": (io.BytesIO(b"invalid model"), "bad.txt"), "action": "generate"})
        self.assertEqual(response.status_code, 422)
        self.assertIn("parse error", response.json["error"].lower())
        self.assertNotIn("could not open the config file", response.json["error"])

    def test_initial_state_with_changed_location_and_incoming_transition(self):
        sample = self.sample.replace(b"INITIAL: []", b"INITIAL: [Voter1_vote:=1]", 1)
        sample = sample.replace(b"init q0", b"init q1", 1).replace(b"idle: q3->q3", b"idle: q3->q1", 1)
        graphs = run_checker(sample, False)["graphs"]
        voter = next(graph for graph in graphs if graph["name"] == "Voter1")
        initial = next(node["data"] for node in voter["nodes"] if node["data"]["initial"])
        self.assertEqual(initial["id"], "0")
        self.assertIn("q1", initial["details"])
        self.assertIn("Voter1_vote=1", initial["details"])
        self.assertTrue(any(edge["data"]["target"] == "0" for edge in voter["edges"]))
        global_initial = next(node["data"] for node in graphs[0]["nodes"] if node["data"]["initial"])
        self.assertEqual(global_initial["id"], "0;0;")
        self.assertIn("q1,q0", global_initial["details"])

    def test_override_formula_without_changing_specification(self):
        original = self.sample
        with app.test_client() as client:
            def request_model(action, formula=None):
                data = {"file": (io.BytesIO(original), "model.txt"), "action": action}
                if formula is not None:
                    data["formula"] = formula
                return client.post("/api/models", data=data)

            generated = request_model("generate")
            self.assertEqual(generated.status_code, 200)
            self.assertEqual(generated.json["formula"], original.decode().split("FORMULA:", 1)[1].strip())
            response = request_model("verify", "<<Coercer1>><>((Voter1_vote == 99))")
            self.assertEqual(response.status_code, 200)
            self.assertIs(response.json["result"], False)
            self.assertTrue(all(edge["data"]["kind"] != "strategy" for edge in response.json["graphs"][0]["edges"]))
            response = request_model("verify", generated.json["formula"])
            self.assertIs(response.json["result"], True)
            self.assertTrue(any(edge["data"]["kind"] == "strategy" for edge in response.json["graphs"][0]["edges"]))
            response = request_model("verify", "not a formula")
            self.assertEqual(response.status_code, 422)
            self.assertIn("Invalid formula", response.json["error"])
        self.assertEqual(SAMPLE.read_bytes(), original)

    def test_formula_before_agents(self):
        agents, formula = self.sample.split(b"FORMULA:", 1)
        first = b"FORMULA:" + formula.strip() + b"\n\n" + agents
        with app.test_client() as client:
            response = client.post("/api/models", data={"file": (io.BytesIO(first), "model.txt"), "action": "generate"})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json["formula"], formula.decode().strip())

    def test_on_the_fly_verification_does_not_request_or_parse_dot_files(self):
        with patch("app.subprocess.run", wraps=subprocess.run) as command, patch("app.parse_graph") as parse:
            verified = run_checker(self.sample, True, on_the_fly=True)
        args = command.call_args.args[0]
        self.assertEqual(args[args.index("-m") + 1], "2")
        self.assertNotIn("--OUTPUT_DOT_FILES", args)
        parse.assert_not_called()
        self.assertIs(verified["result"], True)
        self.assertEqual(verified["graphs"], [])

    def test_epsilon_transitions_change_generated_model(self):
        deadlocks = self.sample.replace(b"idle: q3->q3", b"")
        regular = run_checker(deadlocks, False)
        epsilon = run_checker(deadlocks, False, epsilon=True)
        self.assertGreater(len(epsilon["graphs"][0]["edges"]), len(regular["graphs"][0]["edges"]))
        self.assertTrue(any("ɛ" in edge["data"]["label"] for edge in epsilon["graphs"][0]["edges"]))

    def test_natural_strategy_and_counterexample_output(self):
        formula = "<<Coercer1>><>((Voter1_vote == 99))"
        natural = run_checker(self.sample, True, natural_strategy=True)
        self.assertIs(natural["result"], True)
        self.assertIn("-->", natural["natural_strategy"])
        self.assertIn("Complexity after reduction:", natural["natural_strategy"])
        failed = run_checker(self.sample, True, formula, counterexample=True, natural_strategy=True)
        self.assertIs(failed["result"], False)
        self.assertEqual(failed["natural_strategy"], "No natural strategy present.")
        self.assertIn("States:", failed["counterexample"])
        self.assertIn("Decisions:", failed["counterexample"])
        self.assertNotIn("No natural strategy present.", failed["counterexample"])
        on_the_fly = run_checker(self.sample, True, formula, on_the_fly=True, counterexample=True)
        self.assertIs(on_the_fly["result"], False)
        self.assertIn("States:", on_the_fly["counterexample"])
        self.assertEqual(on_the_fly["graphs"], [])
        with self.assertRaises(ModelError):
            run_checker(self.sample, True, on_the_fly=True, natural_strategy=True)

    def test_deadlock_warning_is_separate_from_verification_outputs(self):
        deadlocks = self.sample.replace(b"idle: q3->q3", b"")
        formula = "<<Coercer1>><>((Voter1_vote == 99))"
        result = run_checker(deadlocks, True, formula, counterexample=True, natural_strategy=True)
        self.assertIn("States:", result["counterexample"])
        self.assertNotIn("Warning:", result["counterexample"])
        self.assertEqual(result["natural_strategy"], "No natural strategy present.")
        self.assertTrue(any("without outgoing transitions" in warning for warning in result["warnings"]))
        self.assertFalse(any("config.txt" in warning for warning in result["warnings"]))


@unittest.skipUnless(CHECKER_V1.is_file(), "Requires the STV v1 Python archive")
class V1IntegrationTests(unittest.TestCase):
    def test_specification_guide_example(self):
        guide = (ROOT / "static" / "specification-guide.html").read_text(encoding="utf-8")
        example = html.unescape(re.search(r'<code id="guide-example">(.*?)</code>', guide, re.S).group(1))
        self.assertIs(run_checker(example.encode(), True, checker="v1")["result"], True)

    def test_synchronous_models_generate_and_verify_without_specifications(self):
        cases = {
            "tianji": {"horses": "1"},
            "castles": {"castle_sizes": "1, 1, 1", "castle_life": "1 1 1"},
            "bridge": {"cards_available": "1", "end_cards": "1", "hand_north": "144",
                       "hand_east": "143", "hand_south": "142", "hand_west": "141"},
        }
        with app.test_client() as client:
            for model, parameters in cases.items():
                for action, algorithm in (("generate", "fixpoint"), ("verify", "fixpoint"), ("verify", "domino")):
                    with self.subTest(model=model, action=action, algorithm=algorithm):
                        response = client.post("/api/models", data={
                            "checker": "v1", "synchronous": model, "action": action,
                            "algorithm": algorithm, **parameters,
                        })
                        self.assertEqual(response.status_code, 200, response.json)
                        graphs = response.json["graphs"]
                        self.assertEqual([graph["kind"] for graph in graphs], ["global"])
                        self.assertTrue(graphs[0]["nodes"])
                        self.assertEqual([n["data"]["id"] for n in graphs[0]["nodes"] if n["data"]["initial"]], ["0"])
                        if action == "verify":
                            self.assertIsInstance(response.json["result"], bool)
                            self.assertIn("Domino DFS" if algorithm == "domino" else "approximation",
                                          response.json["verification_details"])
                            if model == "bridge":
                                self.assertTrue(response.json["result"])
                                self.assertTrue(any(edge["data"]["kind"] == "strategy" for edge in graphs[0]["edges"]))
                        else:
                            self.assertTrue(response.json["formula"])

    def test_synchronous_input_validation(self):
        base = {"checker": "v1", "synchronous": "tianji", "horses": "1", "action": "verify"}
        invalid = (
            {"checker": "v2"}, {"synchronous": "unknown"}, {"horses": ""},
            {"horses": "--verify"}, {"castle_sizes": "1 1 1"}, {"reduce": "1"},
            {"formula": "<<A>> F x"}, {"file": (io.BytesIO(b"model"), "model.stv")},
        )
        with app.test_client() as client:
            for changes in invalid:
                with self.subTest(changes=changes):
                    response = client.post("/api/models", data={**base, **changes})
                    self.assertEqual(response.status_code, 400, response.json)
            response = client.post("/api/models", data={**base, "horses": "0"})
            self.assertEqual(response.status_code, 422, response.json)
            response = client.post("/api/models", data={
                "checker": "v1", "action": "generate", "synchronous": "bridge",
                "cards_available": "1", "end_cards": "1", "hand_north": "144",
                "hand_east": "144", "hand_south": "142", "hand_west": "141",
            })
            self.assertEqual(response.status_code, 422, response.json)

    def test_generation_and_both_verification_methods(self):
        sample = SAMPLE.read_bytes()
        generated = run_checker(sample, False, checker="v1")
        self.assertEqual([graph["name"] for graph in generated["graphs"]], ["Global model", "Coercer1", "Voter1"])
        for graph in generated["graphs"]:
            self.assertEqual([node["data"]["id"] for node in graph["nodes"] if node["data"]["initial"]], ["0"])
        for algorithm in ("fixpoint", "domino"):
            with self.subTest(algorithm=algorithm):
                verified = run_checker(sample, True, checker="v1", algorithm=algorithm)
                self.assertIs(verified["result"], False)
                self.assertIn("approximation" if algorithm == "fixpoint" else "Domino DFS", verified["verification_details"])
                verified = run_checker(sample, True, "<<Voter1>><>((Voter1_vote == 1))", checker="v1", algorithm=algorithm)
                self.assertIs(verified["result"], True)
                self.assertTrue(any(edge["data"]["kind"] == "strategy" for edge in verified["graphs"][0]["edges"]))

    def test_formula_override_and_reduction_with_formula_before_agents(self):
        sample = SAMPLE.read_bytes()
        agents, original_formula = sample.split(b"FORMULA:", 1)
        sample = b"FORMULA:" + original_formula.strip() + b"\n\n" + agents
        formula = "<<Coercer1>><>((Voter1_vote == 99))"
        with app.test_client() as client:
            data = {
                "file": (io.BytesIO(sample), "model.txt"), "action": "verify",
                "checker": "v1", "formula": formula, "algorithm": "domino",
                "reduce": "1", "reduction_vars": "Voter1_vote",
            }
            response = client.post("/api/models", data=data)
        self.assertEqual(response.status_code, 200, response.json)
        self.assertIs(response.json["result"], False)
        self.assertTrue(response.json["graphs"][0]["nodes"][0]["data"]["initial"])

    def test_missing_formula_variables_are_reported(self):
        with self.assertRaisesRegex(ModelError, "must include every formula variable"):
            run_checker(SAMPLE.read_bytes(), False, checker="v1", reduce=True, reduction_vars=["Voter1_vote"])

    def test_reduced_generation_uses_edited_formula(self):
        formula = "<<Voter1>><>((Voter1_vote == 1))"
        with app.test_client() as client:
            response = client.post("/api/models", data={
                "file": (io.BytesIO(SAMPLE.read_bytes()), "model.txt"), "action": "generate",
                "checker": "v1", "formula": formula, "reduce": "1", "reduction_vars": "Voter1_vote",
            })
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual(response.json["formula"], formula)


if __name__ == "__main__":
    unittest.main()
