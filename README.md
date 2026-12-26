# STV model workbench

A Flask interface for generating and exploring global and agent-local models with
STV v1 or v2. Choose an example, load a UTF-8 specification from a `.txt` or `.stv` file, or write or paste it in the
specification editor, then view or edit the formula before verifying it.
Generate models to explore them, or select on-the-fly verification to verify
without generating a global model first. The checker marks strategy transitions in red in the
global model when verification succeeds; blue transitions are shared actions.
Choose between force-directed, layered, circle and grid layouts; layered is the default. The selected
layout is used when switching models and can be reapplied with the rearrange
button. Drag states, zoom, fit the graph, and click an element for details.
**Reset positions** restores the positions from the most recently applied
layout and fits the graph, without rerunning the layout. Switching models or
applying a layout establishes a new set of positions.
Export the selected model using **Export** in the graph toolbar. PNG and SVG
contain the complete currently displayed graph, including its layout and
strategy highlighting; for large models they show the current grouped overview.
DOT exports the complete underlying model, including parallel transitions and
state details, rather than the grouped overview. DOT is reconstructed from the
displayed model data and does not preserve the checker's original DOT formatting.
Models with more than 1,000 states or 5,000 transitions use a fixed spatial
overview instead of the selectable layouts; its states cannot be dragged and
resetting positions is unavailable. Zoom into a region to separate its
grouped states; zoom out to group them again. Group details count internal
transitions, while transitions between groups and parallel transitions are
combined by direction and type. Select a combined transition to inspect its
underlying transitions; click again to page through groups of 30. The statistics
always count the original model.
The initial state is marked with a green rounded rectangle in global and local models.
Model statistics show the states and transitions in the selected graph and
the number of agents in the system. Parallel transitions are counted separately.
The interface shows wall-clock times for the last successful generation and
verification runs. These measure the STV process, including its input processing
and DOT-file output where requested, but exclude graph parsing and display.
Normal verification (`-m 3`) includes model generation; on-the-fly verification
(`-m 2`) does not pre-generate the global model.

## Run

Requirements: Python 3.9+, Node.js and npm, and the bundled STV v1 Python
archive at `model_checkers/stv_v1/stv.pyz`. STV v2 additionally requires an executable Linux
binary at `model_checkers/stv_v2/stv`. The supplied v2 checker is a Linux binary;
its required system libraries must also be available. The app does not invoke
WSL itself. On Windows, run the commands inside a Linux environment such as WSL.

```sh
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
npm install
flask --app app run
```

Open the address printed by Flask. To use another STV v2 binary, set the
`STV_CHECKER` environment variable to its absolute path before starting Flask.
A sample specification is in `model_checkers/stv_v2/sample_input/`.
The example selector lists `.stv` and `.txt` files recursively from `examples/`.
Add or remove files there and reload the page to update the list. Selecting an
example replaces the editor contents; edits do not change the original file.
Open **Model specification format guide** in the sidebar or editor for syntax,
examples, and checker-specific restrictions.

Choose the checker in the sidebar. Switching checkers clears the displayed
models and results. STV v1 runs with the same Python interpreter as the app;
its local graphs show control states without expanding variable valuations.
For v1, choose fixpoint approximations or Domino DFS for verification.
Fixpoint reports upper and lower bounds and can return an inconclusive verdict;
Domino DFS supports reachability only. Both support single-agent coalitions.
Enable partial-order reduction to generate reduced models for either generation
or verification. The variables to preserve default to those in the current
formula; add any other relevant variables. Every formula variable must remain
in the list. Reduction is experimental and does not guarantee equivalence.
When reduction is enabled, generation uses the formula currently in the formula
editor. See [the v1 README](model_checkers/stv_v1/README.md) for details.

### Built-in synchronous models (STV v1)

Select STV v1 and choose Tian Ji, Castles, or Bridge under **Model source**.
No specification is needed. Supply the model parameters, then generate or
verify with either v1 algorithm. Only the global model is generated; there are
no local-model graphs. Changing a parameter clears the previous result.

Verification uses a fixed winning condition: `<<TianJi>> F win` for Tian Ji,
`<<c0>> F defeated_2` for Castles, and `<<N>> F win` for Bridge. Formula
editing and partial-order reduction are unavailable for these models.
For Bridge, provide four distinct hands in North, East, South, West order.
The checker generates possible East/West allocations and verifies from state 0,
the supplied deal. Card encoding and parameter details are in
[the v1 README](model_checkers/stv_v1/README.md).

### Assume-guarantee reasoning (STV v1)

