# Plan an instruction

1. Use the prepared v2 instruction and its supplied hash. In v1, load Markdown
   with `screencaster_source` before planning.
2. Read the entire selected instruction. Identify goals, original conditions,
   required values and the visible result of each goal.
3. Produce one plan with the returned `sourceSha256` and a `steps` array. Each
   step contains a unique positive `id`, `actionText`, `expectedResult` and an
   exact nonempty `sourceQuote`. `condition` is optional. In v2, list required
   PNG names without extensions in each step’s `screenshots` array.
4. Register it using `screencaster_plan` before recorded actions. Registration
   checks structure, source identity and quotes; you must also review meaning.

Keep a form and its final submission together when completing the goal requires
them. A button can create a draft while a separate interaction opens its editor;
do not invent an intermediate panel as the button's expected result. An optional
branch stays conditional. Do not replace a required action with merely displaying
the control, or submit an incomplete form to satisfy a prematurely split step.

Do not insert service-specific infrastructure preparation into the core plan.
The consumer supplies ready resources and authorization independently. Narration
is optional and is not required to register or execute a plan.
