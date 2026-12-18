# Execute and observe

In v2 the runner has opened a private browser with fixed environment and
recording settings. Use the supplied task and available tools. Capture each
required PNG during the corresponding active step and report observed evidence.
Leave finalization and exports to the runner.

In v1 stdio sessions call `screencaster_open` with the requested URL, or `{}`
when the host supplied one. Explicit browser settings override v1 defaults
subject to host policy. `outputs.video` enables recording and automatic export.
Without it, request `video: true` at open when raw video is needed. Finish
with `screencaster_finish` and inspect the returned manifest before reporting
files. Avoid duplicate exports.

The host owns launch settings and login. Keep credentials, paths and policies
out of tool arguments. A manual challenge requires host handoff. Never repeat
an uncertain login submission. For configuration questions use
[configuration.md](configuration.md) or the `configuration` help topic.

Inspect `browser_snapshot`. Use its fragment arguments for a large snapshot and
`browser_tools` to discover allowed native names and argument schemas on demand.
Use exact observed refs; refresh after navigation or layout changes. If a target
is clipped, use the discovered `browser_scroll_to` rather than guessing pixels.
`browser_verify_inputs` compares requested values without rewriting fields or
exposing actual sensitive values. Internal browser scripts are not model tools.

With a plan, begin one step through `screencaster_step`, perform the necessary
actions, then complete it with status and observed evidence. A screenshot is not
required for completion. Success must be grounded in the visible result; merely
receiving a tool response does not prove the instruction's goal.

When an action is rejected before dispatch, inspect the cause and correct the
request. If an action has an unknown outcome after dispatch, do not repeat it.
Read current state or let the consumer inspect the service. Use
`screencaster_resolve` only with an explicit applied/not-applied decision and
observed evidence. This is your acknowledgement, not an atomic service receipt.
If the original browser context is lost or the outcome cannot be established,
stop and report it. Do not silently start a new session to replay the mutation.

Use `screencaster_screenshot` with an exact observed ref when highlighting is
wanted. `outputs.screenshots.highlight: true` supplies the highlight default;
otherwise pass `highlight: true` on the call. For an overview without a target,
pass `highlight: false` explicitly when that default is enabled. Never guess a
target or reuse a stale action ref. Plain PNG works without a ref, plan, video or FFmpeg.
PNG defaults to the whole visible viewport. Choose `area: page` only for a full
scrollable page, or `area: element` with an observed ref for an element crop.
Viewport and deviceScaleFactor are optional opening parameters. Original PNG
pixels are retained; use returned metadata rather than assuming image dimensions.
Report unresolved actions and incomplete steps to the host.

Screenshot readiness can be explicit: pass `ready` and `notReady` arrays of exact
observed refs or exact `role` + `name`, with a bounded `timeoutMs`. The library
waits before pixels and checks again afterwards; a failed condition does not
produce a registered screenshot. Refresh refs after layout/navigation changes.

The host can configure `capture.screenshots` (v1 `screenshotPolicy`) with explicit DOM replacements/hide
rules. It is not a model-facing tool argument. Known source values are masked in
observations, configured DOM values are verified before/after capture, and visible
unsupported surfaces fail closed. This is not automatic personal-data detection:
inspect the actual image and report uncertainty. DOM screenshot redaction cannot
sanitize recorded video; the configured combination is refused before startup.
A host manual-auth challenge stops capture; hand off through the host's approved
login flow and continue only after the host has prepared a valid session.

When highlighting, the run registers an unannotated, post-redaction original and
a separate derived PNG with source hash/provenance. Do not delete or overwrite
either. With a screenshot policy, use `screencaster_screenshot` rather than the
native screenshot tool; native forwarding cannot bypass the capture checks.
