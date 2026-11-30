/**
 * Behavior check for stripInventedOpenHouse (spec: flyer-open-house-text-guard.md).
 * Run: bun scripts/check-open-house-guard.ts
 */
import { stripInventedOpenHouse } from "../src/lib/truthfulness";

let failures = 0;
function check(
  name: string,
  text: string,
  supplied: boolean,
  expectChanged: boolean,
  expectGone?: string[],
  expectKept?: string[],
) {
  const r = stripInventedOpenHouse(text, supplied);
  const problems: string[] = [];
  if (expectChanged && r.text === text) problems.push("expected a change, got none");
  if (!expectChanged && r.text !== text) problems.push("expected byte-identical, got a change");
  for (const gone of expectGone ?? []) {
    if (r.text.includes(gone)) problems.push(`still present: "${gone}"`);
  }
  for (const kept of expectKept ?? []) {
    if (!r.text.includes(kept)) problems.push(`wrongly removed: "${kept}"`);
  }
  // Idempotency: running the result through again must be a no-op.
  const r2 = stripInventedOpenHouse(r.text, supplied);
  if (r2.text !== r.text) problems.push("not idempotent on its own output");
  // Removals must be reported when text changed.
  if (r.text !== text && r.removed.length === 0) problems.push("changed without reporting removals");
  if (problems.length) {
    failures++;
    console.log(`FAIL ${name}`);
    for (const p of problems) console.log(`  - ${p}`);
    console.log(`  out: ${JSON.stringify(r.text)}`);
    console.log(`  removed: ${JSON.stringify(r.removed)}`);
  } else {
    console.log(`PASS ${name}`);
  }
}

const LIVE_DEFECT = `1. HEADLINE: Welcome Home
2. SUBHEADLINE: Charming 3-bed
5. OPEN HOUSE DATE/TIME: OPEN HOUSE: Saturday, November 22 · 1-3 PM
6. CONTACT: Call us.`;

// The live defect line, with no date supplied — must go, rest intact.
check(
  "live defect line removed",
  LIVE_DEFECT,
  false,
  true,
  ["OPEN HOUSE DATE/TIME", "Saturday, November 22", "1-3 PM"],
  ["1. HEADLINE: Welcome Home", "6. CONTACT: Call us."],
);

// Rule 4: a supplied date → untouched.
check(
  "supplied date untouched",
  "5. OPEN HOUSE DATE/TIME: OPEN HOUSE: Saturday, November 22 · 1-3 PM",
  true,
  false,
);

// Supplied time only → also untouched (either field counts as supplied).
check(
  "supplied time only untouched",
  "OPEN HOUSE: Saturday, November 22 · 1-3 PM",
  true,
  false,
);

// Rule 3: legit mention with no date stays.
check(
  "legit mention stays",
  "Join us at the open house for a tour of this lovely home.",
  false,
  false,
);

// Rule 3: a flyer titled OPEN HOUSE stays.
check("titled flyer stays", "OPEN HOUSE\n128 Maple Street, Columbia, SC\nCall (555) 555-1234.", false, false);

// Rule 2: standalone invented date line under an OPEN HOUSE label.
check(
  "standalone date under label",
  "5. OPEN HOUSE DATE/TIME:\n   Saturday, November 22 · 1-3 PM\n6. CONTACT: Call us.",
  false,
  true,
  ["Saturday, November 22"],
  ["6. CONTACT: Call us."],
);

// Prose: the scheduling sentence goes, the property sentence stays.
check(
  "sentence-level surgery keeps property sentence",
  "This charming home offers 3 bedrooms. Open house on Saturday, November 22 from 1-3 PM — come see it!",
  false,
  true,
  ["Saturday, November 22", "1-3 PM"],
  ["This charming home offers 3 bedrooms."],
);

// Hyphenated casing and lowercase.
check(
  "hyphenated lowercase open-house",
  "Open-house Sunday 2-4pm, refreshments served.",
  false,
  true,
  ["Sunday", "2-4pm"],
);

// No open-house schedule anywhere → byte-identical (idempotent baseline).
check(
  "no-op on plain text",
  "Welcome to 14 Elm. 3 beds, 2 baths. Call today!",
  false,
  false,
);

// Numeric invented date.
check(
  "numeric invented date",
  "OPEN HOUSE 11/22 — see you there!",
  false,
  true,
  ["11/22"],
);

// Weekday shorthand with period.
check("weekday shorthand", "The open house runs Sat. 10:00 AM to noon.", false, true, ["Sat", "10:00 AM"]);

// Address-with-number line after OPEN HOUSE title is NOT a date → kept.
check(
  "address line after title kept",
  "OPEN HOUSE\n214 Chestnut Street\nCharleston, SC 29401",
  false,
  false,
);

// Cross-sentence: OH in one sentence, invented schedule in the next → line goes.
check(
  "cross-sentence schedule removed",
  "Ask us about the open house. It runs Saturday at 2 PM.",
  false,
  true,
  ["Saturday at 2 PM"],
);

// An urgency line already stripped upstream is not this guard's concern; make
// sure a plain fact line with the word "time" but no OH stays.
check(
  "unrelated word time kept",
  "Now is a great time to buy — the kitchen is huge.",
  false,
  false,
);

if (failures) {
  console.log(`\n${failures} FAILING`);
  process.exit(1);
}
console.log("\nAll open-house guard checks passed.");
