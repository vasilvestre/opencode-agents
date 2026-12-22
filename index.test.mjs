import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import plugin, {
  AGENTS_DIR,
  COMMANDS_DIR,
  applyAgentDefinition,
  collectAgentIds,
  executeCommand,
  filterDefinitions,
  loadAgentDefinitions,
  loadCommandDefinitions,
  loadMarkdownFiles,
  matchesSelector,
  parseFrontmatter,
  parseMarkdown,
  parseModel,
  parsePermissions,
  registerAgents,
  renderTemplate,
  runShellCommand,
  splitArguments,
} from './index.js'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-agents-'))
}

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, value)
}

function makeEditor(agents) {
  return {
    get: (id) => agents.get(id),
    list: () => [...agents.values()],
    update: (id, fn) => {
      if (!agents.has(id)) {
        agents.set(id, {
          id,
          name: id,
          request: { settings: {}, headers: {}, body: {} },
          mode: 'primary',
          hidden: false,
          permissions: [
            { action: '*', resource: '*', effect: 'allow' },
            { action: 'read', resource: '*.env', effect: 'ask' },
          ],
        })
      }
      fn(agents.get(id))
    },
    remove: (id) => agents.delete(id),
  }
}

function makeCtx({ options, directory, agentList } = {}) {
  const calls = {
    agentTransforms: 0,
    commandTransforms: 0,
    switchAgent: [],
    switchModel: [],
    prompt: [],
    added: [],
    updated: [],
  }
  const agents = new Map()
  const editor = makeEditor(agents)
  const ctx = {
    options,
    location: { directory: directory ?? process.cwd() },
    agent: {
      transform: async (callback) => {
        calls.agentTransforms += 1
        callback(editor)
      },
      list: async () => {
        if (typeof agentList === 'function') return agentList()
        if (agentList !== undefined) return agentList
        return { location: {}, data: [] }
      },
      reload: async () => {},
    },
    command: {
      transform: async (callback) => {
        calls.commandTransforms += 1
        callback({
          add: (definition) => calls.added.push(definition),
        })
      },
    },
    session: {
      switchAgent: async (input) => calls.switchAgent.push(input),
      switchModel: async (input) => calls.switchModel.push(input),
      prompt: async (input) => calls.prompt.push(input),
    },
  }
  return { ctx, calls, agents }
}

function bundledAgentIds() {
  return new Set(loadAgentDefinitions(AGENTS_DIR).map((definition) => definition.id))
}

function commandDefinition(id) {
  const definition = loadCommandDefinitions(COMMANDS_DIR).find((item) => item.id === id)
  assert.ok(definition, `missing command ${id}`)
  return definition
}

// A command built in memory, so an executeCommand test does not depend on which
// frontmatter the bundled files happen to carry.
function syntheticCommand({ agent, model, template = 'Do it' } = {}) {
  return { id: 'synthetic', description: 'Synthetic', template, agent, model }
}

test('parseModel splits provider, model and an optional variant', () => {
  assert.deepEqual(parseModel('opencode-go/deepseek-v4.1-flash'), {
    providerID: 'opencode-go',
    id: 'deepseek-v4.1-flash',
  })
  assert.deepEqual(parseModel('openrouter/anthropic/claude-sonnet'), {
    providerID: 'openrouter',
    id: 'anthropic/claude-sonnet',
  })
  assert.deepEqual(parseModel('openai/gpt-5#fast'), {
    providerID: 'openai',
    id: 'gpt-5',
    variant: 'fast',
  })
  assert.deepEqual(parseModel('opencode-go/flash#'), {
    providerID: 'opencode-go',
    id: 'flash',
  })
})

test('parseModel rejects malformed values', () => {
  for (const value of ['deepseek', 'opencode-go/', '/flash', '', '   ', undefined, null, 42]) {
    assert.equal(parseModel(value), null)
  }
})

test('parseMarkdown reads scalars, quoted values, a permission list and the body', () => {
  const source = [
    '---',
    'description: "Uses: quotes"',
    'mode: subagent',
    'disabled: false',
    'permissions:',
    '  - action: edit',
    '    resource: "*"',
    '    effect: deny',
    '  - action: shell',
    '    resource: "gh *"',
    '    effect: allow',
    '---',
    '',
    '# Prompt',
    '',
    'Body text.',
  ].join('\n')
  const parsed = parseMarkdown(source)
  assert.equal(parsed.data.description, 'Uses: quotes')
  assert.equal(parsed.data.mode, 'subagent')
  assert.equal(parsed.data.disabled, false)
  assert.deepEqual(parsed.data.permissions, [
    { action: 'edit', resource: '*', effect: 'deny' },
    { action: 'shell', resource: 'gh *', effect: 'allow' },
  ])
  assert.equal(parsed.body, '# Prompt\n\nBody text.')
})

