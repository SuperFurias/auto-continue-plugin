# auto-continue-plugin

A single-file plugin for coding-agent hosts with a v1-style plugin API
(Kilo Code and OpenCode v1 both work), plus a separate v2-API port for
hosts that have moved on. When a turn ends idle with promissory narration and no tool
call ("Now checking...", "Next: verifying...", "I'll run the tests",
"Let me read the config"), the plugin injects one synthetic continue
prompt into the same session so the agent keeps working instead of
waiting for the user to type "." in chat.

I wrote this because one model stalls this way far more often than the
others. The upstream issue is Kilo-Org/kilocode#16395: Muse Ember
ends turns on promissory text-only replies roughly 19% of the time,
versus 3–8% for DeepSeek. The root cause is upstream (the model stops
before issuing the tool call it just promised). This plugin is a
workaround, not a fix. See Known limits.

## How it works

On `session.idle` (v1) or `session.execution.succeeded` (v2), the plugin
reads the last assistant message and tests it against a promissory-phrase
detector: patterns for `next ...`, `now ...`, `I'll ...`, `let me ...`,
`about to` / `going to`, gerund openings ("Checking the remaining
files..."), and trailing-ellipsis narration. Only the last 600 characters
of the message are tested.

Guards, all intentional:

- At most **25 auto-continues per real user turn**. The budget resets only
  on a real user message; the plugin's own synthetic continues do not
  reset it, so it cannot loop forever.
- **800 ms cooldown** with an idle re-check immediately before injecting.
- Skips **child/subagent sessions**, **errored messages**, messages
  ending in **"?"**, and anything containing
  `TASK_STATUS: COMPLETE/BLOCKED`.
- Every fired continue appends a lifetime-counted line to
  `auto-continue.log` next to the plugin file. The log is size-capped at
  64 KiB (oldest half trimmed past the cap); the lifetime counter lives
  in memory and in each line, so trimming never resets the total.
- A **heartbeat** line (`auto-continue loaded ...`) is appended to the
  same log on load, so you can prove the plugin actually loaded in this
  process.

The injected continue says, in short: your previous reply ended mid-task
without a tool call; perform the next unfinished action now; do not
recap; stop only when the task is verifiably complete or genuinely
blocked.

## Install

Copy one file into your host's **global plugin folder**, then restart the
host. There is no install step and no runtime dependency.

| Host | Global plugin folder | File |
| --- | --- | --- |
| Kilo Code (v1 API) | `~/.config/kilo/plugin/` | `plugin/auto-continue.ts` |
| OpenCode (v1 API) | `~/.config/opencode/plugin/` | `plugin/auto-continue.ts` |
| Any v2-API host | `~/.config/<host>/plugin/` | `v2/auto-continue-v2.ts` |

Notes:

- **Restart to load.** Plugins are read at startup; dropping the file in
  while the host is running does nothing until the next start.
- **Verify via the heartbeat.** After restarting, check
  `auto-continue.log` in the plugin folder for a line like
  `... auto-continue loaded directory=...`. No new line means the file
  was not picked up (wrong folder, or the host needs a restart).
- **v1 hosts and the one-line import change.** The v1 file imports its
  plugin types from `@kilocode/plugin`. If your host's plugin package is
  something else (e.g. `@opencode-ai/plugin`), change line 1 to import
  from that package. Nothing else changes.
- **v2 hosts use the v2 file.** The v2 API does not emit `session.idle`,
  and v1 files do not load on v2 (and vice versa). The v2 port
  (`v2/auto-continue-v2.ts`) subscribes to `session.execution.succeeded`
  via `ctx.event.subscribe` and injects through `ctx.session.prompt`
  (falling back to `ctx.session.synthetic`). The two files are kept
  separate because v1 files do not load on v2 and vice versa.

The stats log defaults to a file named `auto-continue.log` in the
plugin's own directory, so the same file works in any host's global
plugin folder. On Windows the same `<host>` paths live under your user
profile (e.g. `%USERPROFILE%\.config\<host>\plugin\`).

## Configuration

All knobs are constants at the top of each file. Edit in place:

| Constant | Default | Meaning |
| --- | --- | --- |
| `MAX_CONTINUES` | `25` | Max auto-continues per real user turn |
| `COOLDOWN_MS` | `800` | Delay before injecting (with an idle re-check) |
| `STATS_MAX_BYTES` | `64 * 1024` (64 KiB) | Log size cap; oldest half trimmed past it |
| `STATS_DIR` | the plugin's own directory | Where `auto-continue.log` lives |

The file header in each copy documents the same knobs inline.

Optionally, add the prompt-level reinforcement in
[`examples/agents-reminder.md`](examples/agents-reminder.md) to your
`AGENTS.md`. It is a reminder only. The plugin is the enforcement
layer, and the reminder alone does not recover a stall.

## Known limits

- The detector matches **promissory phrasing only, in the last 600
  characters** of the last assistant message. Plain mid-task summaries
  ("Both files verified — closing out the task list now.") pass through
  untouched, as do finished reports ("Task finished. All tests pass.")
  and genuine questions ("Should I proceed with the edit?").
  Heuristic coverage is broad but not exhaustive: a stall phrased in a
  way the patterns do not recognise will not fire, and that is by
  design. A false positive mid-task is a worse failure than a missed
  stall.
- The **root cause is upstream**: the model ends its turn after
  promising a tool call it never makes. This plugin only patches the
  symptom at the host level. A gateway- or host-level retry of
  tool-less promissory stops would be the proper fix; until that exists,
  this is the workaround I run.
- The v2 port targets the v2 `Plugin.define({ id, setup })` shape, but
  v2 host surfaces differ; `ctx` access is defensive throughout. If
  your host exposes the prompt surface under a different name, the
  fallback chain in `v2/auto-continue-v2.ts` is the place to extend it.

## Disable

- **Rename or delete the file** in the global plugin folder, then
  restart. That is the whole uninstall.
- Or run the host with its pure / no-plugins mode or flag, if your host
  offers one.
- Or, where the host supports a plugins array, remove the plugin or add
  `-auto-continue` to disable it by name.

## Files

```
auto-continue-plugin/
  README.md
  LICENSE            (MIT)
  .gitignore
  package.json
  plugin/
    auto-continue.ts          (v1, authoritative source)
  v2/
    auto-continue-v2.ts       (v2-API port)
  examples/
    agents-reminder.md        (optional AGENTS.md reminder)
    detector-smoke-test.mjs   (detector self-test: bun examples/detector-smoke-test.mjs)
```

The file in `plugin/` is authoritative; the full v1 source is not
repeated here. The package has no runtime dependencies. The two
peerDependencies (`@kilocode/plugin`, `@opencode-ai/plugin`) are
optional type-only imports for whichever host you run.

## License

MIT. See [LICENSE](LICENSE).
