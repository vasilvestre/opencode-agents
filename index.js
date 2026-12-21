// opencode-agents - OpenCode v2 plugin.
//
// Registers the Markdown agents and slash commands that ship in this package.
// It works without @vasilvestre/opencode-harness and needs no dependencies.
//
// Every load and transform catches its own errors. A broken Markdown file
// must not stop OpenCode from loading the rest of the agents.

import { exec } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export const AGENTS_DIR = path.join(HERE, 'agents')
export const COMMANDS_DIR = path.join(HERE, 'commands')

const AGENT_MODES = ['primary', 'subagent', 'all']
const PERMISSION_EFFECTS = ['allow', 'deny', 'ask']

// "provider/model" or "provider/model#variant". The provider is the first
// path segment: a model id may contain slashes of its own.
export function parseModel(value) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw) return null
  const hash = raw.lastIndexOf('#')
  const variant = hash > 0 ? raw.slice(hash + 1) : ''
  const base = hash > 0 ? raw.slice(0, hash) : raw
  const slash = base.indexOf('/')
  if (slash < 1 || slash === base.length - 1) return null
  const model = { providerID: base.slice(0, slash), id: base.slice(slash + 1) }
  if (variant) model.variant = variant
  return model
}

function parseScalar(raw) {
  const value = raw.trim()
  if (value === '') return ''
  if (value === 'true') return true
  if (value === 'false') return false
  if (value === 'null' || value === '~') return null
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value)
    } catch {
      return value.slice(1, -1)
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replaceAll("''", "'")
  }
  return value
}

// Reads the YAML subset that agent and command frontmatter use: scalar keys,
// nested lists of maps, comments and blank lines. Other lines are ignored so
// an unfamiliar field never breaks a file.
export function parseFrontmatter(text) {
  const data = {}
  const lines = String(text ?? '').split('\n')
  let key = null
  let item = null
  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, '')
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const indent = line.length - line.trimStart().length
    if (indent === 0) {
      const match = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(trimmed)
      if (!match) {
        key = null
        item = null
        continue
      }
      key = match[1]
      item = null
      const value = match[2]
      data[key] = value.trim() === '' ? undefined : parseScalar(value)
      continue
    }
    if (key === null) continue
    if (trimmed.startsWith('-')) {
      if (!Array.isArray(data[key])) data[key] = []
      item = {}
      const rest = trimmed.slice(1).trim()
      if (rest) {
        const pair = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(rest)
        if (pair) item[pair[1]] = parseScalar(pair[2])
      }
      data[key].push(item)
      continue
    }
    if (item) {
      const pair = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(trimmed)
      if (pair) item[pair[1]] = parseScalar(pair[2])
    }
  }
  for (const name of Object.keys(data)) {
    if (data[name] === undefined) data[name] = ''
  }
  return data
}

// Returns { data, body } where data holds the frontmatter and body holds the
// Markdown prompt. A file without frontmatter returns empty data and the
// whole text as body, so the caller decides whether the missing fields are
// acceptable.
export function parseMarkdown(source) {
  if (typeof source !== 'string') return null
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text)
  if (!match) return { data: {}, body: text.trim() }
  return {
    data: parseFrontmatter(match[1]),
    body: text.slice(match[0].length).trim(),
  }
}

export function parsePermissions(value) {
  if (!Array.isArray(value)) return []
  const rules = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const { action, resource, effect } = entry
    if (typeof action !== 'string' || !action.trim()) continue
    if (typeof resource !== 'string' || !resource.trim()) continue
    if (typeof effect !== 'string' || !PERMISSION_EFFECTS.includes(effect)) continue
    rules.push({ action: action.trim(), resource, effect })
  }
  return rules
}

function titleCase(id) {
  return String(id)
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ')
}

// Reads every Markdown file in one directory except README.md. Files sort by
// name so registration order is stable.
export function loadMarkdownFiles(directory, warn) {
  let entries
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true })
  } catch (error) {
    if (error?.code !== 'ENOENT') warn?.(`opencode-agents: cannot read ${directory}: ${error?.message ?? error}`)
    return []
  }
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md') && entry.name.toLowerCase() !== 'readme.md')
    .map((entry) => entry.name)
    .sort()
  const result = []
  for (const name of files) {
    const file = path.join(directory, name)
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch (error) {
      warn?.(`opencode-agents: cannot read ${file}: ${error?.message ?? error}`)
      continue
    }
    let parsed
    try {
      parsed = parseMarkdown(text)
    } catch (error) {
      warn?.(`opencode-agents: skipped ${file}: ${error?.message ?? error}`)
      continue
    }
    if (!parsed) {
      warn?.(`opencode-agents: skipped ${file}: not Markdown`)
      continue
    }
    result.push({
      id: name.slice(0, -3),
      file,
      data: parsed.data,
      body: parsed.body,
    })
  }
  return result
}

