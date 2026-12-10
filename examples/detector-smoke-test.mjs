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