test('parseMarkdown tolerates CRLF line endings and a leading BOM', () => {
  const source = '\uFEFF---\r\ndescription: Windows file\r\nmode: subagent\r\n---\r\n\r\nPrompt body\r\n'
  const parsed = parseMarkdown(source)
  assert.equal(parsed.data.description, 'Windows file')
  assert.equal(parsed.data.mode, 'subagent')
  assert.equal(parsed.body, 'Prompt body')
})

test('parseMarkdown returns empty data when frontmatter is missing', () => {
  assert.deepEqual(parseMarkdown('plain body'), { data: {}, body: 'plain body' })
  assert.equal(parseMarkdown(undefined), null)
})

test('parseFrontmatter keeps colons inside a description', () => {
  const data = parseFrontmatter('description: Simple tasks: intent gate\ndisabled: false\n')
  assert.equal(data.description, 'Simple tasks: intent gate')
  assert.equal(data.disabled, false)
})

test('parsePermissions keeps valid rules and drops malformed entries', () => {
  const rules = parsePermissions([
    { action: 'edit', resource: '*', effect: 'deny' },
    { action: 'shell', resource: 'gh *', effect: 'allow' },
    { action: 'shell', resource: '*', effect: 'maybe' },
    { action: '', resource: '*', effect: 'deny' },
    { action: 'edit', resource: 42, effect: 'deny' },
    null,
    'text',
  ])
  assert.deepEqual(rules, [
    { action: 'edit', resource: '*', effect: 'deny' },
    { action: 'shell', resource: 'gh *', effect: 'allow' },
  ])
  assert.deepEqual(parsePermissions(undefined), [])
  assert.deepEqual(parsePermissions({ action: 'edit' }), [])
})

test('all 12 bundled agent files parse with a description, mode and system prompt', () => {
  const definitions = loadAgentDefinitions(AGENTS_DIR)
  assert.equal(definitions.length, 12)
  assert.deepEqual(
    definitions.map((definition) => definition.id).sort(),
    [
      'architecture-consultant',
      'debugger',
      'executor',
      'explore',
      'librarian',
      'multimodal-looker',
      'orchestrator',
      'orchestrator-light',
      'planner',
      'preplanner',
      'refactorer',
      'reviewer',
    ],
  )
  for (const definition of definitions) {
    assert.ok(definition.description.length > 0, `${definition.id} has a description`)
    assert.ok(definition.system.length > 0, `${definition.id} has a system prompt`)
    assert.ok(['primary', 'subagent', 'all'].includes(definition.mode), `${definition.id} mode is valid`)
  }
  const modes = Object.fromEntries(definitions.map((definition) => [definition.id, definition.mode]))
  assert.equal(modes.orchestrator, 'primary')
  assert.equal(modes['orchestrator-light'], 'primary')
  assert.equal(modes.explore, 'subagent')
})

// Read-only agents must not start a workflow whose worker can edit files.
const NO_AWF = [
  { action: 'awf_run', resource: '*', effect: 'deny' },
  { action: 'skill', resource: 'awf-*', effect: 'deny' },
]

test('read-only agents cannot start an AWF workflow', () => {
  const byId = Object.fromEntries(loadAgentDefinitions(AGENTS_DIR).map((agent) => [agent.id, agent]))
  for (const id of ['architecture-consultant', 'explore', 'librarian', 'reviewer']) {
    assert.deepEqual(byId[id].permissions.slice(-2), NO_AWF, id)
  }
  assert.ok(!byId.executor.permissions.some((rule) => rule.action === 'awf_run'))
})

