# AGENTS.md

Maintainer instructions for this repository.

## What this repository ships

One OpenCode v2 plugin, `@vasilvestre/opencode-agents`. It registers the
Markdown agents in `agents/` and the slash commands in `commands/` through
`agent.transform` and `command.transform`.

The plugin works alone. It does not import `@vasilvestre/opencode-harness`, and
the harness does not mount it by default.

## Layout

| Path | Role |
| --- | --- |
| `index.js` | Plugin entry point, Markdown readers, template renderer, command executor |
| `index.test.mjs` | `node:test` suite with mock contexts, no network |
| `agents/` | 12 agent files copied from `vasilvestre/not-oh-my-opencode` |
| `commands/` | 6 command files copied from `vasilvestre/not-oh-my-opencode` |
| `.github/workflows/ci.yml` | Runs `npm test` on Node 22 |
| `.github/workflows/release.yml` | Publishes to npm when the version is not on npm yet |
| `README.md` | Public usage, options, limits |

## Hard rules

- **`agents/` and `commands/` are copies, byte for byte.** They come from
  `vasilvestre/not-oh-my-opencode` under its `agents/` and `commands/` folders,
  without the README files. Do not edit them here. Edit the parent repository,
  then copy the files again. Check with `cmp` before you commit:

  ```bash
  NOT_OH_MY_OPENCODE=${NOT_OH_MY_OPENCODE:-../not-oh-my-opencode}
  for f in agents/*.md; do cmp "$f" "$NOT_OH_MY_OPENCODE/$f"; done
  for f in commands/*.md; do cmp "$f" "$NOT_OH_MY_OPENCODE/$f"; done
  ```

- **Zero dependencies.** Use `node:child_process`, `node:fs`, `node:path`, and
  `node:url` only. Adding a package makes every install heavier.
- **Never set an agent model.** An agent inherits the model of its session.
  Commands may set `model` in frontmatter.
- **Ignore `disabled`.** The display flag in the parent repository's agent
  files does not remove an agent in this plugin. The `agents` option is the way
  to skip an agent.
- **Fail soft at load.** A missing directory, an unreadable file, or a file
  without a description is skipped. Plugin setup must not throw because one
  file is broken.
- **Unknown command agents fall back.** If frontmatter names an agent that is
  not registered and not in `ctx.agent.list()`, send the prompt with the
  current agent. Do not fail. No bundled command needs the fallback: only
  `/ultrawork` names an agent, and it is `orchestrator`, shipped here.
- **Check agent availability tolerantly.** `ctx.agent.list()` returns
  `{ location, data: [...] }` in OpenCode v2.6.3. Tests also accept a plain
  array and a list that throws. Bundled agent ids always count as known when
  they are registered.
- **Append permissions, never replace them.** The registry gives new agents
  default allow rules. Push the frontmatter rules after the defaults, the same
  way the built-in config plugin does.
- **No live config changes.** The plugin only registers into the running
  registry. It never writes `opencode.jsonc`, agent files, or command files.
- **Paths are relative to the module.** Read `agents/` and `commands/` through
  `fileURLToPath(import.meta.url)`, so the package works from npm or a local
  checkout.
- **No secrets.** Never place API keys or tokens in test fixtures or docs.

## Options

`agents` and `commands` accept `true`, `false`, or an array of ids or names.
The default is `true`. An empty array selects nothing. A selector matches the
id, the display name, or the file name with or without `.md`.

## API shapes

Verified against the installed `opencode v2.6.3` binary.

```js
// setup receives the plugin context.
{ location: { directory }, options, agent, command, session }

// agent.transform calls its callback with an editor.
editor.get(id)                   // AgentInfo or undefined
editor.list()                    // AgentInfo[]
editor.update(id, (agent) => {}) // upserts; default agent has permissions
// AgentInfo fields: id, name, model, request, system, instructions,
// description, mode, hidden, color, steps, permissions
// mode is one of "primary", "subagent", "all"

// command.transform calls its callback with an editor.
editor.add({ name, description, execute })
// execute({ sessionID, prompt: { text }, delivery })

// Context session calls used by a command.
ctx.session.switchAgent({ sessionID, agent })
ctx.session.switchModel({ sessionID, model: { providerID, id, variant? } })
ctx.session.prompt({ sessionID, text, delivery })

// ctx.agent.list() shape on the plugin bridge.
{ location: { directory }, data: [ { id, name, mode, permissions, ... } ] }

// OpenCode agent and command frontmatter keys.
// Agent: description, mode, permissions, optional disabled (ignored)
// Command: description, optional agent, optional model, optional subagent/subtask
```

Built-in command template rules, copied from the binary:

- Positional regex: `/\$([1-9]\d*)/g`. Placeholder regex:
  `/\$(?:ARGUMENTS|([1-9]\d*))/g`.
- Argument split regex:
  `/(?:\[Image\s+\d+\]|"[^"]*"|'[^']*'|[^\s"']+)/gi`, then strip outer quotes.
- Argument append: when the template has no positional placeholder and no
  `$ARGUMENTS`, append `\n\n` plus the raw arguments. Trim the result.
- Shell block regex: `` /!`([^`]+)`/g ``. Run after placeholder replacement.
- Failure message: ``Shell interpolation failed for "<cmd>": <message>``.

## Before you commit

```bash
node --check index.js
node --check index.test.mjs
npm test
```

Every change to `index.js` needs a test. Tests use mocks only and must not
touch the network or the user's config.

Optional real check with an isolated config:

```bash
BASE=$(mktemp -d)
mkdir -p "$BASE/project"
printf '{"plugins":["%s"]}\n' "$PWD" > "$BASE/project/opencode.jsonc"
(cd "$BASE/project" && HOME="$BASE" XDG_CONFIG_HOME="$BASE/config" XDG_DATA_HOME="$BASE/data" XDG_STATE_HOME="$BASE/state" XDG_CACHE_HOME="$BASE/cache" opencode --standalone debug agents)
```

The JSON output lists the 12 bundled agents.

## Release

Published to npm from `.github/workflows/release.yml` on every push to `main`
when the version in `package.json` is not on npm yet.

```bash
npm version patch   # or minor, or major
git push --follow-tags
```

A new package needs its trusted publisher set to
`vasilvestre/opencode-agents`, workflow `release.yml`, on npmjs.com. With no
trusted publisher, the workflow fails and npm keeps the version number, so
bump again after the fix.

Never publish a version that is already on npm. Bump first, push second.

## Commits

Conventional Commits: `feat:`, `fix:`, `docs:`, `chore:`. Imperative subject,
72 characters or fewer, no trailing period. Say what changed and why, not how.
