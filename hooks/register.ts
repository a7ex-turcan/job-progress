import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Job } from '../types'

// The progress line under the prompt: background jobs the engine is running,
// plus whatever Claude reports through the `progress` tool, with a bar when
// it knows how far along a job is. It sets this plugin's own pinned status
// (`$.ui.status`) and never touches the settings status line.

const TOOL = 'mcp__job-progress__progress'
const TICK_MS = 5_000
const STALE_MS = 2 * 60 * 60 * 1000
const TAIL_BYTES = 4_096
const BAR_CELLS = 10
const MAX_SHOWN = 3
const LABEL_SHOWN = 40
const LABEL_KEPT = 200

// Change the tag when Job's fields change: it declines what an earlier
// version stored, which outlives a reload.
const jobs = atom({ plugin: 'job-progress', key: 'jobs' } as const, [], {
  shape: 'jobs-1',
})

type Progress = { value: number; max: number; isPercent: boolean }
type TaskSummary = {
  readonly id: string
  readonly type: string
  readonly description: string
  readonly command?: string
}

// Module state starts over on a reload; the jobs themselves are in $.state.
let shown: string | undefined
let isActive = false
let isTicking = false

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const oneLine = (value: string): string => value.replace(/\s+/g, ' ').trim()

const clip = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value