test('bundled agent names are readable and permissions keep the YAML rules', () => {
  const definitions = loadAgentDefinitions(AGENTS_DIR)
  const byId = Object.fromEntries(definitions.map((definition) => [definition.id, definition]))
  assert.equal(byId['architecture-consultant'].name, 'Architecture Consultant')
  assert.equal(byId['orchestrator-light'].name, 'Orchestrator Light')
  assert.deepEqual(byId['architecture-consultant'].permissions, [
    { action: 'edit', resource: '*', effect: 'deny' },
    { action: 'shell', resource: '*', effect: 'deny' },
    ...NO_AWF,
  ])
  assert.deepEqual(byId.librarian.permissions, [
    { action: 'shell', resource: '*', effect: 'deny' },
    { action: 'shell', resource: 'gh *', effect: 'allow' },
    { action: 'shell', resource: 'git *', effect: 'allow' },
    { action: 'webfetch', resource: '*', effect: 'allow' },
    { action: 'websearch', resource: '*', effect: 'allow' },
    ...NO_AWF,
  ])
  assert.deepEqual(byId.planner.permissions, [
    { action: 'edit', resource: '*', effect: 'deny' },
    { action: 'edit', resource: '.opencode/plan/*', effect: 'allow' },
  ])
  assert.equal(byId.orchestrator.permissions.length, 0)
})

test('bundled agent files declare no model', () => {
  for (const entry of loadMarkdownFiles(AGENTS_DIR)) {
    assert.equal(entry.data.model, undefined, `${entry.id} must not name a model`)
  }
})

test('all 6 bundled command files parse with a description and template', () => {
  const definitions = loadCommandDefinitions(COMMANDS_DIR)
  assert.equal(definitions.length, 6)
  assert.deepEqual(
    definitions.map((definition) => definition.id).sort(),
    ['create-pr', 'init-deep', 'maintain-readme', 'review', 'spec-tasks', 'ultrawork'],
  )
  for (const definition of definitions) {
    assert.ok(definition.description.length > 0, `${definition.id} has a description`)
    assert.ok(definition.template.length > 0, `${definition.id} has a template`)
  }
})

test('no bundled command pins a model, and only ultrawork names an agent', () => {
  const definitions = loadCommandDefinitions(COMMANDS_DIR)
  const byId = Object.fromEntries(definitions.map((definition) => [definition.id, definition]))
  for (const definition of definitions) {
    assert.equal(definition.model, undefined, `${definition.id} must not pin a model`)
  }
  assert.equal(byId.ultrawork.agent, 'orchestrator')
  for (const id of ['create-pr', 'init-deep', 'maintain-readme', 'review', 'spec-tasks']) {
    assert.equal(byId[id].agent, undefined, `${id} must not name an agent`)
  }
})

test('loadMarkdownFiles ignores README.md and sorts by file name', () => {
  const directory = tempDir()
  write(path.join(directory, 'README.md'), '---\ndescription: Not an agent\n---\n')
  write(path.join(directory, 'zeta.md'), '---\ndescription: Zeta\n---\nZ')
  write(path.join(directory, 'alpha.md'), '---\ndescription: Alpha\n---\nA')
  const entries = loadMarkdownFiles(directory)
  assert.deepEqual(entries.map((entry) => entry.id), ['alpha', 'zeta'])
})

test('loadAgentDefinitions skips a file without a description and survives a missing directory', () => {
  const warnings = []
  const directory = tempDir()
  write(path.join(directory, 'broken.md'), 'just text, no frontmatter')
  assert.deepEqual(loadAgentDefinitions(directory, (message) => warnings.push(message)), [])
  assert.equal(warnings.length, 1)
  assert.deepEqual(loadAgentDefinitions(path.join(directory, 'missing')), [])
})

test('loadCommandDefinitions skips a file without a description', () => {
  const directory = tempDir()
  write(path.join(directory, 'broken.md'), '---\nagent: orchestrator\n---\nBody')
  assert.deepEqual(loadCommandDefinitions(directory), [])
})

test('loadAgentDefinitions keeps a disabled declaration so registration can ignore it', () => {
  const directory = tempDir()
  write(
    path.join(directory, 'ignored.md'),
    '---\ndescription: Disabled flag\ndisabled: true\nmode: subagent\n---\nBody',
  )
  const definitions = loadAgentDefinitions(directory)
  assert.equal(definitions.length, 1)
  assert.equal(definitions[0].disabled, true)
})

