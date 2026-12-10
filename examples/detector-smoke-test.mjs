// Smoke test for the promissory detector in plugin/auto-continue.ts.
// Extracts the detector (constants + isPromissoryStall) from the shipped
// file and runs the five known cases against it, so the test tracks the
// real source instead of a copy.

import { readFileSync } from "node:fs"

const src = readFileSync(new URL("../plugin/auto-continue.ts", import.meta.url), "utf8")

const start = src.indexOf("const COMPLETE_RE")
const end = src.indexOf("const AutoContinue")
if (start < 0 || end < 0) throw new Error("detector block not found in plugin/auto-continue.ts")

const block = src
  .slice(start, end)
  // Strip the TypeScript-only annotations so plain JS evaluation works.
  // The annotations being stripped are matched by the patterns below.
  .replace(/: RegExp\[\]/g, "")
  .replace(/\(text: string\): boolean/g, "(text)")
  .replace(/\(ms: number\): Promise<void>/g, "(ms)")
// Expose the detector for evaluation.
const factory = new Function(`${block}\nreturn isPromissoryStall;`)
const isPromissoryStall = factory()

const cases = [
  { text: "Both files verified — closing out the task list now.", expectFire: false },
  { text: "Next: verifying the build.", expectFire: true },
  { text: "Now checking the remaining files...", expectFire: true },
  { text: "Task finished. All tests pass.", expectFire: false },
  { text: "Should I proceed with the edit?", expectFire: false },
  // The stall that actually happened in chat: a plan statement as the last
  // clause, with no tool call. Must fire.
  {
    text: "Second full review — fresh pass over code, docs, packaging, and GitHub, then fix what I find. One change from last time: if a fix needs a judgment call, I will ask you first instead of deciding silently.",
    expectFire: true,
  },
  // Same plan opening, but the turn continues past it. Must not fire.
  { text: "Next: verifying the build. Done, it passes clean.", expectFire: false },
  { text: "I will check the logs. They are clean.", expectFire: false },
  // Adversarial extras from offline tuning.
  { text: "I'll run the tests next.", expectFire: true },
  { text: "Let me read the config.", expectFire: true },
  // Known plain-text false positive, accepted: short plain explanatory
  // prose with no markdown and no result word. See the plain-text block
  // at the end of this list for the full set.
  { text: "Let me explain: the config file has three sections.", expectFire: true },
  { text: "Checking the remaining files...", expectFire: true },
  { text: "Both files verified. Now I will close out the task list.", expectFire: true },
  // "I will now summarize..." is a known false positive: the sentence is
  // itself the summary, but "will now" + verb matches the plan patterns.
  // Closing that hole needs a summary-verb exclusion, which risks missing
  // real stalls. Accepted for now; the smoke test documents it.
  { text: "I will now summarize what changed.", expectFire: true },
  { text: "Next step is to run the full test suite.", expectFire: true },
  { text: "Done. Next: the tests pass, so we are finished.", expectFire: false },
  { text: "All tests pass. Nothing further to do.", expectFire: false },
  { text: "I checked the config, and it looks right. I'll update the README to match.", expectFire: true },
  { text: "I'll update the README to match. Done, committed and pushed.", expectFire: false },
  {
    text: "Review complete. Findings: dead code removed, file list fixed. Then fix nothing further, the repo is clean.",
    expectFire: false,
  },
  // Length-bounded check: very short messages (40 words or fewer) with
  // no result wording in the last sentence fire regardless of markdown.
  // The first cases are the stalls reported in chat.
  {
    text: "Checking the running version from the plugin's own log and confirming it works end to end.",
    expectFire: true,
  },
  {
    text: "Pushing and releasing `v0.3.0`, then answering the restart question.",
    expectFire: true,
  },
  {
    text: "Researching typical step-narration lengths online, then reworking the plain-text check into a length-bounded rule that does not skip markdown outright.",
    expectFire: true,
  },
  {
    text: "Investigating the log output and tracing the detector decision path before applying any fix.",
    expectFire: true,
  },
  { text: "Looking at the files now.", expectFire: true },
  // Long completed answers never fire on the length check, markdown or not.
  {
    text: "Confirmed working. **Running version:** `0.2.0`. The log has two heartbeats from the restart, and the file hashes match the repo copy byte for byte, so the global plugin is in sync with the latest committed version and no further action is needed in this session.",
    expectFire: false,
  },
  {
    text: "## Result\n\n- Build passes\n- 20/20 smoke cases pass\n\nNo further action needed.",
    expectFire: false,
  },
  // Short plain results still do not fire: result wording suppresses.
  // A sentence whose main claim is a completed run ("The build passes.",
  // "All tests pass.") is suppressed by RESULT_SENTENCE_RE; a mid-sentence
  // "passes" inside narration is not. See the reported-stall case below.
  { text: "The build passes.", expectFire: false },
  { text: "Done.", expectFire: false },
  // Known length-check false positives, accepted: short explanatory prose
  // under the word cap with no result word. Documented so a future tuning
  // pass can revisit it with real traffic data.
  { text: "Let me explain: the config file has three sections.", expectFire: true },
  { text: "All good here, nothing else to report.", expectFire: true },
  {
    text: "The config has three sections: server, plugins, and mcp. The plugin section is where the entry lives.",
    expectFire: true,
  },
  // Overall length safeguard: a long answer never fires, even when its
  // last sentence is a plan verb. The 386-word case below is the false
  // fire reported in chat; its last sentence was gated on the user, and
  // the length alone now suppresses it.
  {
    text: "Say the word and I will push `56f657a` and cut `v0.3.1`.",
    expectFire: false,
  },
  {
    text: "Post-restart review complete. Plugin is live at `0.3.1` and working; no code fixes made this pass. Heartbeat shows version=0.3.1. Global and repo hashes match. Five consecutive fires on text-only turns, then silence. Exactly the designed cap. Builds pass. Smoke test 32/32. Code review findings: detector blocks identical, guards intact, one accepted false positive remains documented. Docs and packaging match the code. Release state: main ahead by one, latest release v0.3.0. No edits made, nothing to commit. Say the word and I will push `56f657a` and cut `v0.3.1`.",
    expectFire: false,
  },
  // The stall reported after 0.4.0: "resuming" was not in the gerund list,
  // and a mid-sentence "passes" suppressed the length branch. Both fixed.
  {
    text: "Partial result back — J1.0 passes, 0.95 and thinking fail — resuming the probe task to finish the boundary checks.",
    expectFire: true,
  },
  // Trailing narration clause after a dash/colon/comma in a long sentence.
  // The promissory branch must fire regardless of overall length (under
  // the 120-word safeguard); the result suppression must not trigger.
  {
    text: "The pattern is clear after three runs: only temperature defaults pass, anything explicit fails, and the translator is dropping the explicit values somewhere between the gateway response and the session store. Checking what's still slipping through the translator before I touch the mapping code, since the defaults path proves the pipeline itself works and the fault is isolated to the explicit branch handling.",
    expectFire: true,
  },
  {
    text: "The pattern is clear: only temperature defaults pass, anything explicit fails — checking what's still slipping through the translator.",
    expectFire: true,
  },
]

let failures = 0
for (const c of cases) {
  const fired = isPromissoryStall(c.text)
  const pass = fired === c.expectFire
  if (!pass) failures += 1
  console.log(`${pass ? "PASS" : "FAIL"}  fired=${fired} expected=${c.expectFire}  ${JSON.stringify(c.text)}`)
}

if (failures > 0) {
  console.log(`\n${failures} case(s) failed`)
  process.exit(1)
}
console.log(`\nAll ${cases.length} cases passed`)
