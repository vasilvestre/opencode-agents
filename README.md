# @vasilvestre/opencode-agents

Install a set of OpenCode v2 agents and slash commands as one plugin. The
package ships the Markdown definitions and registers them at load, so you do
not need to copy files into your config directory.

This project is not built by the OpenCode team and is not affiliated with it in any way.

Only OpenCode v2 is supported. OpenCode v1 is not.

It has no runtime dependencies and does not require
`@vasilvestre/opencode-harness`. Install it alone, or skip it if you use the
harness.

## What it registers

The plugin registers 12 agents:

| Agent | Mode | Role |
| --- | --- | --- |
| `orchestrator` | primary | Classifies intent, delegates, and verifies |
| `orchestrator-light` | primary | Lighter orchestrator for simple tasks |
| `preplanner` | subagent | Finds hidden intent and missing criteria |
| `planner` | subagent | Breaks work into ordered tasks |
| `executor` | subagent | Completes one delegated task |
| `explore` | subagent | Searches the codebase, read-only |
| `librarian` | subagent | Researches external docs, read-only |
| `reviewer` | subagent | Reviews correctness, tests, and security |
| `debugger` | subagent | Fixes failing tests, crashes, and incidents |
| `refactorer` | subagent | Improves clarity and removes duplication |
| `architecture-consultant` | subagent | Answers design questions, read-only |
| `multimodal-looker` | subagent | Reads images, PDFs, and diagrams |

It registers 6 commands:

| Command | Role |
| --- | --- |
| `/init-deep` | Builds a hierarchy of `AGENTS.md` files |
| `/review` | Reviews the current diff |
| `/create-pr` | Opens a pull request with `gh` |
| `/spec-tasks` | Turns a spec into test-first tasks |
| `/maintain-readme` | Creates or updates `README.md` |
| `/ultrawork` | Runs the request through subagents |

Agents never name a model. Each agent inherits the model of its session.
No bundled command pins a model either, so each runs under the session model.
Only `/ultrawork` names an agent, `orchestrator`, which this package ships.

## Install

```bash
opencode plugin add @vasilvestre/opencode-agents
```

To run it from a clone instead, point the config at the folder:

```bash
git clone https://github.com/vasilvestre/opencode-agents
```

```jsonc
{
  "plugins": ["./opencode-agents"]
}
```

The plugin needs OpenCode v2 and Node 20 or later. It has no install step and
no build step.

## Configure options

Both options default to `true`, which registers every agent and every command.
Set an option to `false` to skip that group. Set it to an array of ids or names
to register only those entries.

```jsonc
{
  "plugins": [
    {
      "package": "@vasilvestre/opencode-agents",
      "options": {
        "agents": ["orchestrator", "explore", "Orchestrator Light"],
        "commands": false
      }
    }
  ]
}
```

- `agents: false` registers no agents. `agents: true` registers all 12.
- `agents: ["explore"]` registers only `explore`. An entry matches the agent id
  (`orchestrator-light`), the display name (`Orchestrator Light`), or the file
  name with a `.md` suffix.
- `commands: false` registers no commands. `commands: ["ultrawork"]` registers
  only `/ultrawork`.
- An empty array registers nothing for that group.

Options apply when the plugin loads. Restart OpenCode, or run `/reload`, after
you change them.

## How commands run

Each command file has YAML frontmatter and a Markdown body.

| Key | Use |
| --- | --- |
| `description` | Shown in the command list. A file without one is skipped. |
| `agent` | Switches the session to this agent before the prompt is sent. |
| `model` | Switches the session model for this command. Format: `provider/model`, plus an optional `#variant`. |

The body is rendered like a built-in Markdown command:

- `$ARGUMENTS` is replaced by the raw argument text.
- `$1` to `$9` are positional arguments. The last referenced position takes
  the remaining arguments joined by spaces.
- When the body has no placeholder and the arguments are not empty, the
  arguments are appended on a new paragraph.
- Shell blocks written as `` !`command` `` run in the project directory. The
  block is replaced by the combined standard output and standard error. A
  failing block stops the command with a clear error.

When the `agent` key names an agent that exists, the plugin switches the
session to it. When the agent does not exist, the command runs with the
current agent and does not fail. A command you write can rely on that fallback;
no bundled command needs it.

## Independence from the harness

This package does not import or mount `@vasilvestre/opencode-harness`. The
harness does not mount this package by default. Install this plugin alone when
you want the agents and commands without the rest of the harness. Install both
only when you mean to, and then use the `agents` and `commands` options to
avoid duplicate definitions.

## Do not mix with copied Markdown files

Installing this plugin and copying the same Markdown files into
`~/.config/opencode/agents/` and `~/.config/opencode/commands/` both apply the
same definitions. OpenCode then sees two sources for one agent or command.

Pick one method:

- Use the plugin and leave the copied files out of your config directory.
- Copy the files and disable the matching plugin group with `agents: false` or
  `commands: false`.

## Limits

- The plugin reads its Markdown files once at setup. Restart OpenCode after you
  edit files inside the package.
- A file with no `description`, or one that is not valid Markdown, is skipped.
  The remaining files still load.
- The `disabled` key in agent frontmatter is ignored. Every bundled agent is
  registered unless you exclude it with the `agents` option.
- Permission rules from agent frontmatter are appended to the agent's existing
  permissions. The plugin never replaces the defaults.
- The plugin never writes to your config files and never edits the Markdown
  files.

## Verify

Run this command in a project:

```bash
opencode --standalone debug agents
```

The JSON output includes the 12 agents from this package. Look for
`architecture-consultant`, `orchestrator`, and `explore`.

## Test

```bash
npm test
```

## Source of the files

The files under `agents/` and `commands/` are copies of the definitions in
`vasilvestre/not-oh-my-opencode`. Change them there first, then copy them back.

Install and verify:

```bash
opencode plugin add @vasilvestre/opencode-agents
opencode --standalone debug agents
```
