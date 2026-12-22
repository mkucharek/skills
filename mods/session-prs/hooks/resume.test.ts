import type { CommandRunInput, RenderPropsOf } from 'claude-code'
import { expect, test } from 'claude-code/testing'

const COMMAND = {} as CommandRunInput
const PANE_PROPS = {} as RenderPropsOf['Pane']
const URL = 'https://github.com/o/r/pull/7'

test('every write of the list and of the removed PRs is kept with the conversation', async ($, on) => {
  const writes: { key: string; lasts?: string }[] = []
  on('state.set', (_$, e, next) => {
    writes.push({ key: e.key, lasts: e.lasts })
    return next(e)
  })
  on('ui.open', async () => ({ value: { isPlaced: true } }))
  on('process.run', async () => {
    const view = { title: 'Seven', state: 'OPEN', isDraft: false, statusCheckRollup: [], body: 'b', files: [] }
    return { value: { exitCode: 0, stdout: JSON.stringify(view), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('model.complete', async () => {
    const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
    return { value: { isAnswered: true, text: 'Does seven.', usage } }
  })
  for (const args of [`add ${URL}`, 'refresh', 'remove #7', `add ${URL}`, 'clear']) {
    await $.command.run({ ...COMMAND, command: 'session-prs', args })
  }
  expect(new Set(writes.map(w => w.key))).toEqual(new Set(['prs', 'dismissed']))
  expect(writes.filter(w => w.lasts !== 'transcript')).toEqual([])
})

test('a session that starts with a list opens the pane and refreshes it', async ($, on) => {
  const opened: string[] = []
  const viewed: string[] = []
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('command.register', async () => ({ value: { command: 'session-prs' } }))
  on('tool.register', async () => ({ value: { tool: 'mcp__session-prs__track_pr' } }))
  // Answering would count as a tick of the 2-minute refresh, so it never does.
  on('clock.every', () => new Promise<never>(() => {}))
  on('ui.open', async (_$, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('process.run', async (_$, e) => {
    viewed.push(String(e.argv[3]))
    return { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(opened).toEqual([])
  expect(viewed).toEqual([])

  await $.command.run({ ...COMMAND, command: 'session-prs', args: `add ${URL}` })
  // `add` refreshes on its own without waiting; this one ends after it.
  await $.command.run({ ...COMMAND, command: 'session-prs', args: 'refresh' })
  opened.length = 0
  viewed.length = 0
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(opened).toEqual(['session-prs'])
  expect(viewed).toEqual([URL])
})

// A kept value holds at most 100,000 characters; a larger write is refused.
test('hundreds of failing checks per PR still fit in the kept list', async ($, on) => {
  on('ui.open', async () => ({ value: { isPlaced: true } }))
  on('model.complete', async () => ({ deny: 'no summaries here' }))
  const statusCheckRollup = Array.from({ length: 200 }, (_, i) => ({
    name: `integration-tests-shard-${i}`,
    conclusion: 'FAILURE',
    detailsUrl: `https://github.com/o/r/actions/runs/12345678901/job/98765432101?shard=${i}`,
  }))
  on('process.run', async () => {
    const view = { title: 'Many', state: 'OPEN', isDraft: false, statusCheckRollup, body: '', files: [] }
    return { value: { exitCode: 0, stdout: JSON.stringify(view), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const urls = Array.from({ length: 8 }, (_, i) => `https://github.com/o/r/pull/${i + 1}`)
  await $.command.run({ ...COMMAND, command: 'session-prs', args: `add ${urls.join(' ')}` })
  await $.command.run({ ...COMMAND, command: 'session-prs', args: 'refresh' })
  const ui = await $.ui.mount({
    plugin: 'session-prs',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'session-prs',
    props: { ...PANE_PROPS, title: 'Session PRs', isFocused: false, bodyColumns: 60 },
  })
  expect((await ui.findAll({ type: 'Text', text: /200 of 200 checks failing/ })).length).toBeGreaterThan(0)
  expect(await ui.find({ type: 'Text', text: /\+195 more/ })).toBeDefined()
  await ui.unmount()
})