test('matchesSelector accepts true, false, ids, names and arrays', () => {
  const definition = { id: 'orchestrator-light', name: 'Orchestrator Light', source: '/tmp/orchestrator-light.md' }
  assert.equal(matchesSelector(undefined, definition), true)
  assert.equal(matchesSelector(true, definition), true)
  assert.equal(matchesSelector(false, definition), false)
  assert.equal(matchesSelector('orchestrator-light', definition), true)
  assert.equal(matchesSelector('Orchestrator Light', definition), true)
  assert.equal(matchesSelector('orchestrator-light.md', definition), true)
  assert.equal(matchesSelector(['orchestrator-light'], definition), true)
  assert.equal(matchesSelector(['Orchestrator Light'], definition), true)
  assert.equal(matchesSelector(['explore'], definition), false)
  assert.equal(matchesSelector([], definition), false)
})

test('filterDefinitions returns the selected definitions', () => {
  const definitions = [
    { id: 'explore', name: 'Explore' },
    { id: 'planner', name: 'Planner' },
  ]
  assert.equal(filterDefinitions(definitions, true).length, 2)
  assert.deepEqual(filterDefinitions(definitions, ['planner']).map((item) => item.id), ['planner'])
  assert.deepEqual(filterDefinitions(definitions, false), [])
})

test('splitArguments groups quoted runs and strips the quotes', () => {
  assert.deepEqual(splitArguments('"hello world" \'two words\' plain'), ['hello world', 'two words', 'plain'])
  assert.deepEqual(splitArguments(''), [])
  assert.deepEqual(splitArguments(undefined), [])
})

test('renderTemplate replaces $ARGUMENTS with the raw text', async () => {
  assert.equal(await renderTemplate('Use $ARGUMENTS', 'a b c'), 'Use a b c')
  assert.equal(await renderTemplate('$ARGUMENTS', 'a b c'), 'a b c')
})

test('renderTemplate fills positional arguments and gives the last one the rest', async () => {
  assert.equal(await renderTemplate('Say $1', 'one two three'), 'Say one two three')
  assert.equal(await renderTemplate('Say $1 and $2', 'one two three'), 'Say one and two three')
  assert.equal(await renderTemplate('Say $2 and $1', 'one two'), 'Say two and one')
  assert.equal(await renderTemplate('Say $3', 'one'), 'Say')
})

test('renderTemplate appends arguments when the template has no placeholder', async () => {
  assert.equal(await renderTemplate('Do this.', 'extra'), 'Do this.\n\nextra')
  assert.equal(await renderTemplate('Do this.', '   '), 'Do this.')
})

test('renderTemplate replaces shell blocks with their output', async () => {
  const seen = []
  const output = await renderTemplate('A !`one` B !`two` C', '', {
    runShell: async (command) => {
      seen.push(command)
      return command.toUpperCase()
    },
  })
  assert.deepEqual(seen, ['one', 'two'])
  assert.equal(output, 'A ONE B TWO C')
})

test('renderTemplate runs shell blocks after placeholder replacement', async () => {
  const seen = []
  const output = await renderTemplate('Run !`echo $1` now', 'hello world', {
    runShell: async (command) => {
      seen.push(command)
      return 'OUT'
    },
  })
  assert.deepEqual(seen, ['echo hello world'])
  assert.equal(output, 'Run OUT now')
})

test('renderTemplate fails with a clear message when a shell block fails', async () => {
  await assert.rejects(
    renderTemplate('X !`boom`', '', {
      runShell: async () => {
        throw new Error('bad exit')
      },
    }),
    /Shell interpolation failed for "boom": bad exit/,
  )
})

test('runShellCommand runs in the given directory and captures output', async () => {
  const directory = tempDir()
  const output = await runShellCommand("printf 'hello'", directory)
  assert.equal(output, 'hello')
})

test('runShellCommand rejects when the command fails', async () => {
  const directory = tempDir()
  await assert.rejects(runShellCommand('exit 3', directory), /Command failed: exit 3/)
})

