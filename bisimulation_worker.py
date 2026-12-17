"""Run the bundled STV v1 bisimulation APIs in an isolated process."""

import json
import sys
from pathlib import Path

sys.path.insert(0, sys.argv[1])

from stv.models.asynchronous.bisimulation import check_bisimulation, parse_state_mapping
from stv.models.asynchronous.dot_graph import global_model_dot
from stv.models.asynchronous.parser import NewGlobalModelParser


def main():
    models = []
    for filename in ("first.stv", "second.stv"):
        model = NewGlobalModelParser().parse(filename)
        model.generate()
        models.append(model)
    text = Path("mapping.txt").read_text(encoding="utf-8")
    forward, backward = check_bisimulation(*models, text)
    mapping = parse_state_mapping(text, *models)
    for index, model in enumerate(models):
        Path(f"model-{index}.dot").write_text(global_model_dot(model), encoding="utf-8")
    Path("result.json").write_text(json.dumps({
        "forward": bool(forward), "backward": bool(backward), "mapping": mapping,
    }), encoding="utf-8")


if __name__ == "__main__":
    try:
        main()
    except (OSError, UnicodeError, ValueError) as exc:
        print(f"STV v1: {exc}", file=sys.stderr)
        sys.exit(1)
