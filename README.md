# job-progress

A Claude Code mod that shows Claude's background work on a line under the prompt, with a progress bar when Claude knows how far along a job is.

```
⏳ Migrations ███████░░░ 14/21 3m  │  Nightly sync 10m  │  Log export 5m  +1 more
```

Claude often starts long jobs in the background (shell commands, subagents, monitors) and checks on them while you wait. Without this, what it knows about their progress stays with it. With it, you can see what is running, for how long, and how far along it is.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install job-progress --marketplace a7ex-turcan/job-progress
```

Answer `y` to add the marketplace, then pick a scope (user scope loads it in every session).

From a shell:

```
claude plugin install job-progress --marketplace a7ex-turcan/job-progress
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `a7ex-turcan/job-progress`, then Add plugin.

## What it shows

- **Background tasks, on their own.** A shell command, subagent or monitor that Claude runs in the background gets a row as soon as it starts, with its description and how long it has run. The row goes when the task ends (checked at the end of each turn).
- **A bar, when Claude has a figure.** Claude reports progress through the `progress` tool this mod adds: a count (`7/21`), a percent, or a file to watch.
- **Movement while Claude waits.** Given the output file of a background command that prints `N/M`, `N of M` or `N%`, the mod reads its tail every 5 seconds and moves the bar without Claude doing anything.
- **Work that is not a background task**, such as a job on another machine or a deploy, under a key Claude picks.

Up to three rows are shown, the ones with a bar first, then `+N more`.

## The `progress` tool

Listed to Claude as `mcp__job-progress__progress`:

| Field | Meaning |
| --- | --- |
| `job` | Required. A background task id updates that task's row; any other key adds a row. |
| `label` | What the job is, in a few words. |
| `value`, `max` | Work done and total. `value` alone moves an earlier total. |
| `percent` | 0 to 100, in place of `value` and `max`. |
| `watch` | Absolute path of a file to tail every 5 s for the last `N/M`, `N of M` or `N%`. |
| `pattern` | Regular expression for `watch`: two groups (done, total) or one (percent). |
| `done` | `true` removes the row. |

You can nudge Claude to use it, for example in your user-level `CLAUDE.md`: "For long or background jobs, show progress with the progress tool: point watch at the output file if it prints counts, or report the figures as you learn them."

## Cost

The line is the mod's own pinned status (`$.ui.status`), so a status line you configured in settings stays as it is. It starts no process. Its 5-second timer does nothing while no job is shown, reads only the last 4 KB of a watched file, and redraws only when the text changes. A row Claude reported and stopped updating is dropped after two hours.

## Developing

```
claude --plugin-dir <this folder>          # load it for one session
claude plugin validate <this folder>
claude plugin test <this folder>           # tests/progress.test.ts
```

Or name the folder in `CLAUDE_CODE_PLUGIN_DIRS` (the `env` block of `~/.claude/settings.json`) to load it in every session; edits reload by themselves.

## License

MIT