export function loadAgentDefinitions(directory, warn) {
  const definitions = []
  for (const entry of loadMarkdownFiles(directory, warn)) {
    const description = typeof entry.data.description === 'string' ? entry.data.description.trim() : ''
    if (!description) {
      warn?.(`opencode-agents: skipped ${entry.file}: no description`)
      continue
    }
    const mode = AGENT_MODES.includes(entry.data.mode) ? entry.data.mode : undefined
    const declaredName = typeof entry.data.name === 'string' ? entry.data.name.trim() : ''
    definitions.push({
      id: entry.id,
      name: declaredName || titleCase(entry.id),
      description,
      mode,
      system: entry.body,
      permissions: parsePermissions(entry.data.permissions),
      disabled: entry.data.disabled === true,
      source: entry.file,
    })
  }
  return definitions
}

export function loadCommandDefinitions(directory, warn) {
  const definitions = []
  for (const entry of loadMarkdownFiles(directory, warn)) {
    const description = typeof entry.data.description === 'string' ? entry.data.description.trim() : ''
    if (!description) {
      warn?.(`opencode-agents: skipped ${entry.file}: no description`)
      continue
    }
    const agent = typeof entry.data.agent === 'string' && entry.data.agent.trim() ? entry.data.agent.trim() : undefined
    const model = typeof entry.data.model === 'string' && entry.data.model.trim() ? entry.data.model.trim() : undefined
    definitions.push({
      id: entry.id,
      name: entry.id,
      description,
      agent,
      model,
      template: entry.body,
      source: entry.file,
    })
  }
  return definitions
}

function normalizeSelector(value) {
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/\.md$/, '')
    .replace(/^(agents|commands)\//, '')
}

// The options `agents` and `commands` accept true, false or an array of ids
// or names. An empty array selects nothing.
export function matchesSelector(selector, definition) {
  if (selector === undefined || selector === null) return true
  if (selector === false) return false
  if (selector === true) return true
  if (Array.isArray(selector)) {
    const wanted = new Set(selector.filter((value) => typeof value === 'string').map(normalizeSelector))
    if (!wanted.size) return false
    return [definition.id, definition.name, definition.source]
      .filter((value) => typeof value === 'string')
      .some((value) => wanted.has(normalizeSelector(value)))
  }
  if (typeof selector === 'string') {
    const wanted = normalizeSelector(selector)
    return [definition.id, definition.name].some((value) => typeof value === 'string' && normalizeSelector(value) === wanted)
  }
  return Boolean(selector)
}

export function filterDefinitions(definitions, selector) {
  return definitions.filter((definition) => matchesSelector(selector, definition))
}

// Writes one agent definition into the editor's agent object. Existing
// permissions stay in place and the Markdown rules are appended. The plugin
// never sets a model: an agent inherits the model of its session.
export function applyAgentDefinition(agent, definition) {
  if (!agent || typeof agent !== 'object') return
  agent.name = definition.name
  agent.description = definition.description
  if (definition.mode) agent.mode = definition.mode
  agent.system = definition.system ?? ''
  if (!Array.isArray(agent.permissions)) agent.permissions = []
  if (Array.isArray(definition.permissions) && definition.permissions.length) {
    agent.permissions.push(...definition.permissions.map((rule) => ({ ...rule })))
  }
}

export async function registerAgents(ctx, definitions, warn) {
  if (!definitions.length) return
  if (typeof ctx?.agent?.transform !== 'function') return
  await ctx.agent.transform((editor) => {
    for (const definition of definitions) {
      try {
        if (typeof editor?.update !== 'function') continue
        editor.update(definition.id, (agent) => applyAgentDefinition(agent, definition))
      } catch (error) {
        warn?.(`opencode-agents: agent ${definition.id} failed: ${error?.message ?? error}`)
      }
    }
  })
}

export async function registerCommands(ctx, definitions, options = {}, warn) {
  if (!definitions.length) return
  if (typeof ctx?.command?.transform !== 'function') return
  await ctx.command.transform((editor) => {
    for (const definition of definitions) {
      try {
        if (typeof editor?.add !== 'function') continue
        editor.add({
          name: definition.id,
          description: definition.description,
          execute: (input) => executeCommand(ctx, definition, input, options),
        })
      } catch (error) {
        warn?.(`opencode-agents: command ${definition.id} failed: ${error?.message ?? error}`)
      }
    }
  })
}

// Splits an argument string the way the built-in commands do: quoted runs
// stay together and the surrounding quotes are removed.
export function splitArguments(text) {
  const source = typeof text === 'string' ? text : ''
  return (source.match(/(?:\[Image\s+\d+\]|"[^"]*"|'[^']*'|[^\s"']+)/gi) ?? []).map((token) => token.replace(/^["']|["']$/g, ''))
}

export function runShellCommand(command, cwd) {
  return new Promise((resolve, reject) => {
    exec(
      command,
      { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(error.message))
          return
        }
        resolve(`${stdout ?? ''}${stderr ?? ''}`)
      },
    )
  })
}