function age(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)
  if (minutes < 1) return '<1m'
  if (minutes < 60) return `${minutes}m`

  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`
}

const count = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(1))

const hasBar = (job: Job): boolean =>
  job.value !== undefined && job.max !== undefined && job.max > 0

function bar(value: number, max: number): string {
  const filled = Math.round(Math.min(1, Math.max(0, value / max)) * BAR_CELLS)

  return '█'.repeat(filled) + '░'.repeat(BAR_CELLS - filled)
}

function describe(job: Job, now: number): string {
  const parts = [clip(job.label, LABEL_SHOWN)]
  if (hasBar(job)) {
    const value = job.value as number
    const max = job.max as number
    parts.push(
      bar(value, max),
      job.isPercent ? `${Math.round(value)}%` : `${count(value)}/${count(max)}`,
    )
  }
  parts.push(age(now - job.startedAt))

  return parts.join(' ')
}

export function statusText(list: readonly Job[], now: number): string | undefined {
  if (list.length === 0) return undefined
  const ordered = [...list].sort(
    (a, b) => Number(hasBar(b)) - Number(hasBar(a)) || a.startedAt - b.startedAt,
  )
  const rows = ordered.slice(0, MAX_SHOWN).map(job => describe(job, now))
  const more = ordered.length > MAX_SHOWN ? `  +${ordered.length - MAX_SHOWN} more` : ''

  return `⏳ ${rows.join('  │  ')}${more}`
}

// "7/21", "7 of 21" (not inside a date, a path or a version), or "35%".
const PAIR = /(?<![\w/.])(\d+(?:\.\d+)?)\s*(?:\/|\bof\b)\s*(\d+(?:\.\d+)?)(?![\w/.])/g
const PERCENT = /(?<![\w.])(\d+(?:\.\d+)?)\s*%/g

function lastMatch(pattern: RegExp, value: string): RegExpExecArray | undefined {
  let last: RegExpExecArray | undefined
  pattern.lastIndex = 0
  for (let match = pattern.exec(value); match !== null; match = pattern.exec(value)) {
    last = match
    if (match[0] === '') pattern.lastIndex += 1
  }

  return last
}

function asPair(done: string | undefined, total: string | undefined): Progress | undefined {
  const value = Number(done)
  const max = Number(total)

  return Number.isFinite(value) && Number.isFinite(max) && max > 0 && value >= 0 && value <= max
    ? { value, max, isPercent: false }
    : undefined
}

function asPercent(done: string | undefined): Progress | undefined {
  const value = Number(done)

  return Number.isFinite(value) && value >= 0 && value <= 100
    ? { value, max: 100, isPercent: true }
    : undefined
}

/** The last progress figure in `value`: a custom pattern's groups, else N/M or N%, whichever comes later. */
export function parseProgress(value: string, pattern?: string): Progress | undefined {
  if (pattern !== undefined) {
    let custom: RegExp
    try {
      custom = new RegExp(pattern, 'g')
    } catch {
      return undefined
    }
    const match = lastMatch(custom, value)
    if (match === undefined) return undefined

    return match[2] !== undefined ? asPair(match[1], match[2]) : asPercent(match[1])
  }
  const pair = lastMatch(PAIR, value)
  const percent = lastMatch(PERCENT, value)
  if (pair !== undefined && (percent === undefined || pair.index > percent.index)) {
    return asPair(pair[1], pair[2])
  }

  return percent === undefined ? undefined : asPercent(percent[1])
}

async function tail($: EngineInterface, path: string, pattern?: string): Promise<Progress | undefined> {
  try {
    const { size } = await $.fs.stat(path)
    if (size === 0) return undefined
    const offset = Math.max(0, size - TAIL_BYTES)
    const end = await $.fs.read(path, { offset, length: size - offset })

    return parseProgress(end, pattern)
  } catch {
    return undefined
  }
}

async function paint($: EngineInterface, isForced = false): Promise<void> {
  const list = await read($, jobs)
  isActive = list.length > 0
  const next = statusText(list, await $.clock.now())
  if (isForced || next !== shown) {
    shown = next
    $.ui.status(next)
  }
}

async function tick($: EngineInterface): Promise<void> {
  if (!isActive || isTicking) return
  isTicking = true
  try {
    const now = await $.clock.now()
    const list = await read($, jobs)
    const moved = new Map<string, Progress>()
    for (const job of list) {
      if (job.watch === undefined) continue
      const progress = await tail($, job.watch, job.pattern)
      if (progress !== undefined && (progress.value !== job.value || progress.max !== job.max)) {
        moved.set(job.id, progress)
      }
    }
    const isStale = (job: Job): boolean => !job.isTask && now - job.updatedAt > STALE_MS
    if (moved.size > 0 || list.some(isStale)) {
      await update($, jobs, current =>
        current
          .filter(job => !isStale(job))
          .map(job => {
            const progress = moved.get(job.id)

            return progress === undefined ? job : { ...job, ...progress, updatedAt: now }
          }),
      )
    }
    await paint($)
  } finally {
    isTicking = false
  }
}

const taskLabel = (task: TaskSummary): string =>
  clip(oneLine(text(task.description) ?? text(task.command) ?? task.type), LABEL_KEPT)

/** A background task the tool call just started: its id and a label, or nothing. */
function startedTask(tool: string, input: unknown, response: unknown): { id: string; label: string } | undefined {
  if (typeof response !== 'object' || response === null) return undefined
  const args = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const out = response as Record<string, unknown>
  const label = clip(oneLine(text(args.description) ?? text(args.command) ?? tool), LABEL_KEPT)
  const taskId = text(out.backgroundTaskId) ?? text(out.taskId) ?? text(out.task_id)
  if (taskId !== undefined) return { id: taskId, label }
  const isBackgroundAgent =
    tool === 'Agent' && (args.run_in_background === true || out.status === 'async_launched')
  const agentId = isBackgroundAgent ? text(out.agentId) : undefined

  return agentId === undefined ? undefined : { id: agentId, label }
}

async function reconcile($: EngineInterface, tasks: readonly TaskSummary[]): Promise<void> {
  const now = await $.clock.now()
  const running = new Map(tasks.map(task => [task.id, task]))
  await update($, jobs, list => {
    const kept: Job[] = []
    for (const job of list) {
      const task = running.get(job.id)
      if (task !== undefined) {
        kept.push({ ...job, isTask: true, label: job.hasOwnLabel ? job.label : taskLabel(task) })
      } else if (!job.isTask) {
        kept.push(job)
      }
    }
    for (const task of tasks) {
      if (!list.some(job => job.id === task.id)) {
        kept.push({
          id: task.id,
          label: taskLabel(task),
          isTask: true,
          hasOwnLabel: false,
          startedAt: now,
          updatedAt: now,
        })
      }
    }

    return kept
  })
  await paint($)
}

const DESCRIPTION = [
  'Shows the user a progress line under the prompt for long or background work, so they can see how far along it is without asking.',
  'Background shell, agent and monitor tasks appear there by themselves; call this to give a job a clearer label, a bar (value/max or percent), or to track work that is not a background task (a job on another machine, a remote deploy).',
  'Report when you learn how far along a job is. Pass watch with the output file of a background command that prints "N/M", "N of M" or "N%" and the bar moves on its own every 5 s while you wait.',
  'done: true removes a row you reported; a background task\'s row goes when the task ends.',
].join(' ')

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'progress',
      title: 'Progress',
      description: DESCRIPTION,
      isDeferred: false,
      isConcurrencySafe: true,
      inputSchema: {
        type: 'object',
        properties: {
          job: {
            type: 'string',
            description:
              'Stable key for the row. A background task id (from Bash/PowerShell run_in_background, Agent, Monitor) updates the row the user already sees; any other key (a remote job id, "migrations") adds one.',
          },
          label: { type: 'string', description: 'What the job is, in a few words.' },
          value: { type: 'number', description: 'Work done so far. With max, or alone to move an earlier total.' },
          max: { type: 'number', description: 'Total work, in the same unit as value.' },
          percent: { type: 'number', description: '0 to 100, in place of value and max.' },
          watch: {
            type: 'string',
            description: 'Absolute path of a file to tail every 5 s, such as a background task\'s output file: its last "N/M", "N of M" or "N%" moves the bar.',
          },
          pattern: {
            type: 'string',
            description: 'Regular expression for watch: two groups (done, total) or one (percent).',
          },
          done: { type: 'boolean', description: 'true removes the row.' },
        },
        required: ['job'],
        additionalProperties: false,
      },
    })
    $.clock.every(TICK_MS, () => {
      void tick($).catch(() => undefined)
    })
    await paint($, true)

    return next(e)
  })

  on('tool.run', { tool: TOOL }, async ($, e) => {
    const input = e as unknown as Record<string, unknown>
    const id = text(input.job)
    if (id === undefined) {
      return { deny: 'job is required: the background task id, or a key of your own.' }
    }
    const pattern = text(input.pattern)
    if (pattern !== undefined) {
      try {
        new RegExp(pattern)
      } catch {
        return { deny: `pattern is not a valid regular expression: ${pattern}` }
      }
    }
    if (input.done === true) {
      await update($, jobs, list => list.filter(job => job.id !== id))
      await paint($)

      return { result: 'Removed from the progress line.' }
    }

    const now = await $.clock.now()
    const label = text(input.label)
    const percent = num(input.percent)
    const value = num(input.value)
    const max = num(input.max)
    const watch = text(input.watch)
    const watched = watch === undefined ? undefined : await tail($, watch, pattern)
    const reported: Progress | undefined =
      percent !== undefined
        ? { value: Math.min(100, Math.max(0, percent)), max: 100, isPercent: true }
        : value !== undefined && max !== undefined && max > 0
          ? { value, max, isPercent: false }
          : undefined

    await update($, jobs, list => {
      const old = list.find(job => job.id === id)
      const row: Job = old
        ? { ...old, updatedAt: now }
        : {
            id,
            label: clip(oneLine(label ?? id), LABEL_KEPT),
            isTask: false,
            hasOwnLabel: label !== undefined,
            startedAt: now,
            updatedAt: now,
          }
      if (label !== undefined) {
        row.label = clip(oneLine(label), LABEL_KEPT)
        row.hasOwnLabel = true
      }
      if (reported !== undefined) {
        Object.assign(row, reported)
      } else if (value !== undefined && row.max !== undefined) {
        row.value = value
      }
      if (watch !== undefined) {
        row.watch = watch
        if (pattern === undefined) delete row.pattern
        else row.pattern = pattern
        if (watched !== undefined) Object.assign(row, watched)
      }

      return old ? list.map(job => (job.id === id ? row : job)) : [...list, row]
    })
    await paint($)

    return { result: 'Shown on the progress line under the prompt.' }
  }).catch(() => ({ deny: 'The progress line could not be updated.' }))

  // A background start: show it at once, before the turn ends.
  on('classic.PostToolUse', async ($, e, next) => {
    try {
      const started = startedTask(e.tool_name, e.tool_input, e.tool_response)
      if (started !== undefined) {
        const now = await $.clock.now()
        await update($, jobs, list =>
          list.some(job => job.id === started.id)
            ? list.map(job => (job.id === started.id ? { ...job, isTask: true } : job))
            : [
                ...list,
                {
                  id: started.id,
                  label: started.label,
                  isTask: true,
                  hasOwnLabel: false,
                  startedAt: now,
                  updatedAt: now,
                },
              ],
        )
        await paint($)
      }
    } catch {
      // The line is a convenience; it never gets in a tool's way.
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // Each turn's end lists what is still running: the source of truth for task rows.
  on('classic.Stop', async ($, e, next) => {
    try {
      if (Array.isArray(e.background_tasks)) await reconcile($, e.background_tasks)
    } catch {
      // Same: never hold a stop over the progress line.
    }

    return next(e)
  }).catch(($, e, next) => next(e))
}
