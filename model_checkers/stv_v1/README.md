# STV - StraTegic Verifier

The bundled archive is built from STV v1 revision
`7b56045b7e35ae28b070de94c044e38c80a24d70` using its `build_zipapp.py`.

### Asynchronous model generation and verification

The standalone CLI reads the named-local-action format described below. By
default it generates the global model and writes DOT files without verifying:

```sh
python verify_async.py new_input_format/Voters2Candidates2.stv --dot-dir graphs
python verify_async.py new_input_format/Voters2Candidates2.stv --global-only --dot-dir graphs --overwrite
python verify_async.py new_input_format/Voters2Candidates2.stv --verify --algorithm fixpoint --dot-dir graphs --overwrite
python verify_async.py new_input_format/Voters2Candidates2.stv --verify --algorithm domino --reduce \
    --reduction-var Voter1_vote --reduction-var Voter1_give --dot-dir graphs --overwrite
```

Options:

| Option | Meaning |
| --- | --- |
| `--verify` | Run verification after model generation; otherwise verification is skipped. |
| `--algorithm {fixpoint,domino}` | Select the verification algorithm; requires `--verify` and defaults to `fixpoint`. |
| `--reduce` | Generate an experimental partial-order-reduced global model. |
| `--reduction-var NAME` | Preserve a variable during reduction; repeat for each relevant variable, including every formula variable. Requires `--reduce`. |
| `--dot-dir DIRECTORY` | Write DOT files to this directory, creating it if needed; defaults to the current directory. |
| `--global-only` | Write only the global DOT file, not the local model files. |
| `--overwrite` | Replace existing DOT files; otherwise an existing file is reported as an error. |
| `--generate-assumptions DIRECTORY` | Generate a global specification and one synchronous specification per group with a formula, without verification. |
| `-h`, `--help` | Show command-line help. |

Assumption input divides agents with `Group name:` headers. Group formulas may
name only agents in their own group. Outputs include `SEMANTICS` and require
STV v1; synchronous specifications cannot use partial-order reduction.

For input `example.stv`, the output files are `example-GlobalModel.dot` and
`example-LocalModel_AGENT.dot` for each agent. `--global-only` does not remove
local DOT files from earlier runs. Global record labels show the
local control states, global state ID, and variable values. Local graphs show
the existing local control states and transitions; unlike the newer tool, this
version does not expand local states by their variable valuations. Shared
transitions are blue, other transitions black, and edges reachable under a
found strategy are red. For reachability, highlighting stops at goal states.
Edge labels use global transition names; strategy actions use local names.

`fixpoint` reports the perfect-information upper bound and
imperfect-information lower bound; if they disagree, the verdict is
inconclusive. Its lower-bound strategy is highlighted only if the returned
strategy passes an outcome check; otherwise a warning is printed. `domino`
synthesizes a strategy for a single-agent reachability (`<>`) formula and
prints its action at each assigned state; `*` is the existing model's
non-participation action. Both verification modes currently accept only
single-agent coalitions.

The reduced result depends on the selected variables and the reduction
implementation; it is not a general guarantee of equivalence to the full model.

## Credits

Lead Developer - Damian Kurpiewski (@blackbat13)

Additional features - Witold Pazderski, Yan Kim

## License

MIT License

Copyright (c) 2017 Damian Kurpiewski

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.