// Renders a command template the same way built-in Markdown commands do:
// `$ARGUMENTS`, `$1`..`$9`, an automatic argument suffix when the template
// has no placeholder, then every `!`...`` shell block replaced by its output.
export async function renderTemplate(template, rawArguments = '', options = {}) {
  const source = typeof template === 'string' ? template : ''
  const raw = typeof rawArguments === 'string' ? rawArguments : ''
  const args = splitArguments(raw)
  const positions = source.match(/\$([1-9]\d*)/g) ?? []
  const last = Math.max(0, ...positions.map((token) => Number(token.slice(1))))
  let rendered = source.replace(/\$(?:ARGUMENTS|([1-9]\d*))/g, (match, digits) => {
    if (match === '$ARGUMENTS') return raw
    const position = Number(digits)
    const index = position - 1
    if (index >= args.length) return ''
    if (position === last) return args.slice(index).join(' ')
    return args[index]
  })
  if (positions.length === 0 && !source.includes('$ARGUMENTS') && raw.trim()) {
    rendered = `${rendered}\n\n${raw}`
  }
  rendered = rendered.trim()

  const blocks = Array.from(rendered.matchAll(/!`([^`]+)`/g))
  if (blocks.length === 0) return rendered
  const cwd = options.cwd ?? process.cwd()
  const runShell = typeof options.runShell === 'function' ? options.runShell : (command) => runShellCommand(command, cwd)
  const outputs = []
  for (const block of blocks) {
    const command = block[1] ?? ''
    try {
      const output = await runShell(command)
      outputs.push(typeof output === 'string' ? output : String(output ?? ''))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`Shell interpolation failed for ${JSON.stringify(command)}: ${message}`)
    }
  }
  let index = 0
  return rendered.replace(/!`([^`]+)`/g, () => outputs[index++] ?? '')
}

function toIdSet(value) {
  const ids = new Set()
  if (!value) return ids
  for (const entry of value) {
    if (typeof entry === 'string' && entry) ids.add(entry)
  }
  return ids
}

// Collects the agent ids the session knows. The plugin's own registered
// agents always count, even when ctx.agent.list is missing or fails.
export async function collectAgentIds(ctx, bundledAgentIds) {
  const ids = toIdSet(bundledAgentIds)
  try {
    if (typeof ctx?.agent?.list === 'function') {
      const result = await ctx.agent.list()
      const list = Array.isArray(result)
        ? result
        : Array.isArray(result?.data)
          ? result.data
          : Array.isArray(result?.agents)
            ? result.agents
            : []
      for (const entry of list) {
        if (typeof entry === 'string' && entry) ids.add(entry)
        else if (entry && typeof entry.id === 'string' && entry.id) ids.add(entry.id)
      }
    }
  } catch {
    // A failed list keeps the bundled ids only, so the command still runs.
  }
  return ids
}

// Executes one command definition against a session context. Unknown command
// agents fall back to the current agent instead of failing the command.
export async function executeCommand(ctx, definition, input, options = {}) {
  const sessionID = input?.sessionID
  const rawArguments =
    typeof input?.prompt?.text === 'string' ? input.prompt.text : typeof input?.text === 'string' ? input.text : ''
  const delivery = input?.delivery
  const cwd = options.cwd ?? ctx?.location?.directory ?? process.cwd()
  const runShell = typeof options.runShell === 'function' ? options.runShell : (command) => runShellCommand(command, cwd)
  const warn = typeof options.warn === 'function' ? options.warn : () => {}

  const text = await renderTemplate(definition.template, rawArguments, { runShell })

  const agentName = typeof definition.agent === 'string' ? definition.agent.trim() : ''
  if (agentName) {
    const known = options.knownAgentIds
      ? toIdSet(options.knownAgentIds)
      : await collectAgentIds(ctx, options.bundledAgentIds)
    if (known.has(agentName)) {
      try {
        await ctx.session.switchAgent({ sessionID, agent: agentName })
      } catch (error) {
        warn(`opencode-agents: could not switch to ${agentName}: ${error?.message ?? error}`)
      }
    }
  }

  const model = parseModel(definition.model)
  if (model) await ctx.session.switchModel({ sessionID, model })

  await ctx.session.prompt({ sessionID, text, delivery })
}

function makeWarn() {
  return (message) => {
    try {
      console.warn(message)
    } catch {
      // A missing console must not break plugin setup.
    }
  }
}

export default {
  id: 'vasilvestre.opencode-agents',
  async setup(ctx) {
    const warn = makeWarn()
    const options = ctx?.options ?? {}
    const agentDefinitions = filterDefinitions(loadAgentDefinitions(AGENTS_DIR, warn), options.agents)
    const commandDefinitions = filterDefinitions(loadCommandDefinitions(COMMANDS_DIR, warn), options.commands)
    const bundledAgentIds = new Set(agentDefinitions.map((definition) => definition.id))
    const commandOptions = { bundledAgentIds, warn }

    await registerAgents(ctx, agentDefinitions, warn)
    await registerCommands(ctx, commandDefinitions, commandOptions, warn)
  },
}
