/** One row of the progress line. */
export type Job = {
  /** The background task id, or the key Claude reported the job under. */
  id: string
  label: string
  /** True once the engine has listed it as a background task: it then ends when the engine stops listing it. */
  isTask: boolean
  /** True when the label came from Claude's report, so a task description never overwrites it. */
  hasOwnLabel: boolean
  /** When the job was first seen, ms since the epoch. */
  startedAt: number
  /** Last report or watch change, ms since the epoch. */
  updatedAt: number
  value?: number
  max?: number
  isPercent?: boolean
  /** A file tailed every few seconds for the last "N/M", "N of M" or "N%". */
  watch?: string
  pattern?: string
}

declare module 'claude-code' {
  interface PluginState {
    'job-progress': { jobs: Shaped<Job[]> }
  }
}
