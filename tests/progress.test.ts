import { expect, mock, test } from 'claude-code/testing'

import { parseProgress, statusText } from '../hooks/register'
import type { Job } from '../types'

const TOOL = 'mcp__job-progress__progress'

test('reads the last N/M, N of M or percent, and skips dates, paths and versions', async () => {
  expect(parseProgress('migrated 3/21\nmigrated 7/21\n')).toEqual({ value: 7, max: 21, isPercent: false })
  expect(parseProgress('page 4 of 9')).toEqual({ value: 4, max: 9, isPercent: false })
  expect(parseProgress('7/21 done, now 35%')).toEqual({ value: 35, max: 100, isPercent: true })
  expect(parseProgress('run on 2026/12/17 over HTTP/1.1 from C:/tmp/3/4')).toBeUndefined()
  expect(parseProgress('9/4')).toBeUndefined()
  expect(parseProgress('rows=120 total=400', 'rows=(\\d+) total=(\\d+)')).toEqual({
    value: 120,
    max: 400,
    isPercent: false,
  })
  expect(parseProgress('pct: 62', 'pct: (\\d+)')).toEqual({ value: 62, max: 100, isPercent: true })
})

test('puts a job with a bar first and counts what does not fit', async () => {
  const now = 10 * 60_000
  const row = (id: string, startedAt: number, extra: Partial<Job> = {}): Job => ({
    id,
    label: id,
    isTask: true,
    hasOwnLabel: false,
    startedAt,
    updatedAt: startedAt,
    ...extra,
  })
  const jobs: Job[] = [
    row('Nightly sync', 0),
    row('Migrations', 9 * 60_000, { value: 7, max: 10, isPercent: false }),
    row('Log export', 5 * 60_000),
    row('Docker prune', 6 * 60_000),
  ]

  expect(statusText(jobs, now)).toBe(
    '⏳ Migrations ███████░░░ 7/10 1m  │  Nightly sync 10m  │  Log export 5m  +1 more',
  )
  expect(statusText([], now)).toBeUndefined()
})

test('a report shows on the line, a task leaves it when it ends, done clears it', async ($, on) => {
  mock.clock(on, { now: 1_000 })
  const statuses: (string | undefined)[] = []
  on('ui.status', (_, e) => {
    statuses.push(e.text)

    return { value: undefined }
  })

  on('classic.PostToolUse', () => ({}) as never)
  on('classic.Stop', () => ({}) as never)

  await $.tool.call({ tool: TOOL, job: 'remote-1', label: 'remote job', value: 2, max: 4 })
  expect(statuses.at(-1)).toContain('remote job █████░░░░░ 2/4')

  await $.classic.PostToolUse({
    tool_name: 'Bash',
    tool_input: { command: 'sleep 60', description: 'Wait a minute', run_in_background: true },
    tool_response: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1' },
    tool_use_id: 't1',
  })
  expect(statuses.at(-1)).toContain('Wait a minute')

  await $.classic.Stop({
    stop_hook_active: false,
    background_tasks: [{ id: 'b1', type: 'shell', status: 'running', description: 'Wait a minute' }],
  })
  expect(statuses.at(-1)).toContain('Wait a minute')

  await $.classic.Stop({ stop_hook_active: false, background_tasks: [] })
  expect(statuses.at(-1)).not.toContain('Wait a minute')
  expect(statuses.at(-1)).toContain('remote job')

  await $.tool.call({ tool: TOOL, job: 'remote-1', done: true })
  expect(statuses.at(-1)).toBeUndefined()
})

test('a watched output file gives the bar its figure', async ($, on) => {
  mock.clock(on, { now: 1_000 })
  const output = 'starting\nmigrated 3/21\nmigrated 14/21\n'
  on('fs.stat', () => ({ value: { kind: 'file', size: output.length } as never }))
  on('fs.read', () => ({ value: output as never }))
  const statuses: (string | undefined)[] = []
  on('ui.status', (_, e) => {
    statuses.push(e.text)

    return { value: undefined }
  })

  await $.tool.call({ tool: TOOL, job: 'b2', label: 'Migrations', watch: 'C:/tmp/b2.output' })
  expect(statuses.at(-1)).toBe('⏳ Migrations ███████░░░ 14/21 <1m')

  await $.tool.call({ tool: TOOL, job: 'b2', done: true })
})