Load or write a named-local-action assumption specification with `Group name:`
headers and a formula in at least one group, then choose **Generate group
specifications** under STV v1. The checker produces a global specification and
one specification for each group with a formula; groups without a formula are
still included as agents but do not get a separate specification. Select any
output to download it or load it into the editor for generation and verification.
Loading replaces the current editor contents; download outputs before reloading
the page. Generating specifications does not verify them.

Each agent must declare `INTERFACE: [...]`, even if empty; interface variables
must be local to another agent and cannot be updated by the agent listing them.
Generated global and group specifications use `asynchronous-variables` semantics;
group specifications abstract agents outside the group. These specifications must
run with STV v1; the interface selects v1 for specifications with `SEMANTICS` or
`Group` headers and rejects them for v2. Variable semantics cannot be combined
with partial-order reduction. Verification retains the v1 single-agent coalition and algorithm
limitations described above. Generated specifications are limited to 2 MB each
and 16 MB in total.

### A-bisimulation (STV v1)

Open **A-bisimulation**, choose two v1 model specifications and a UTF-8 mapping
file, then edit the syntax-highlighted mapping if needed and check it. The
mapping editor also allows entering a mapping directly and downloading changes;
the original file is not modified. The result reports both directions and
displays both global models. Select a state to highlight every related state in
the other model; selecting from either side supports many-to-many mappings.
Choose a separate automatic layout for each model. Enable **Show all mapped
state IDs** to label every state with its exact counterparts in the other
model, including overlapping mappings and unmapped states. This overview can be
cluttered for large or densely mapped models.
Editing a mapping or changing either model clears the old result. A negative
result means the supplied relation fails, not that every possible mapping fails.

Each mapping rule is `first pattern -> second pattern` on a separate line; `#`
begins a comment. A pattern is `*` or comma-separated `name=value` terms, where
the name is an agent and its local state or a variable and its integer value.
STV pairs only matching states with identical variable valuations. Every first
model state must have a match, and every second model state must be covered for
the backward check to succeed. The first agent of each formula's coalition must
be the same agent in the same position. Each model retains its specified
semantics. The checker generates both complete global models, so large models
may take significant time; the existing 120-second timeout and 25 MB per-graph
limit apply. The resolved relation is limited to 16 MB.

The browser sends the current specification editor contents to the server for
each action. Changes remain in the app and are never saved to the original file;
they are lost on page reload. Editing the specification clears the previous
models and verification result, so generate again before verifying.
The editor highlights STV v2 scanner tokens, including section headers,
keywords, comments, numbers, and operators. Highlighting is not syntax
validation; STV reports errors when the model is generated or verified.
Each run uses an isolated temporary directory which is deleted afterwards.
Normal verification generates or regenerates the models using the current
specification and the formula in the formula editor, passed to STV as an override. On-the-fly
verification (`-m 2`) does not request graph files or produce a highlighted
strategy; any previously displayed graph remains available without its old
strategy highlighting. Enter only the expression, without the `FORMULA:`
prefix. Editing a verified formula clears the previous result and strategy
highlight until the new formula is verified.

For STV v2, select **Add epsilon transitions** before generating or verifying to pass
`--ADD_EPSILON_TRANSITIONS`; changing it clears previously generated models.
Select **Generate a counterexample on failure** to show the checker's reported
path when available. **Generate a natural strategy** displays STV's strategy and
complexity output in a separate window. Natural strategy generation requires
the full global model: STV builds it even with `-m 2`, so this option cannot be
combined with on-the-fly verification. On failure, STV reports that no natural
strategy is present.

Checker warnings, including deadlock warnings, appear alongside results. Checker
output is limited to 2 MB and the checker has a 120-second timeout. Specifications
are limited to 2 MB; graph
files are limited to 25 MB each, or 100 MB for STV v2 generated global and local
graphs. Large models can still exceed these limits or available memory.
Transition labels are hidden on graphs with
more than 100 transitions, but remain available by selecting a transition.
Self-loop labels are placed outside the loop.
For graphs with at most 500 states and 1,500 transitions, self-loops are directed
toward gaps between incident transitions after a layout or node drag. At most
100 incident transitions per state are sampled; larger graphs retain
Cytoscape's default loop positioning for responsiveness.
The development server is intended for local, trusted use; do not expose it to
untrusted users without appropriate isolation, resource limits and authentication.
If running with Gunicorn, its worker timeout must allow for the 120-second
checker timeout plus graph processing (for example, `gunicorn --timeout 180 app:app`).
Configure any proxy timeouts accordingly.

## Tests

```sh
python -m unittest discover -s tests
node --test tests/editor.test.cjs tests/stv-mode.test.cjs tests/bisimulation.test.cjs
```
