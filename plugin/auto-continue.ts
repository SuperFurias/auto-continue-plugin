import type { Plugin } from "@kilocode/plugin"
import { appendFile, mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { homedir } from "node:os"

// auto-continue: promissory-stall recovery for coding-agent hosts (v1 API).
//
// What it does: on `session.idle` it reads the last assistant message; if
// that message is promissory narration with no tool call ("Now checking...",
// "Next: verifying...", "I'll run the tests", "Let me read the config"), it
// injects one synthetic continue prompt into the same session so the agent
// keeps working instead of waiting for the user to type ".".
//
// Guards: max 25 auto-continues per real user turn; the budget resets only
// on a real user message (synthetic continues do not reset it); an 800 ms
// cooldown with an idle re-check before injecting; skips child/subagent
// sessions, errored messages, messages ending in "?", and anything that
// contains TASK_STATUS: COMPLETE/BLOCKED; every fire appends a
// lifetime-counted line to a size-capped (64 KiB, oldest-half trim) log
// file next to the plugin; a heartbeat line is written on load.
//
// Origin: Kilo-Org/kilocode#16395 (Muse Ember stalls on promissory
// text-only ends far more often than other models).
//
// Install: copy this file into your host's global plugin folder, e.g.
//   Kilo Code:   ~/.config/kilo/plugin/auto-continue.ts
//   OpenCode v1: ~/.config/opencode/plugin/auto-continue.ts
// Then restart the host to load it, and confirm the heartbeat line appears
// in auto-continue.log next to this file. On hosts whose plugin type
// package is not "@kilocode/plugin", change the import on line 1 to that
// host's package (e.g. "@opencode-ai/plugin"); nothing else changes.
//
// This is the v1 file. The v2 API does not emit `session.idle`, so hosts on
// v2 cannot load this file; use the v2 port there instead.
//
// Auto-continue guard for promissory text-only stalls (Kilo-Org/kilocode#16395).
// When a turn ends idle with narration like "Now checking..." but no tool call,
// inject one synthetic continue prompt so the agent keeps working instead of
// waiting for the user to type ".". Capped at MAX_CONTINUES per real user turn.
// Every fired continue is appended to STATS_FILE (see below) so usage can be
// counted across restarts: grep -c "auto-continue" on that file. The log is
// size-capped (STATS_MAX_BYTES): once it passes the cap, the oldest half is
// dropped and the newest half kept, so it can never grow without bound.

const MAX_CONTINUES = 25
// Stats log location (configurable). Default: next to this plugin file
// (the plugin's own directory), so one copy works in any host's global
// plugin folder (~/.config/<host>/plugin/). Point STATS_DIR elsewhere to
// move the log; STATS_FILE is derived from it.
const STATS_DIR = (import.meta as any).dir ?? join(homedir(), ".config", "plugin")
const STATS_FILE = join(STATS_DIR, "auto-continue.log")
const STATS_MAX_BYTES = 64 * 1024 // 64 KiB hard ceiling; trims to newest half past this
const COOLDOWN_MS = 800
const MARKER = "[auto-continue]"
const CONTINUE_TEXT = `${MARKER} Your previous reply ended mid-task without issuing a tool call. Continue autonomously from the current state: perform the next unfinished action now by issuing the actual tool call. Do not recap what was already done. Stop only when the task is verifiably complete or genuinely blocked.`

const COMPLETE_RE = /TASK_STATUS:\s*(COMPLETE|BLOCKED)/i

// Bump on every detector or guard change. Written to the heartbeat log line
// on load so the running version is visible from the log alone.
const PLUGIN_VERSION = "0.4.3"

const VERBS =
  "check|verify|apply|edit|read|write|run|fix|update|create|delete|implement|investigate|look|continue|proceed|start|begin|test|build|diff|compare|inspect|examine|review|fetch|find|search|add|remove|move|set|configure|generate|parse|load|send|call|invoke|process|handle|resolve|address|push|release|publish|answer|respond|explain|summarize|summary|report|confirm|finalize|wrap|research|rework|rewrite|refactor|design|plan|draft|resume|restart|retry"
const GERUNDS =
  "checking|verifying|applying|editing|reading|writing|running|fixing|updating|creating|deleting|implementing|investigating|looking|continuing|proceeding|moving|starting|diffing|comparing|testing|building|inspecting|examining|reviewing|adding|removing|setting|configuring|generating|parsing|loading|fetching|sending|processing|handling|resolving|addressing|working|pushing|releasing|publishing|answering|responding|explaining|summarizing|reporting|confirming|finalizing|researching|reworking|rewriting|refactoring|designing|planning|drafting|resuming|restarting|retrying"

const PROMISSORY_RES: RegExp[] = [
  new RegExp(`\\bnext\\s*[:\\-–—]?\\s*(i'?ll|i will|let me)\\b`, "i"),
  new RegExp(`\\bnext\\b[^.\\n]{0,40}?\\b(${GERUNDS})\\b`, "i"),
  new RegExp(`\\bnext\\s*[:\\-–—,]?\\s*(${VERBS})\\b`, "i"),
  new RegExp(`\\bnow\\s+(i'?ll|i will|let me|${GERUNDS.replace(/\|/g, "|")})\\b`, "i"),
  new RegExp(`\\bnow\\s+(i'?ll|i will|let me)\\s+(now\\s+)?(${VERBS})\\b`, "i"),
  new RegExp(`\\b(i'?ll|i will)\\s+(now\\s+)?(${VERBS})\\b`, "i"),
  new RegExp(`\\blet me\\s+(now\\s+)?(${VERBS})\\b`, "i"),
  new RegExp(`\\bthen\\s+(i(?:'ll| will)\\s+)?(${VERBS})\\b(?!\\s+(?:nothing|no|not)\\b)`, "i"),
  /\b(about to|going to|will now|next step is to)\b/i,
  new RegExp(`^(${GERUNDS})\\b`, "i"),
  // Trailing narration clause: "..., checking what's slipping through",
  // "... — resuming the probe task", "...: verifying the build". The
  // gerund must start the clause right after the separator, so a result
  // clause or a mid-sentence subordinate gerund does not match.
  new RegExp(`(?:[\\-–—,;:]+\\s+)(${GERUNDS})\\b`, "i"),
]

const RESULT_RE = /\b(done|finished|complete|completed|clean|committed|pushed|verified|nothing further)\b/i

// A result sentence naming a completed run ("all tests pass", "build
// passes") suppresses the length branch. Bare "passes" alone must not
// suppress when the sentence continues into narration, so this pattern
// requires the result wording to be the sentence's main claim: start of
// sentence, or after "all tests" / "build".
const RESULT_SENTENCE_RE = /^(all tests|the build|build)\b.*\b(pass|passes|passed)\b/i

// A message that is mostly a list or report (several lines, last line
// short) is a completed answer. Step narration is one or two prose
// sentences on one or two lines; a multi-line block ending in a short
// closing line is a report shape, not narration.
const REPORT_SHAPE_RE = /(\n[ \t]*[-*+] |\n[ \t]*\d+\. |\n#{1,6} )/

// A sentence that hands the decision back to the user ("say the word and
// I will push", "let me know if you want...") is a finished turn, not a
// stall, even when it contains a plan verb. Genuine questions end in "?"
// and are already skipped above.
const USER_GATED_RE = /\b(say the word|let me know|just say|give the word|your call)\b/i

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isPromissoryStall(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  if (COMPLETE_RE.test(t)) return false
  if (t.endsWith("?")) return false
  // Overall length safeguard: a long message is a completed answer, not
  // step narration, no matter what its last sentence matches. Published
  // stall examples (#16395, command-code#1152) are one or two short
  // sentences; a 386-word markdown answer must never fire.
  const wordCount = t.trim().split(/\s+/).filter(Boolean).length
  if (wordCount > 120) return false
  const tail = t.slice(-600)
  const sentences = tail
    .replace(/…/g, ".")
    .replace(/\.\.\./g, ".")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
  let promissoryIndex = -1
  for (let i = sentences.length - 1; i >= 0; i -= 1) {
    if (PROMISSORY_RES.some((re) => re.test(sentences[i]))) {
      promissoryIndex = i
      break
    }
  }
  if (promissoryIndex >= 0) {
    // A plan sentence followed by a result sentence in the same message is a
    // finished turn, not a stall.
    if (promissoryIndex < sentences.length - 1 && RESULT_RE.test(sentences.slice(promissoryIndex + 1).join(" "))) {
      return false
    }
    // A plan sentence that waits on the user is a finished turn too.
    if (USER_GATED_RE.test(sentences[promissoryIndex])) return false
    return true
  }
  // Length-bounded check: a very short message (40 words or fewer) with
  // no result wording in its last sentence is likely step narration that
  // stopped before the work happened. Markdown does not veto this branch;
  // published Kilo/OpenCode stall examples include bold and backticked
  // fragments, and real completed answers on this host are far longer
  // than the bound. The word cap is the safeguard, not formatting.
  // wordCount was computed above for the overall safeguard.
  if (wordCount <= 40) {
    const lastSentence = sentences[sentences.length - 1] ?? ""
    if (!RESULT_RE.test(lastSentence) && !RESULT_SENTENCE_RE.test(lastSentence) && !REPORT_SHAPE_RE.test(t)) return true
  }
  return false
}

const AutoContinue: Plugin = async ({ client, directory }) => {
  const anyClient: any = client as any
  const counts = new Map<string, number>()
  const handled = new Map<string, string>()
  const running = new Set<string>()
  let lifetimeTotal = 0
  let lifetimeLoaded = false

  async function ensureStatsLoaded() {
    if (lifetimeLoaded) return
    lifetimeLoaded = true
    try {
      const text = await readFile(STATS_FILE, "utf8")
      lifetimeTotal = (text.match(/auto-continue fired/g) || []).length
    } catch {}
  }

  async function recordFire(sessionID: string, n: number) {
    lifetimeTotal += 1
    const line = `${new Date().toISOString()} auto-continue fired session=${sessionID} perTurn=${n} lifetime=${lifetimeTotal}\n`
    try {
      await mkdir(dirname(STATS_FILE), { recursive: true })
      await appendFile(STATS_FILE, line, "utf8")
      // Size cap: above STATS_MAX_BYTES keep only the newest half of the lines.
      // The lifetime counter lives in memory (and in each line), so trimming
      // old lines never resets the total.
      const st = await stat(STATS_FILE)
      if (st.size > STATS_MAX_BYTES) {
        const text = await readFile(STATS_FILE, "utf8")
        const lines = text.split(/\r?\n/).filter(Boolean)
        const keep = lines.slice(Math.floor(lines.length / 2))
        await writeFile(STATS_FILE, keep.join("\n") + "\n", "utf8")
      }
    } catch {}
  }

  async function log(level: string, message: string) {
    try {
      await anyClient.app?.log({
        body: { service: "auto-continue", level, message },
      })
    } catch {}
  }

  // Heartbeat: proves the plugin actually loaded in this process. Written
  // once at startup (appended, so file mtime/content change is observable).
  // Fire-and-forget so a slow filesystem never blocks plugin registration.
  void (async () => {
    try {
      await mkdir(dirname(STATS_FILE), { recursive: true })
      await appendFile(
        STATS_FILE,
        `${new Date().toISOString()} auto-continue loaded version=${PLUGIN_VERSION} directory=${directory}\n`,
        "utf8",
      )
      await log("info", `auto-continue plugin loaded (directory=${directory})`)
    } catch {}
  })()

  return {
    "chat.message": async (input, output) => {
      const parts: any[] = (output as any)?.parts ?? []
      const text = parts.map((p) => (typeof p?.text === "string" ? p.text : "")).join("\n")
      // Real user turn resets the budget; our synthetic continue does not.
      if (!text.includes(MARKER)) {
        counts.delete(input.sessionID)
        handled.delete(input.sessionID)
      }
    },
    event: async ({ event }) => {
      const ev: any = event as any
      if (ev.type === "session.deleted") {
        const id = ev.properties?.sessionID
        if (id) {
          counts.delete(id)
          handled.delete(id)
          running.delete(id)
        }
        return
      }
      if (ev.type !== "session.idle") return

      const sessionID: string | undefined = ev.properties?.sessionID
      if (!sessionID || running.has(sessionID)) return
      const count = counts.get(sessionID) ?? 0
      if (count >= MAX_CONTINUES) return

      running.add(sessionID)
      try {
        // Skip child (subagent) sessions, best-effort.
        try {
          const sres = await anyClient.session.get({
            path: { id: sessionID },
            query: { directory },
            throwOnError: true,
          })
          const sess = sres?.data ?? sres
          if (sess?.parentID) return
        } catch {}

        const mres = await anyClient.session.messages({
          path: { id: sessionID },
          query: { directory },
          throwOnError: true,
        })
        const items: any[] = mres?.data ?? mres ?? []
        const last = [...items]
          .reverse()
          .find((item) => (item?.info?.role ?? item?.role) === "assistant")
        if (!last) return

        const info: any = last.info ?? last
        const parts: any[] = last.parts ?? []
        if (info?.error) return

        const msgID: string = info?.id ?? ""
        if (msgID && handled.get(sessionID) === msgID) return

        const text = parts
          .filter((p) => p?.type === "text" && typeof p.text === "string")
          .map((p) => p.text)
          .join("\n")
        if (!isPromissoryStall(text)) return

        // Re-check the session is still idle right before injecting.
        try {
          const st = await anyClient.session.status({
            query: { directory },
            throwOnError: true,
          })
          const map = st?.data ?? st
          const s = map?.[sessionID]
          if (s?.type && s.type !== "idle") return
        } catch {}

        await sleep(COOLDOWN_MS)
        counts.set(sessionID, count + 1)
        if (msgID) handled.set(sessionID, msgID)
        await ensureStatsLoaded()
        await recordFire(sessionID, count + 1)
        await log("info", `auto-continue #${count + 1} for session ${sessionID} (lifetime ${lifetimeTotal})`)

        const args = {
          path: { id: sessionID },
          query: { directory },
          body: { parts: [{ type: "text", text: CONTINUE_TEXT }] },
          throwOnError: true,
        }
        if (typeof anyClient.session.promptAsync === "function") {
          await anyClient.session.promptAsync(args)
        } else {
          await anyClient.session.prompt(args)
        }
      } catch (err) {
        await log("error", `auto-continue failed for ${sessionID}: ${String(err)}`)
      } finally {
        running.delete(sessionID)
      }
    },
  }
}

export default { id: "auto-continue", server: AutoContinue }
