# Diplodoc Screencaster

Browser guide media generation for documentation.

`@diplodoc/screencaster` records browser guides, screenshots and video from
one private configuration file. A v2 task uses a signed-in local Codex CLI
or Claude Code. The TypeScript API and v1 stdio MCP server also support
host-driven capture. The package keeps output local for review.

Start with [a single screenshot](#first-screenshot-with-v2) or the
[Diplodoc Playground guide](#diplodoc-playground-guide).

## Development

Requires Node.js 24+ and npm 11.5.1+.

Run from this directory:

```sh
npm ci --no-workspaces
npm run build
npm start -- --help
```

Validation and watch mode:

```sh
npm run typecheck
npm run lint
npm test
npm run test:coverage
npm run test:architecture
npm run test:v2
npm run test:package
npm run watch
```

`npm run lint` checks ESLint and Prettier across code, examples, scripts, configuration,
and documentation. `npm run lint:fix` applies ESLint fixes and the shared Diplodoc
formatting rules. Use `npm run format:check` or `npm run format` to check or apply
formatting separately. Generated output and the private `run.config.json` are excluded.

`npm run watch` builds once, then watches core TypeScript, browser programs and
public host examples. Private adapters retain their separate build.

Edit `docs/configuration.md` and `run.config.example.json`, then run
`npm run docs:generate` to synchronize the README configuration section, agent
reference and JSON Schema. `npm run docs:check` verifies these artifacts without
writing. The package check runs this verification in CI.

`npm test` runs the unit and architecture suites. `npm run test:coverage` runs the
same suites with V8 coverage and writes `coverage/lcov.info` for SonarCloud.
Browser integration tests and page-realm scripts are not measured by that report.
`npm run test:v2` exercises the CLI with synthetic browser sessions and local
agent fixtures. The package check repeats those cases after installing the
tarball. Both checks run without a browser, model account or API keys.
Live integration tests run separately with `npm run test:browser` and require
the [browser used by Playwright MCP](#playwright-mcp-setup) and FFmpeg.
FFmpeg must be on `PATH`, or configured with `FFMPEG_PATH`.
Use a recent FFmpeg build with `-/filter_complex` support; FFmpeg 4.4 is too old
for video exports. The build also needs the `libvpx-vp9` and `libopus` encoders.

## Usage

For a v2 batch job, save the [first screenshot example](#first-screenshot-with-v2)
as a new private `run.config.json`. Run `npx screencaster --config run.config.json`
from an installed project or `npm start -- --config run.config.json` after a
local build. The process prints its report and exits. Choose the v1 file in
[stdio and migration](#v1-stdio-and-migration) for an existing MCP client.

For a service requiring login, adapt `run.config.example.json`. Replace its
placeholder `./host/authentication.js`, set the target URL and policy, and
provide the referenced variables through the host or a private `.env`. Never
overwrite an existing private config or print credentials. The package ships
only the credential-free example and editor schema.

The [complete configuration reference](#launch-configuration) is also available
via `screencaster_help({topic: "configuration"})` or `readHarness("configuration")`.

For direct capture with the library:

```js
import {CaptureRun} from '@diplodoc/screencaster';

// The parent directory must exist; each run needs a new directory.
const run = await CaptureRun.create({
  url: 'https://example.com',
  directory: './example-run',
});
try {
  await run.screenshot({name: 'page'});
  const manifest = await run.finish();
  console.log(manifest.artifacts);
} finally {
  await run.browser.close();
}
```

See [the Screencaster skill](.agents/skills/screencaster/SKILL.md) for the instruction and direct-capture
workflows, [browser execution](.agents/skills/screencaster/references/execute.md), and
[media exports](.agents/skills/screencaster/references/media.md). The same guidance is available through
`readHarness()` in the library API.

<!-- launch-configuration:start -->

<!-- Generated from docs/configuration.md; run npm run docs:generate. -->

## Launch configuration

`screencaster --config run.config.json` selects the execution mode by the JSON
`version`. Version 2 runs one task and exits. Version 1 starts the existing
stdio MCP server and waits for a client. Keep separate files for these modes.
The configuration version is independent of the npm package version.

### First screenshot with v2

Use Node.js 24+ and install the package in your project.

```sh
npm install @diplodoc/screencaster
```

Both versions use [Playwright MCP](#playwright-mcp-setup) for capture. The
package starts the driver privately. No separate MCP server configuration
or browser connection settings are needed.

Install and sign in to a local Codex CLI (`codex`) or Claude Code (`claude`).
Choose the provider explicitly. Its CLI must support noninteractive execution
and isolated tool configuration. The agent can consume your account's quota.
An API backend, an unattended CI backend and automatic provider fallback are
unsupported. Login to the agent is independent of login to the target site.

Save this as a new private `run.config.json`. For Claude Code, change
`adapters.agent.provider` to `"claude"`. This workflow needs no FFmpeg,
speech credentials, dotenv file, login module or project skills.

```json
{
  "version": 2,
  "task": {
    "url": "https://example.org/",
    "instruction": {"text": "Capture the page with its heading visible."}
  },
  "adapters": {"agent": {"provider": "codex"}},
  "outputs": {"screenshots": {"required": true}}
}
```

```sh
chmod 600 run.config.json
npx screencaster --config run.config.json
```

The runner prepares its own browser and tools, asks the selected agent to carry
out the task and verifies the requested artifacts. Stdout carries a JSON object
with `directory` and `result`. Inspect `result.json` in the new `runs/run-…`
directory beside the config and follow the registered paths in
`capture/manifest.json`. Expect at least one PNG for this task.
`task/` and `harness/` hold source snapshots and hashes. Treat the entire
run directory as private. A verified capture still needs visual review and a
separate decision to publish.

The library offers `await runFromConfig(path, signal?)` for the same workflow.
`parseV2Config(input)` validates the JSON contract and applies defaults.
Opening files, resolving executables, checking site access and initializing
adapters require launch preparation.

### Playwright MCP setup

The capture driver is `@playwright/mcp`. It uses its own Playwright version
and requires a matching Chromium installation on the host. A run never
downloads a browser or switches drivers. The agent uses Screencaster tools
and has no access to the private driver connection.

If that browser is missing, run the following once from the installed project
or a built Diplodoc workspace. It resolves the CLI from the driver, including
when npm has hoisted dependencies to a workspace root.

```sh
node --input-type=module -e '
import {execFileSync} from "node:child_process"
import {createRequire} from "node:module"
import {dirname, join} from "node:path"
const pkg = createRequire(import.meta.resolve("@diplodoc/screencaster"))
const driver = createRequire(pkg.resolve("@playwright/mcp/package.json"))
const cli = join(dirname(driver.resolve("playwright/package.json")), "cli.js")
execFileSync(process.execPath, [cli, "install", "chromium"], {stdio: "inherit"})
'
```

### Diplodoc Playground guide

This example adds a highlighted video. Install a recent FFmpeg with
`-/filter_complex` support and the `libvpx-vp9` and `libopus` encoders. The
rule permits page interaction only in the Playground subtree. It leaves network
origins for styles, scripts and API requests unrestricted.

```json
{
  "version": 2,
  "task": {
    "url": "https://diplodoc-platform.github.io/transform/",
    "instruction": {
      "text": "In the Playground editor, enter a heading and a short paragraph. Verify the rendered heading in the preview and capture the result."
    }
  },
  "adapters": {"agent": {"provider": "claude"}},
  "browser": {
    "locale": "en-US",
    "colorScheme": "light",
    "viewport": {"width": 1920, "height": 1080}
  },
  "policy": {
    "browser": {
      "inline": {
        "rules": [
          {
            "origin": "https://diplodoc-platform.github.io",
            "pathPrefix": "/transform/",
            "actions": ["read", "act"]
          }
        ]
      }
    }
  },
  "outputs": {
    "screenshots": {"required": true},
    "video": {"name": "walkthrough", "highlights": true}
  },
  "runtime": {"directory": "./runs/playground"}
}
```

Review the registered screenshot, original recording and exported video against
their hashes before copying approved assets to a documentation project.
Screencaster leaves `.yfm` and publication settings untouched. See the Diplodoc
guides in [English](https://github.com/diplodoc-platform/docs/blob/master/en/guides/screencaster.md)
and [Russian](https://github.com/diplodoc-platform/docs/blob/master/ru/guides/screencaster.md)
for documentation integration. Keep existing MCP clients on v1.

### Complete authentication, speech and video example

`run.config.example.json` is the canonical v2 sample. Copy it only to a new
private file. Set `task.url`, the instruction, the policy origin and the
authentication allowlist for your service. Replace `./host/authentication.js`
with a trusted integration exporting `createAuthentication`. This placeholder
is specific to the example. The package supplies no universal login module.

Create a private `.env` beside the config if needed. Set `SCREENCASTER_LOGIN`,
`SCREENCASTER_PASSWORD` and `SPEECHKIT_API_KEY` locally. The login adapter
interprets its own option values using the environment passed by the host.
SpeechKit resolves its built-in secret references separately. The sample
requests a screenshot, silent video and narrated video. Remove both
`adapters.tts` and `outputs.narration` to skip speech.

<!-- config-example:start -->

```json
{
  "$schema": "./run.config.schema.json",
  "version": 2,
  "task": {
    "url": "https://app.example.com",
    "instruction": {
      "text": "Open Settings, verify the page heading and capture it with the heading highlighted. Describe each completed step in a short sentence."
    }
  },
  "adapters": {
    "agent": {
      "provider": "codex"
    },
    "authentication": {
      "module": "./host/authentication.js",
      "options": {
        "allowedOrigins": ["https://app.example.com"],
        "login": {
          "env": "SCREENCASTER_LOGIN"
        },
        "password": {
          "env": "SCREENCASTER_PASSWORD"
        }
      }
    },
    "tts": {
      "provider": "speechkit",
      "options": {
        "apiKey": {
          "env": "SPEECHKIT_API_KEY"
        },
        "voice": "jane",
        "speed": 1
      }
    }
  },
  "browser": {
    "headless": true,
    "locale": "en-US",
    "viewport": {
      "width": 1440,
      "height": 1000
    },
    "deviceScaleFactor": 1,
    "colorScheme": "light"
  },
  "policy": {
    "browser": {
      "inline": {
        "rules": [
          {
            "origin": "https://app.example.com",
            "pathPrefix": "/",
            "actions": ["read", "act"]
          }
        ]
      }
    }
  },
  "outputs": {
    "video": {
      "name": "walkthrough",
      "highlights": true,
      "outline": {
        "color": "#5282FF",
        "width": 5,
        "padding": 15.5,
        "radius": 18,
        "opacity": 1
      }
    },
    "screenshots": {
      "required": true,
      "highlight": true,
      "outline": {
        "color": "#ff4f4f",
        "width": 3,
        "padding": 0,
        "radius": 4,
        "opacity": 1
      }
    },
    "narration": {
      "name": "narrated",
      "captions": true,
      "maxHoldSeconds": 5
    }
  },
  "runtime": {
    "directory": "./runs",
    "envFile": ".env"
  }
}
```

<!-- config-example:end -->

### V2 field reference

`version` must be `2`. Supply `task`, `adapters.agent` and at least one
product. All section objects have fixed keys except custom module options,
task parameters and explicitly open provider data. Unknown fields fail.
`$schema` is an optional editor hint. When the config lives beside
`node_modules`, use
`"./node_modules/@diplodoc/screencaster/run.config.schema.json"`. In a
workspace with hoisted dependencies, adjust that relative path to the
workspace root. `"./run.config.schema.json"` works only with an adjacent
copy. The packaged harness resolves from the installed package in either case.

Launch files for both versions are limited to 4 MiB.
Resolve `--config` from the working directory. Paths inside the file use the
config directory, including relative paths obtained from env references.
Bare executable names use `PATH`. Paths containing separators are resolved
from the config directory. V1 override flags are rejected in v2. Use regular
private files with mode `0600` on POSIX and user-only ACLs on Windows. Keep
credentials out of task text, URLs, parameters and skill files.

#### Task, sources and guidance

| Field                           | Accepted values and defaults                                                                                                                                                                                                                                                                               |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task.url`                      | Required absolute HTTP(S) entry URL without embedded credentials. Browser and authentication permissions must allow the target.                                                                                                                                                                            |
| `task.instruction`              | Exactly one of `{"text":"…"}`, `{"file":"guide.md"}` or `{"url":"https://example.org/guide"}`. Inline text is nonempty Markdown. File and URL sources support optional `format` (`markdown` or `html`, detected when omitted) and optional `sha256` over the original bytes. A mismatch fails preparation. |
| `task.parameters`               | Optional JSON object up to 64 KiB, default `{}`. Provide nonsecret task data for the agent.                                                                                                                                                                                                                |
| `harness.skills`                | Optional ordered array of up to 256 Markdown sources with `file` or `url` and optional `sha256`. The packaged guidance is always included. Declared references are read on demand. Local references stay under the skill directory. The combined guidance limit is 8 MiB.                                  |
| `policy.sources.allowedOrigins` | Optional list of up to 256 exact HTTP(S) origins without trailing slashes. Each URL defaults to its own origin. Every redirect must be allowed. An empty list denies remote reads. Independent of browser policy.                                                                                          |

Source documents are limited to 2 MiB each. Use 64 hexadecimal digits for
SHA-256. A remote read permits up to five redirects and has a 30-second timeout.
The instruction describes the task. Skills and page content cannot grant
permissions.

#### Browser, privacy and products

| Field                                         | Accepted values and defaults                                                                                                                                                                                                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `browser`                                     | Optional fixed environment. Headless defaults to `true`, viewport to 1280 × 720 CSS pixels and scale to `1`. Supply both positive integer dimensions. `deviceScaleFactor` is a positive finite number. `locale` and `colorScheme` (`light`, `dark`, `no-preference`) default to browser settings. |
| `policy.browser`                              | Choose `{"inline":{…}}` or `{"file":"./policy.json"}` using the browser policy fields below. The default allows reads and interactions on the entry origin. `evaluate` needs a separate grant. Put `networkAllowedOrigins` beside `rules`. Conflicts with `adapters.browserPolicy`.               |
| `capture.video`                               | Omit to follow `outputs.video`. Set `true` to keep raw recording without requiring export. Set `false` to forbid recording, which conflicts with `outputs.video`. Recording requires FFmpeg.                                                                                                      |
| `capture.screenshots`                         | Optional host policy with `requireRedaction` and `redaction` as detailed below. Active redaction needs a browser network guard. DOM redaction conflicts with all recording. Conflicts with `adapters.screenshotPolicy`.                                                                           |
| `outputs.screenshots.required`                | Boolean, default `false`. Set `true` to require a registered screenshot linked to a successful step. Plan-specific requirements still apply.                                                                                                                                                      |
| `outputs.screenshots.highlight` and `outline` | Optional styling for observed targets. A plain screenshot is the default. Styling alone requests no product.                                                                                                                                                                                      |
| `outputs.video`                               | Optional export object. `{}` enables recording and automatic export. Supports `name`, `highlights` and `outline`.                                                                                                                                                                                 |
| `outputs.narration`                           | Optional export object. Requires both `outputs.video` and `adapters.tts`. Supports `name`, `captions` and `maxHoldSeconds`. Use different export names.                                                                                                                                           |

Choose at least one of `outputs.screenshots.required: true`, `outputs.video`
or `capture.video: true`. The output settings below detail shared export
names and style limits. Capture timing, current target references, readiness
conditions and screenshot areas belong to individual calls. Registered PNGs
retain original post-redaction pixels and hashes independently of previews.

#### Adapters and tools

`adapters.agent.provider` is required and accepts `codex` or `claude`.
Override the binary with `adapters.agent.options.executable`. Other adapters
are optional. A trusted module adapter supplies a config-relative `module`
and a host-defined `options` object, defaulting to `{}` unless required.
Module code executes on the host. Review it before granting access.

| Field under `adapters`             | Capability                                                                                                                                                                                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `authentication`                   | A module exporting `createAuthentication`, or the `storage-state` provider below. Omit for a public page.                                                                                                                                        |
| `tts`                              | `{"provider":"speechkit","options":{…}}` or a module exporting `createTts` with required `options`. See the SpeechKit settings below.                                                                                                            |
| `instructionLoader`, `skillLoader` | Each module exports `createLoader` for one remote request at a time. Default readers enforce source limits and redirect policy.                                                                                                                  |
| `browserPolicy`                    | A module exporting `createBrowserPolicy` that supplies browser permissions.                                                                                                                                                                      |
| `screenshotPolicy`                 | A module exporting `createScreenshotPolicy` that supplies the screenshot privacy policy.                                                                                                                                                         |
| `tools`                            | Array of trusted `createTools` modules or `{"provider":"commands","options":{…}}`. Choose exactly one of `options.inline` and `options.file` for a commands manifest. Relative tool paths in a file use its directory. No extensions by default. |

For a prepared session, **replace the entire value of**
`adapters.authentication` with the snippet below. `options.path` accepts a
path string or an env reference to a path. Keep Playwright storage state in a
separate private file. The top-level `storageState` field is exclusive to v1.

```json
{"provider": "storage-state", "options": {"path": {"env": "SCREENCASTER_STORAGE_STATE"}}}
```

Omitting `actions` selects the built-in tools `screencaster_help`,
`screencaster_plan`, `screencaster_step`, `browser_snapshot`, `browser_tools`,
`browser_action`, `screencaster_screenshot`, `screencaster_resolve`,
`screencaster_edit_proposal` and `screencaster_state`. The baseline also includes
`screencaster_reference` when reference access is available.

`actions.allow` **replaces** this set with exact, unique registered names.
Include plan and step tools and a capture tool for required screenshots.
Registering an extension alone does not grant access. `browser_action` still
checks native actions against the page policy. The runner owns session opening,
finalization and output verification.

#### Runtime and results

| Field                        | Accepted values and defaults                                                                                                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime.directory`          | Parent for unique run directories, default `./runs`.                                                                                                                       |
| `runtime.envFile`            | Explicit dotenv path, none by default. At most 64 KiB. Existing process values win, including empty values. V2 loads a per-run copy. Strings never expand shell variables. |
| `runtime.executables.ffmpeg` | Executable name or path, default `ffmpeg`. Set this in v2 even if an older workflow used `FFMPEG_PATH`.                                                                    |
| `agent.timeoutMs`            | Positive integer up to 86,400,000, default 1,800,000 (30 minutes).                                                                                                         |
| `agent.maxToolCalls`         | Positive integer, default 100. Invalid and denied calls also consume the budget.                                                                                           |

Read `result.status` together with `taskComplete`, `outputsComplete`,
`verified`, `cleanup` and `artifacts`. Visual approval stays `pending` and
publication stays `draft`. Process exit codes are `0` for `completed`,
`1` for `failed`, `2` for `invalid`, `3` for `needsInput`, `4` for `limit`
and `130` for `cancelled`. A failure before workspace creation may leave no
report. The runner reserves 30 seconds for cleanup outside the agent budget.
Preserve available evidence after failure. Never retry a mutation
whose outcome is unknown.

### V1 stdio and migration

An MCP client can keep starting `screencaster --config launch.json` with
this v1 file. It then calls `screencaster_open({})`, performs the scenario
and calls `screencaster_finish`. Keep stdout reserved for JSON-RPC.

```json
{"version": 1, "directory": "./runs", "browser": {"url": "https://example.org/"}}
```

To move a workflow to v2, create a separate private file. Supply the task
instruction, local agent and required product. `migrateLaunch(input, options)`
performs an in-memory conversion. Pass an absolute `cwd` and the paths `sourceDirectory` and
`targetDirectory`, plus any legacy `flags`, `ffmpegPath` and new `task`,
`agent` and `requireScreenshots` choices. Use `config` only when `complete` is
true. Otherwise inspect `issues` and complete the unversioned `draft` locally.
It never imports an aggregate provider to infer permissions. When moving the
file, check relative paths inside opaque module options and environment
variables such as the path to a prepared storage state.

| V1                                    | V2                                                                                              |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `directory`, `envFile`, `FFMPEG_PATH` | `runtime.directory`, `runtime.envFile`, `runtime.executables.ffmpeg`                            |
| `browser.url`, `browser.video`        | `task.url`, `capture.video`. Keep the remaining environment fields in `browser`.                |
| `policy`                              | `policy.browser.inline` or `policy.browser.file`                                                |
| `screenshotPolicy`                    | `capture.screenshots`                                                                           |
| `authentication`, `storageState`      | Choose one `adapters.authentication` source.                                                    |
| `tts`, `providers`                    | `adapters.tts` and explicit per-capability modules. Review aggregate provider modules manually. |
| `outputs`                             | Keep the same export settings. Choose `outputs.screenshots.required` explicitly.                |

The rest of this reference uses v1 paths. Shared option tables describe the
same underlying browser settings, output styles, credentials, policy rules and
redaction limits at their v2 locations above. Open-time overrides apply to v1
only.

### V1 top-level fields and precedence

All objects have a fixed set of keys unless stated otherwise. Unknown keys and
`null` are rejected; omission means use the documented default. JSON has no
comments. `envFile` explicitly loads a dotenv file; omission loads none.
Strings do not expand `$VAR` or `${VAR}` and no shell commands are evaluated.
Only the explicit `{ "env": "NAME" }` forms below read environment variables.
An environment name must match `[A-Za-z_][A-Za-z0-9_]*`.

| Field                    | Accepted values                                                                      | Default / meaning                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `$schema`                | Optional string pointing to the JSON Schema; used by editors and ignored at runtime. | The sample uses `./run.config.schema.json`.                                                                                |
| `version`                | Integer `1` only; required in a file.                                                | Config format version.                                                                                                     |
| `envFile`                | Optional nonempty dotenv file path, relative to the config.                          | No implicit loading. File values fill only unset process variables before session resolution and provider imports.         |
| `directory`              | Nonempty path string.                                                                | No default; supply here or with `--directory`. Parent for separate per-run directories.                                    |
| `browser`                | Object described below.                                                              | No configured browser overrides.                                                                                           |
| `outputs`                | Object described below.                                                              | No automatic export; plain screenshots by default.                                                                         |
| `tts`                    | Object with `options` and exactly one of `provider` or `module`.                     | Built-in SpeechKit or a custom trusted TTS factory.                                                                        |
| `tts.provider`           | `"speechkit"`.                                                                       | Select the built-in integration; mutually exclusive with `module`.                                                         |
| `tts.module`             | Nonempty trusted module path.                                                        | Alternative custom factory; must export `createTts`.                                                                       |
| `tts.options`            | JSON object defined by the factory.                                                  | SpeechKit options are listed below.                                                                                        |
| `authentication`         | Object with required `module` and `options`.                                         | No config-supplied authentication callback.                                                                                |
| `authentication.module`  | Nonempty path to an importable trusted module.                                       | Required with `authentication`; exports `createAuthentication(options, {baseDirectory})`.                                  |
| `authentication.options` | JSON object with string keys; values defined by the module.                          | Required with `authentication`; not passed to model-facing tools. Custom options are defined by the host module.           |
| `storageState`           | Nonempty file path **or** `{ "env": "NAME" }`.                                       | No prepared session. An env reference must resolve to a nonempty path, not session JSON. Alternative to authentication.    |
| `providers`              | Nonempty trusted module path.                                                        | No provider module. It must export at least one of `loader`, `tts`, `policyFactory`, `authentication`, `screenshotPolicy`. |
| `policy`                 | Nonempty JSON file path **or** the inline policy object below.                       | Without a provider policy or DOM redaction, allow `read` and `act` on the opened target origin.                            |
| `screenshotPolicy`       | Inline object described below.                                                       | No configured DOM redaction; a provider may supply it instead.                                                             |

Paths in JSON are relative to the config file's directory. This also applies to
relative paths obtained through `storageState.env`. CLI path overrides are
relative to the working directory. `--config` is itself resolved from the working
directory. `--directory`, `--providers`, `--storageState`, and `--policy` replace
the corresponding JSON values; inline objects are not merged with file contents.

Explicit `screencaster_open` browser arguments replace matching `browser` fields;
nested objects such as `viewport` are replaced as a whole. A default `browser.url`
allows an empty open call; otherwise `url` is required on that call. Overrides
cannot bypass host policies or disable recording required by `outputs.video`.

Provider modules may combine capabilities, but duplicate sources are rejected:

- `storageState` with authentication from either JSON or providers;
- `authentication` in both JSON and providers;
- `policy` with a provider's `policyFactory`;
- `screenshotPolicy` in both JSON and providers;
- `tts` in both JSON and providers.

A config containing `authentication` or `tts` must be a regular file, not a symlink, and
have exactly `0600` permissions on POSIX. On Windows use user-only ACLs. Keep
credentials and session contents out of logs, tool arguments, and committed files.

### Browser settings

| Field                       | Accepted values                                           | When omitted                                                                                                                                                                                                                                                            |
| --------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `browser.url`               | Absolute HTTP(S) target URL without embedded credentials. | Must be supplied to `screencaster_open`. Access also depends on the policy and authentication allowlist.                                                                                                                                                                |
| `browser.headless`          | `true` or `false`.                                        | `true`: no visible capture window. `false`: visible capture window. Independent of the login window.                                                                                                                                                                    |
| `browser.video`             | `true` or `false`.                                        | Recording off unless `outputs.video` is present. `true` alone records raw video for manual export; `false` conflicts with `outputs.video`.                                                                                                                              |
| `browser.locale`            | Nonempty locale string, e.g. `en-US` or `ru-RU`.          | No locale override; browser-driver default. Sets `navigator.language`, `Accept-Language`, and locale-sensitive formatting. The browser must support the locale.                                                                                                         |
| `browser.colorScheme`       | `light`, `dark`, or `no-preference`.                      | No color-scheme override; browser-driver default. Sets the CSS `prefers-color-scheme` preference. `no-preference` leaves the effective theme to the browser/environment; it does not guarantee a light theme. Use explicit `light` or `dark` for reproducible captures. |
| `browser.viewport.width`    | Positive integer, CSS pixels.                             | `1280` when the whole viewport is omitted.                                                                                                                                                                                                                              |
| `browser.viewport.height`   | Positive integer, CSS pixels.                             | `720` when the whole viewport is omitted. Both dimensions are required when `viewport` is supplied.                                                                                                                                                                     |
| `browser.deviceScaleFactor` | Positive finite number, e.g. `1` or `2`.                  | `1`. PNG device pixels scale with this value; video recording size follows the viewport.                                                                                                                                                                                |

Language and theme apply to the owned capture context before its first navigation,
including screenshots and recordings. To switch them, change `browser.locale`
and/or `browser.colorScheme` and start a new run. For example, use `ru-RU` and
`dark` for a Russian dark-theme capture, or `en-US` and `light` for an English
light-theme capture. `screencaster_open` can override these defaults per new run;
`BrowserSession` and `CaptureRun.create` accept the same fields directly.

These preferences affect sites that follow browser language and CSS media queries.
An application's account settings, cookies, URL language or explicit theme can take
precedence. Screencaster does not translate page content or modify stored account
preferences. The host authentication browser has its own settings. Existing config
files without these fields keep their previous behavior.

### Output settings

| Field                              | Accepted values                                                                  | When omitted                                                                                                                              |
| ---------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `outputs.video`                    | Object, including `{}`. Not a boolean.                                           | No automatic recording/export. Presence enables recording and one export during finish.                                                   |
| `outputs.video.name`               | 1–80 ASCII letters, digits, `_`, `-`; first character must be a letter or digit. | `walkthrough`. A new directory name inside the run, not a filename or external path.                                                      |
| `outputs.video.highlights`         | `true` or `false`.                                                               | `false`. `true` adds outlines for measured action targets to the exported video. It does not invent targets for actions without geometry. |
| `outputs.narration`                | Object, including `{}`.                                                          | Omitted: no automatic narration. Requires `outputs.video`, a TTS provider, and an instruction plan with successful recorded interactions. |
| `outputs.narration.name`           | Same naming rules as video; must differ from video name.                         | `narrated`; final video is `<name>/video.webm`.                                                                                           |
| `outputs.narration.captions`       | `true` or `false`.                                                               | `false`; `true` also writes WebVTT/JSON captions.                                                                                         |
| `outputs.narration.maxHoldSeconds` | Number from `0` through `5`.                                                     | `5`; maximum additional still-frame hold to fit speech.                                                                                   |
| `outputs.screenshots`              | Object, including `{}`.                                                          | No screenshot defaults.                                                                                                                   |
| `outputs.screenshots.highlight`    | `true` or `false`.                                                               | `false` behavior. `true` outlines the exact target of each screenshot call; `false` produces plain PNGs by default.                       |

Both `outputs.screenshots.outline` and `outputs.video.outline` accept a partial
style object. Setting a style does not enable highlighting; keep `highlight` or
`highlights` enabled as appropriate.

| Style field | Accepted values                                                     | Screenshot default | Video default |
| ----------- | ------------------------------------------------------------------- | ------------------ | ------------- |
| `color`     | Six-digit hex color (`#RRGGBB`).                                    | `#ff4f4f`          | `#5282FF`     |
| `width`     | Number greater than 0 and at most 256 CSS pixels.                   | `3`                | `5`           |
| `padding`   | Number from 0 through 256 CSS pixels outside the target.            | `0`                | `15.5`        |
| `radius`    | Number from 0 through 256 CSS pixels; clamped to fit the rectangle. | `4`                | `18`          |
| `opacity`   | Number from 0 (transparent) through 1 (opaque).                     | `1`                | `1`           |

Screenshot styles scale with device pixel ratio; video styles scale with the
recorded viewport. Off-image parts are clipped. Each screenshot/export call can
supply `outline` to override individual configured fields. The resolved style is
recorded in screenshot metadata or the export timeline. Narration, edits and clips
inherit the source export's style; narration and edits can override individual
fields with `outline`. Older exports without style metadata use the video defaults.

With the example settings, a screenshot call needs only its name and a current
observed `ref`; do not repeat `highlight: true`. An overview can explicitly pass
`highlight: false` without a ref. Missing highlight targets are rejected, not
guessed from a previous interaction. Screenshot calls still choose their timing,
`area`, `ready`, `notReady`, and `timeoutMs`; these are not launch config fields.

Finish retains the raw recording and registers `<name>/video.webm` plus media
metadata. Repeated finish calls return existing artifacts without exporting again.
An export failure marks the run as failed with an error; keep the raw recording
and retry manually under a new export name. Additional manual exports remain
available. Highlighted screenshots retain their clean original and source hash.
Changing the config cannot create video for an earlier unrecorded run.

Automatic narration speaks each successful step’s `actionText` (1–1000 characters),
anchored to its first confirmed recorded interaction. Steps without interactions
and failed/skipped steps are omitted. Use short, source-grounded spoken sentences
in the plan. Missing anchors or speech that cannot fit cause an explicit failure;
the silent export and completed speech cache are retained. The narrated export
inherits video highlights. No credentials enter the manifest. For direct capture
without a plan, omit automatic narration and use explicit `screencaster_narrate`.

To disable automatic video, **omit** `outputs.video` and `outputs.narration`. Also omit `browser.video`
or set it to `false` to disable raw recording. To keep raw recording only, omit
`outputs.video` and keep `browser.video: true`. For plain exported video, retain
`outputs.video` and set `highlights: false`. For plain screenshots, set
`outputs.screenshots.highlight: false` or omit it.

FFmpeg must be installed with the encoders/features described in Development.
The process uses `FFMPEG_PATH` if set, otherwise `ffmpeg` from `PATH`. There is no
`ffmpegPath` JSON field. Manual narration, captions, clips, and editorial
illustration jobs also remain available through separate media tools.

### Custom authentication options

`authentication.module` points to a trusted host module exporting
`createAuthentication(options, {baseDirectory})`. It returns a `HostAuthenticator`
with exact `allowedOrigins` and an `authenticate` callback. The module defines
its own `options` schema and owns login, credentials and manual challenges.
The package does not provide a universal username/password login flow.

```json
{
  "authentication": {
    "module": "./host/authentication.js",
    "options": {
      "allowedOrigins": ["https://app.example.com"],
      "login": {"env": "SCREENCASTER_LOGIN"},
      "password": {"env": "SCREENCASTER_PASSWORD"}
    }
  }
}
```

The v2 sample uses this same host contract inside `adapters`. Remove `storageState`
when using it. The following option names are a convention for your adapter,
not additional core fields:

| Example option   | Meaning                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------- |
| `allowedOrigins` | Exact HTTPS origins accepted by the host authenticator. Keep them aligned with the capture target and policy. |
| `login`          | `{ "env": "SCREENCASTER_LOGIN" }`; the host module reads that process variable.                               |
| `password`       | `{ "env": "SCREENCASTER_PASSWORD" }`; the host module reads that process variable without logging it.         |

A service-specific adapter may require more settings or use a different options
schema; document those in the consuming project. Do not add arbitrary options to
this sample as if they were supported by every authenticator. The generic wrapper in `examples/host-adapters/host.ts` shows target
validation and callback error handling. See the host adapter guide for the
ready/challenge result contracts and session ownership.

### Prepared sessions and provider modules

To reuse a session, **remove** `authentication` and use one of these top-level
replacements. The file contains Playwright storage state; the config contains
only its path. Omit both authentication and storage state for an unauthenticated
target.

```json
{"storageState": "/absolute/path/to/browser-state.json"}
```

```json
{"storageState": {"env": "SCREENCASTER_STORAGE_STATE"}}
```

Use `"providers": "./host-providers.mjs"` for trusted executable callbacks. A
module must export at least one recognized capability: `loader` (instruction
loader function), `tts` (provider with `identity` and `synthesize`), `policyFactory`
(function returning a `BrowserPolicy`), `authentication` (host authenticator), or
`screenshotPolicy` (DOM policy object). These are module exports, not additional
top-level JSON fields. The duplicate-source rules above still apply. Host-specific
URLs, credentials, and callback implementation belong in that trusted module.

### SpeechKit, IAM, and external values

The bundled SpeechKit factory is configured directly in the private JSON:
`tts.provider: "speechkit"`, with the following
`tts.options`. No custom JavaScript module is needed. The complete example above
uses `apiKey: {"env": "SPEECHKIT_API_KEY"}` and automatic narration.
Browser and SpeechKit credentials are separate.

Select exactly one authentication mode. `apiKey` is the simplest option: it is
sent directly to SpeechKit. `iamToken` is a ready short-lived token.
`serviceAccountKey` contains an authorized-key JSON used to obtain and refresh
an IAM token; `serviceAccount` provides the same key material as separate fields.
These are different credential types, but all secret values use the same
string, `env`, or `file` source format:

| Field under `tts.options`         | Accepted values / behavior                                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apiKey`                          | Secret source containing a SpeechKit API key.                                                                                                     |
| `iamToken`                        | Secret source containing a ready IAM token; no renewal in this mode.                                                                              |
| `serviceAccountKey`               | Secret source containing authorized-key JSON with nonempty `id`, `service_account_id`, `private_key`; obtains/refreshes IAM tokens automatically. |
| `serviceAccount`                  | Object with required `keyId`, `serviceAccountId`, `privateKey`; alternative to complete JSON; obtains/refreshes IAM tokens automatically.         |
| `serviceAccount.keyId`            | Nonempty authorized-key ID (`id`/`kid`), or `{ "env": "NAME" }`.                                                                                  |
| `serviceAccount.serviceAccountId` | Nonempty service-account ID, or `{ "env": "NAME" }`.                                                                                              |
| `serviceAccount.privateKey`       | Secret source containing the PEM private key. PEM alone does not contain the two required IDs.                                                    |
| `folderId`                        | Optional nonempty folder ID; accepted only with ready `iamToken`. Omit for API-key and service-account modes.                                     |
| `voice`                           | Default `jane`; 1–64 lowercase ASCII letters, digits, `_`, `-`, starting with a letter; must also be supported by SpeechKit.                      |
| `speed`                           | Finite number from `0.1` through `3`; default `1`.                                                                                                |

Every secret source accepts exactly one representation:

| Representation                             | Meaning                                                                                                                                |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Nonempty string                            | Literal value in the private JSON.                                                                                                     |
| `{ "env": "NAME" }`                        | Nonempty process env value; name matches `[A-Za-z_][A-Za-z0-9_]*`. Supports `envFile` values; existing process values take precedence. |
| `{ "file": "/absolute/path/to/key.json" }` | UTF-8 text from a config-relative regular file; no symlink, POSIX mode `0600`, at most 64 KiB.                                         |

Secret text is trimmed and resolved during launch, before browser startup. Secret
values are not returned as public server fields or written to manifests. IAM uses
a PS256-signed JWT and exchanges it at the fixed endpoint
`https://iam.api.cloud.yandex.net/iam/v1/tokens`, with a 30-second timeout and no
redirects. Tokens are cached until one minute before expiry. The exchange starts
when synthesis first needs a token. No JWTs or tokens are printed.

Service-account setup using separate dotenv fields (replace `apiKey` with this
`serviceAccount` object inside `tts.options`):

```json
{
  "serviceAccount": {
    "serviceAccountId": {"env": "SPEECHKIT_SERVICE_ACCOUNT_ID"},
    "keyId": {"env": "SPEECHKIT_SERVICE_ACCOUNT_KEY_ID"},
    "privateKey": {"env": "SPEECHKIT_PRIVATE_KEY"}
  }
}
```

```dotenv
SPEECHKIT_SERVICE_ACCOUNT_ID=REPLACE_ACCOUNT_ID
SPEECHKIT_SERVICE_ACCOUNT_KEY_ID=REPLACE_KEY_ID
SPEECHKIT_PRIVATE_KEY='-----BEGIN PRIVATE KEY-----
REPLACE_PEM_BODY
-----END PRIVATE KEY-----'
```

Alternative `tts.options` examples (replace the current authentication mode):

```json
{"apiKey": {"env": "SPEECHKIT_API_KEY"}, "voice": "jane", "speed": 1}
```

```json
{"iamToken": {"env": "SPEECHKIT_IAM_TOKEN"}, "folderId": "REPLACE_FOLDER_ID"}
```

```json
{"serviceAccountKey": {"env": "SPEECHKIT_SERVICE_ACCOUNT_KEY"}}
```

Synthesis uses the fixed endpoint
`https://tts.api.cloud.yandex.net/tts/v3/utteranceSynthesis`, a 120-second timeout,
1–1000 characters per phrase, and an 8 MiB response limit. These limits are not
launch settings. The library does not invoke `yc iam create-token`. Configuring
TTS without `outputs.narration` only enables manual `screencaster_narrate` calls.

Existing module-based configs, including the old example wrapper, remain supported.
The factory is also exported as `@diplodoc/screencaster/providers/speechkit-factory`.

Custom `providers` modules exporting `tts` and custom `tts.module` factories remain
supported, but cannot both supply TTS. Their options belong to the host. The
TypeScript `SpeechKitProvider` also accepts `getIamToken` and `request` callbacks;
functions cannot be supplied as JSON.

| Other external value                  | Where configured                                              |
| ------------------------------------- | ------------------------------------------------------------- |
| Prepared browser session              | `storageState` path or `storageState.env`; separate from IAM. |
| FFmpeg executable                     | `FFMPEG_PATH`, otherwise `ffmpeg` on `PATH`.                  |
| Custom instruction-loader credentials | Trusted module exporting `loader`.                            |
| Agent/model credentials               | Consuming host; not used by this library.                     |

#### Local dotenv file

`envFile` uses Node.js dotenv syntax: `NAME=value`, comments and quoted multiline
values. It never sources a shell, executes commands or expands other variables.
For a service account, prefer separate `SPEECHKIT_SERVICE_ACCOUNT_ID`,
`SPEECHKIT_SERVICE_ACCOUNT_KEY_ID` and `SPEECHKIT_PRIVATE_KEY` variables. The PEM
uses a quoted multiline value. A complete authorized-key JSON in one variable
remains an alternative for exported keys; preserve JSON's literal `\n` escapes
inside `private_key` in that mode. Select one TTS authentication mode in JSON; extra unused env
variables do not enable another mode.

The file must be regular, not a symlink, at most 64 KiB and mode `0600` on POSIX.
A configured missing or unreadable file fails the launch. Existing process values
win, including empty values. Loaded values remain in the server process for host
callbacks; they are not returned in launch options or manifests. Do not share a
server process across unrelated credential environments. Omit `envFile` when CI
or the MCP host already injects variables. GUI clients need not inherit the shell
when the config names an env file.

Browser storage state is still a Playwright JSON file; `.env` holds its path.
Video and screenshots remain under `directory`. No `private/` directory is needed.
Legacy literal and file secret sources remain supported. `.env` and `.env.*` are
ignored, except the credential-free `.env.example`. Never print the environment,
private config or dotenv file while diagnosing access.

### Browser policy fields

`policy` accepts an inline object or a path to a JSON file containing that same
object. With neither policy nor active DOM redaction, the default allows reads
and interactions on the target origin; it does not supply a network allowlist.
Active DOM redaction without an explicit policy selects the restrictive capture
policy automatically. Review the application's asset/API origins when supplying
an allowlist: missing CDN origins can prevent styles or data from loading.

| Field under `policy`                 | Accepted values                                                                              | Default / meaning                                                                                                                                              |
| ------------------------------------ | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rules`                              | Required nonempty array of rule objects.                                                     | No implicit rules in a supplied policy. A matching rule must grant the requested action.                                                                       |
| `rules[].origin`                     | Required exact HTTP(S) origin without credentials, path, query, fragment, or trailing slash. | Origin to which this rule applies.                                                                                                                             |
| `rules[].path`                       | Exact normalized path beginning with `/`, without query or fragment.                         | Any path unless `pathPrefix` is supplied. Mutually exclusive with `pathPrefix`.                                                                                |
| `rules[].pathPrefix`                 | Path prefix beginning with `/`.                                                              | Any path. Matches the prefix itself and its descendants at a `/` boundary; `/settings` does not match `/settings-old`.                                         |
| `rules[].actions`                    | Required nonempty array containing `read`, `act`, and/or `evaluate`.                         | `read`: observations/navigation/screenshots; `act`: interaction tools; `evaluate`: browser evaluation permission. Additional runtime restrictions still apply. |
| `networkAllowedOrigins`              | Nonempty array of exact HTTP(S) origins.                                                     | No network-origin allowlist. Include every reviewed asset/API origin needed by the page.                                                                       |
| `readOnlyNetwork`                    | Object with required `postReads` array.                                                      | No read-only method guard. If supplied, allows GET/HEAD/OPTIONS and only listed POST reads. Cannot coexist with `capture`.                                     |
| `readOnlyNetwork.postReads`          | Array of `{ "origin": "...", "path": "/..." }`, including `[]`.                              | Required within `readOnlyNetwork`. These must be reviewed read endpoints, not write endpoints.                                                                 |
| `readOnlyNetwork.postReads[].origin` | Exact HTTP(S) origin.                                                                        | Required; must be in `networkAllowedOrigins` when that allowlist exists.                                                                                       |
| `readOnlyNetwork.postReads[].path`   | Exact normalized path beginning with `/`, without query or fragment.                         | Required. No wildcards or method/name heuristics.                                                                                                              |
| `capture`                            | Object described below.                                                                      | No restrictive capture profile.                                                                                                                                |

For a policy file, replace the inline object with `"policy": "./capture-policy.json"`.
To restrict one path, use a rule such as:

```json
{
  "rules": [
    {
      "origin": "https://app.example.com",
      "path": "/settings",
      "actions": ["read", "act"]
    }
  ]
}
```

#### Restrictive capture profile

When `policy.capture` is present, every rule must grant only `read`. Navigation
is restricted to exact listed URLs, interaction tools to reviewed action entries,
and networking to read methods plus listed POST reads. Popups, downloads, and
redirects are blocked; violations stop capture. Do not enable this profile for a
scenario that needs writes. It cannot coexist with `readOnlyNetwork`.

| Field under `policy.capture` | Accepted values                                                                                | Default / meaning                                                                                                                                                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `navigationUrls`             | 1–100 absolute HTTP(S) URLs; each at most 8192 characters.                                     | In **JSON**, omission supplies no navigation URLs: list them explicitly. URLs are normalized with fragments removed; query strings remain significant. Each URL must match a read rule and any network allowlist. |
| `postReads`                  | 0–100 `{origin, path}` objects with the same constraints as above.                             | `[]`: no POST requests permitted.                                                                                                                                                                                 |
| `deniedHosts`                | 0–100 lowercase hostnames, no scheme, path, port, or trailing dot.                             | `[]`. Each entry denies that hostname and all its subdomains.                                                                                                                                                     |
| `readOnlyActions`            | 0–1000 action objects described below.                                                         | `[]`: no interaction tools permitted.                                                                                                                                                                             |
| `networkAllowedOrigins`      | 1–100 exact origins in the shared capture options schema.                                      | This nested option is used by the TypeScript `createCapturePolicy()` factory, **not applied by the JSON loader**. In JSON use `policy.networkAllowedOrigins`; do not rely on this nested key.                     |
| `readOnlyActions[].origin`   | Required exact HTTP(S) origin, at most 8192 characters.                                        | Must be covered by a read rule.                                                                                                                                                                                   |
| `readOnlyActions[].path`     | Required exact normalized path beginning with `/`, at most 4096 characters, no query/fragment. | Current page on which the action is allowed.                                                                                                                                                                      |
| `readOnlyActions[].tool`     | `browser_click`, `browser_hover`, `browser_scroll_to`, or `browser_press_key`.                 | Required; no other tool values.                                                                                                                                                                                   |
| `readOnlyActions[].ref`      | 1–256 ASCII letters, digits, `_`, `-`.                                                         | Required for click/hover/scroll; use an exact currently observed ref. Not allowed for press-key entries.                                                                                                          |
| `readOnlyActions[].key`      | `Escape` only.                                                                                 | Required for press-key entries; not allowed for click/hover/scroll entries.                                                                                                                                       |

The TypeScript factory supplies target-derived defaults for navigation/origins;
an inline JSON `capture` object does not. Persisted refs can become stale: refresh
the host's reviewed actions rather than guessing references or widening policy.

Example read-only policy replacement (no POST endpoints or interactions allowed):

```json
{
  "policy": {
    "rules": [{"origin": "https://app.example.com", "actions": ["read"]}],
    "networkAllowedOrigins": ["https://app.example.com", "https://static.example.org"],
    "capture": {
      "navigationUrls": ["https://app.example.com"],
      "postReads": [],
      "deniedHosts": [],
      "readOnlyActions": []
    }
  }
}
```

This is a configuration example, not an exhaustive service asset/API inventory.
Add only verified origins and read endpoints required by the authorized scenario.

### Screenshot privacy settings

| Field under `screenshotPolicy`  | Accepted values                                                           | Default / meaning                                                                |
| ------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `requireRedaction`              | `true` or `false`.                                                        | `false`. `true` requires at least one replacement or hide rule.                  |
| `redaction`                     | Object with `replacements` and/or `hide`.                                 | No DOM redaction. Its presence, even `{}`, is incompatible with video recording. |
| `redaction.replacements`        | Array of 0–64 replacement objects.                                        | `[]`. Source strings must be unique.                                             |
| `redaction.replacements[].from` | String of 3–2048 characters.                                              | Required; literal DOM source value to replace, not a regular expression.         |
| `redaction.replacements[].to`   | String of 0–2048 characters.                                              | Required; may be empty, but cannot contain its corresponding source string.      |
| `redaction.hide`                | Array of 0–32 nonempty CSS selector strings, each at most 512 characters. | `[]`. Hide matching DOM elements during capture. Invalid selectors fail capture. |

To use redaction, remove `outputs.video` and `outputs.narration`, set `browser.video: false`, and use a
policy with a network guard (`capture` or `readOnlyNetwork`); active redaction
with an explicit unguarded policy is refused. If policy is omitted, the library
selects a restrictive capture policy. Replace the sample's screenshot policy with:

```json
{
  "screenshotPolicy": {
    "requireRedaction": true,
    "redaction": {
      "replacements": [{"from": "Sample Operator", "to": "Demo User"}],
      "hide": ["[data-private]"]
    }
  }
}
```

These are illustrative values/selectors: choose actual reviewed rules locally.
DOM redaction is not OCR or automatic personal-data detection. Unsupported visible
surfaces or unstable evidence can cause capture to fail. With screenshot policy
configured, use `screencaster_screenshot`; native screenshot forwarding is blocked.
Keep machine, visual, and publication review separate.

### Editor validation and diagnostics

The shipped `run.config.schema.json` combines the input schemas for v1 and v2.
Use the sample's `$schema` in a checkout, or point it to the schema beside an
installed package. It describes built-in TTS options, bounds and mutually
exclusive credential forms. Custom factory options remain defined by the host.
Cross-field policy semantics, referenced files, permissions and external access
are checked at runtime; editor validation does not prove a launch can succeed.

Configuration errors report supported field names and fixed reasons, never input
values. Built-in TTS distinguishes option validation, missing env/file secrets
and malformed authorized keys. Custom module imports, missing factory exports
and factory execution failures have separate diagnostics; raw provider exceptions
are never forwarded.

<!-- launch-configuration:end -->

## Structure

- `src/index.ts` — public library API, including `CaptureRun`.
- `src/cli.ts` — version routing for batch runs and the stdio MCP server.
- `src/browser/` — browser sessions, policy, observations, and capture.
- `src/instruction/` — instruction sources and plan validation.
- `src/media/` — recording, timeline, export, audio, and preview capabilities.
- `src/transport/mcp/` — MCP process transport.
- `src/server/mcp/` — MCP application tools.
- `src/application/` — capture-run orchestration.
- `src/providers/` — optional SpeechKit TTS integration.
- `.agents/skills/screencaster/` — discoverable agent skill and packaged workflow references.
- `test/` — unit, browser integration, and architecture tests.
- `docs/` — architecture and code-quality review.
- `build/` — generated JavaScript and TypeScript declarations.

The package builds independently and as a submodule in the
[Diplodoc workspace](https://github.com/diplodoc-platform/diplodoc).
With dependencies installed at the workspace root, run package commands
from the Screencaster checkout. Keep shared `@diplodoc/infra` workflows,
Release Please versions and the workspace release train aligned. Updating
the launch format alone does not determine the npm version.

See [the architecture](docs/architecture.md) for module boundaries, browser-script
builds, configuration, and skill discovery. The [review](docs/architecture-review.md)
records implemented changes and the next optimization priorities. The
runtime exposes its lifecycle through `browser.phase`; retained frame verification
uses compact metadata. Run/media journals persist asynchronously. Async run methods
await durable receipts; after synchronous plan/step/edit changes, direct callers
must `await run.flush()` before reading journal files or exiting. Direct
`MediaRecorder` users have the same `flush()` barrier. `finalize()` drains it.

Run `npm run benchmark` for memory and journal measurements; pass `-- --video`
with `FFMPEG_PATH` set to include the encoded 30-minute fixture and export check.

## Documentation illustrations and host profiles

Use `createCapturePolicy()` for explicit read-only capture with reviewed network
origins/navigation and optional exact read endpoints. `screenshotPolicy` supplies
host-owned DOM redaction; screenshots support `ready`/`notReady` conditions.
Highlighted captures retain the unannotated post-redaction PNG and provenance.
DOM screenshot redaction cannot sanitize raw video, so that combination is refused.

`@diplodoc/screencaster/media/illustration` exposes offline analysis, hash-confirmed
production and host-only review for PNG/JPEG panels, crop/outline/dim, collages,
contact sheets and local YFM markup. Production leaves visual QA pending and
publication in draft. It never launches a browser or publishes externally.
See [the illustration workflow](docs/illustrations.md).

[Typed host examples](examples/host-adapters/host.ts) show host-owned
authentication, configurable capture policies and bounded test-fixture changes.
The [host adapter guide](docs/host-adapters.md) explains target validation, manual
challenge handoff and secret/session ownership. `npm run test:examples` builds,
type-checks and runs their offline synthetic example without credentials.

## Releases

The npm package is `@diplodoc/screencaster` and is published with public access
and provenance through `.github/workflows/release.yml`, using the shared
`NPM_TOKEN` organization secret.

For the initial release, merge the package into `master` and create a GitHub
release tagged `v0.0.1` at that commit. The workflow checks that the tag matches
`package.json`, runs tests and type checking, builds the package, and publishes it.

Subsequent versions are managed by Release Please on `master`, using the shared
`YC_UI_BOT_GITHUB_TOKEN` secret. Merge its release PR to create the next tag and
trigger npm publication. The release workflow also supports manual stable and
prerelease publishing, as well as version deprecation.