test('setup registers all 12 agents with name, description, mode and system prompt', async () => {
  const { ctx, agents, calls } = makeCtx()
  await plugin.setup(ctx)
  assert.equal(calls.agentTransforms, 1)
  assert.equal(agents.size, 12)
  const explore = agents.get('explore')
  assert.equal(explore.name, 'Explore')
  assert.match(explore.description, /^Codebase search specialist/)
  assert.equal(explore.mode, 'subagent')
  assert.match(explore.system, /^# Explore/)
  assert.equal(agents.get('orchestrator').mode, 'primary')
  assert.equal(agents.get('orchestrator-light').name, 'Orchestrator Light')
})

test('setup appends Markdown permissions to the default permissions', async () => {
  const { ctx, agents } = makeCtx()
  await plugin.setup(ctx)
  const consultant = agents.get('architecture-consultant')
  const tail = consultant.permissions.slice(-4)
  assert.deepEqual(tail, [
    { action: 'edit', resource: '*', effect: 'deny' },
    { action: 'shell', resource: '*', effect: 'deny' },
    ...NO_AWF,
  ])
  assert.equal(consultant.permissions.length, 6)
})

test('setup keeps permissions of an existing agent and appends the Markdown rules', async () => {
  const { ctx, agents } = makeCtx()
  const existing = { action: 'skill', resource: '*', effect: 'deny' }
  agents.set('explore', { id: 'explore', permissions: [existing] })
  await plugin.setup(ctx)
  const updated = agents.get('explore')
  assert.deepEqual(updated.permissions, [existing, { action: 'edit', resource: '*', effect: 'deny' }, ...NO_AWF])
})

test('setup never sets a model on an agent', async () => {
  const { ctx, agents } = makeCtx()
  await plugin.setup(ctx)
  for (const agent of agents.values()) assert.equal(agent.model, undefined)
})

test('setup registers a disabled agent because the disabled flag is ignored', async () => {
  const directory = tempDir()
  write(path.join(directory, 'ignored.md'), '---\ndescription: Disabled\ndisabled: true\nmode: subagent\n---\nBody')
  const definitions = loadAgentDefinitions(directory)
  const { ctx, agents } = makeCtx()
  await registerAgents(ctx, definitions)
  assert.ok(agents.has('ignored'))
})

test('setup skips agent registration when the agents option is false', async () => {
  const { ctx, calls } = makeCtx({ options: { agents: false } })
  await plugin.setup(ctx)
  assert.equal(calls.agentTransforms, 0)
  assert.equal(calls.commandTransforms, 1)
})

test('setup limits agents to the listed ids and names', async () => {
  const { ctx, agents } = makeCtx({ options: { agents: ['explore', 'Orchestrator'], commands: [] } })
  await plugin.setup(ctx)
  assert.deepEqual([...agents.keys()].sort(), ['explore', 'orchestrator'])
})

test('setup registers all 6 commands with an execute function', async () => {
  const { ctx, calls } = makeCtx()
  await plugin.setup(ctx)
  assert.equal(calls.commandTransforms, 1)
  assert.equal(calls.added.length, 6)
  for (const command of calls.added) assert.equal(typeof command.execute, 'function')
  assert.deepEqual(calls.added.map((command) => command.name).sort(), [
    'create-pr',
    'init-deep',
    'maintain-readme',
    'review',
    'spec-tasks',
    'ultrawork',
  ])
})

test('setup skips command registration when the commands option is false', async () => {
  const { ctx, calls } = makeCtx({ options: { commands: false } })
  await plugin.setup(ctx)
  assert.equal(calls.agentTransforms, 1)
  assert.equal(calls.commandTransforms, 0)
  assert.equal(calls.added.length, 0)
})

test('setup runs no transforms when both options are false or empty', async () => {
  for (const options of [{ agents: false, commands: false }, { agents: [], commands: [] }]) {
    const { ctx, calls } = makeCtx({ options })
    await plugin.setup(ctx)
    assert.equal(calls.agentTransforms, 0)
    assert.equal(calls.commandTransforms, 0)
  }
})

test('setup limits commands to the listed names', async () => {
  const { ctx, calls } = makeCtx({ options: { agents: false, commands: ['ultrawork', 'review'] } })
  await plugin.setup(ctx)
  assert.deepEqual(calls.added.map((command) => command.name).sort(), ['review', 'ultrawork'])
})

test('the registered ultrawork command switches to orchestrator and sends the prompt', async () => {
  const { ctx, calls } = makeCtx()
  await plugin.setup(ctx)
  const command = calls.added.find((item) => item.name === 'ultrawork')
  await command.execute({ sessionID: 's1', prompt: { text: 'fix the bug' }, delivery: 'steer' })
  assert.deepEqual(calls.switchAgent, [{ sessionID: 's1', agent: 'orchestrator' }])
  assert.deepEqual(calls.switchModel, [])
  assert.equal(calls.prompt.length, 1)
  assert.equal(calls.prompt[0].sessionID, 's1')
  assert.equal(calls.prompt[0].delivery, 'steer')
  assert.match(calls.prompt[0].text, /Request: `fix the bug`/)
})

test('the registered init-deep command fills $ARGUMENTS without switching agent or model', async () => {
  const { ctx, calls } = makeCtx()
  await plugin.setup(ctx)
  const command = calls.added.find((item) => item.name === 'init-deep')
  await command.execute({ sessionID: 's2', prompt: { text: 'src/api' }, delivery: 'steer' })
  assert.deepEqual(calls.switchAgent, [])
  assert.deepEqual(calls.switchModel, [])
  assert.equal(calls.prompt.length, 1)
  assert.match(calls.prompt[0].text, /Arguments: `src\/api`/)
})

test('executeCommand switches the model from frontmatter and interpolates shell blocks', async () => {
  const { ctx, calls } = makeCtx()
  const seen = []
  await executeCommand(
    ctx,
    syntheticCommand({ model: 'github-copilot/claude-sonnet-4', template: 'Status:\n!`git status -s`\nDiff:\n!`git diff`\n' }),
    { sessionID: 's3', prompt: { text: '' }, delivery: 'steer' },
    {
      knownAgentIds: bundledAgentIds(),
      runShell: async (command) => {
        seen.push(command)
        return command === 'git status -s' ? ' M file.js\n' : 'diff body'
      },
    },
  )
  assert.deepEqual(seen, ['git status -s', 'git diff'])
  assert.deepEqual(calls.switchModel, [
    { sessionID: 's3', model: { providerID: 'github-copilot', id: 'claude-sonnet-4' } },
  ])
  assert.deepEqual(calls.switchAgent, [])
  assert.match(calls.prompt[0].text, /M file\.js/)
  assert.match(calls.prompt[0].text, /diff body/)
})

test('executeCommand switches the command agent when the agent list contains it', async () => {
  const { ctx, calls } = makeCtx({ agentList: ['orchestrator', 'plan'] })
  await executeCommand(
    ctx,
    syntheticCommand({ agent: 'plan', model: 'opencode/glm-5.3-flash-free', template: 'State:\n!`dream-status`\n' }),
    { sessionID: 's4', prompt: { text: '' }, delivery: 'steer' },
    { bundledAgentIds: new Set(), runShell: async () => 'dream state' },
  )
  assert.deepEqual(calls.switchAgent, [{ sessionID: 's4', agent: 'plan' }])
  assert.deepEqual(calls.switchModel, [
    { sessionID: 's4', model: { providerID: 'opencode', id: 'glm-5.3-flash-free' } },
  ])
  assert.match(calls.prompt[0].text, /dream state/)
})

test('executeCommand reads agent ids from a { data } list and from plain objects', async () => {
  for (const agentList of [
    { location: {}, data: [{ id: 'tools/doc' }] },
    { data: ['tools/doc'] },
    [{ id: 'tools/doc' }, 'orchestrator'],
  ]) {
    const { ctx, calls } = makeCtx({ agentList })
    await executeCommand(
      ctx,
      syntheticCommand({ agent: 'tools/doc', template: 'Log:\n!`git log`\n' }),
      { sessionID: 's5', prompt: { text: '' }, delivery: 'steer' },
      { bundledAgentIds: bundledAgentIds(), runShell: async () => 'log line' },
    )
    assert.deepEqual(calls.switchAgent, [{ sessionID: 's5', agent: 'tools/doc' }])
    assert.deepEqual(calls.switchModel, [])
  }
})

test('executeCommand falls back to the current agent when the command agent is unknown', async () => {
  const { ctx, calls } = makeCtx({ agentList: { location: {}, data: [{ id: 'orchestrator' }] } })
  await executeCommand(
    ctx,
    syntheticCommand({ agent: 'tools/doc', template: 'Log:\n!`git log`\n' }),
    { sessionID: 's6', prompt: { text: '' }, delivery: 'steer' },
    { bundledAgentIds: bundledAgentIds(), runShell: async () => 'log line' },
  )
  assert.deepEqual(calls.switchAgent, [])
  assert.equal(calls.prompt.length, 1)
  assert.match(calls.prompt[0].text, /log line/)
})

test('executeCommand falls back when the agent list throws', async () => {
  const { ctx, calls } = makeCtx({
    agentList: () => {
      throw new Error('list failed')
    },
  })
  await executeCommand(
    ctx,
    syntheticCommand({ agent: 'tools/doc', template: 'Log:\n!`git log`\n' }),
    { sessionID: 's7', prompt: { text: '' }, delivery: 'steer' },
    { bundledAgentIds: bundledAgentIds(), runShell: async () => 'log line' },
  )
  assert.deepEqual(calls.switchAgent, [])
  assert.equal(calls.prompt.length, 1)
})

test('executeCommand swaps in a variant model and skips an invalid model', async () => {
  const { ctx, calls } = makeCtx()
  const base = { id: 'custom', description: 'Custom', template: 'Hello', agent: undefined, model: 'openai/gpt-5#fast' }
  await executeCommand(ctx, base, { sessionID: 's8', prompt: { text: '' }, delivery: 'steer' })
  assert.deepEqual(calls.switchModel, [
    { sessionID: 's8', model: { providerID: 'openai', id: 'gpt-5', variant: 'fast' } },
  ])
  const invalid = { ...base, model: 'not-a-model' }
  await executeCommand(ctx, invalid, { sessionID: 's9', prompt: { text: '' }, delivery: 'steer' })
  assert.equal(calls.switchModel.length, 1)
  assert.equal(calls.prompt.length, 2)
})

test('executeCommand runs shell blocks in the project directory', async () => {
  const directory = tempDir()
  write(path.join(directory, 'marker.txt'), 'marker-content')
  const { ctx, calls } = makeCtx({ directory })
  await executeCommand(
    ctx,
    { id: 'marker', description: 'Marker', template: 'Value: !`cat marker.txt`' },
    { sessionID: 's10', prompt: { text: '' }, delivery: 'steer' },
  )
  assert.equal(calls.prompt[0].text.trim(), 'Value: marker-content')
})

test('executeCommand fails with a clear message when a shell block fails', async () => {
  const { ctx } = makeCtx()
  await assert.rejects(
    executeCommand(
      ctx,
      { id: 'boom', description: 'Boom', template: 'X !`boom`' },
      { sessionID: 's11', prompt: { text: '' }, delivery: 'steer' },
      {
        runShell: async () => {
          throw new Error('boom failed')
        },
      },
    ),
    /Shell interpolation failed for "boom": boom failed/,
  )
})

test('collectAgentIds merges bundled ids with the agent list', async () => {
  const { ctx } = makeCtx({ agentList: { data: [{ id: 'plan' }] } })
  const ids = await collectAgentIds(ctx, new Set(['orchestrator']))
  assert.equal(ids.has('orchestrator'), true)
  assert.equal(ids.has('plan'), true)
  assert.equal(ids.has('tools/doc'), false)
})

test('registerAgents upserts a new agent id through editor.update', async () => {
  const updates = []
  const ctx = {
    agent: {
      transform: async (callback) => {
        callback({
          update: (id, fn) => {
            const agent = { id, permissions: [] }
            fn(agent)
            updates.push(agent)
          },
        })
      },
    },
  }
  await registerAgents(ctx, [
    {
      id: 'custom',
      name: 'Custom',
      description: 'Custom agent',
      mode: 'subagent',
      system: 'Prompt',
      permissions: [{ action: 'shell', resource: '*', effect: 'deny' }],
    },
  ])
  assert.deepEqual(updates, [
    {
      id: 'custom',
      name: 'Custom',
      description: 'Custom agent',
      mode: 'subagent',
      system: 'Prompt',
      permissions: [{ action: 'shell', resource: '*', effect: 'deny' }],
    },
  ])
})

test('applyAgentDefinition tolerates an agent without a permissions array', () => {
  const agent = { id: 'custom' }
  applyAgentDefinition(agent, {
    name: 'Custom',
    description: 'Custom agent',
    mode: 'subagent',
    system: 'Prompt',
    permissions: [{ action: 'edit', resource: '*', effect: 'deny' }],
  })
  assert.equal(agent.name, 'Custom')
  assert.equal(agent.mode, 'subagent')
  assert.equal(agent.system, 'Prompt')
  assert.deepEqual(agent.permissions, [{ action: 'edit', resource: '*', effect: 'deny' }])
})

test('setup does not throw when the context has no agent or command registry', async () => {
  await plugin.setup({ options: {} })
  await plugin.setup(undefined)
})
