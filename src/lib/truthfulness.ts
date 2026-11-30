/**
 * Truthful-content enforcement — deterministic post-processing for generated
 * marketing copy (spec: /home/team/shared/specs/generated-content-truthfulness.md).
 *
 * The prompts now tell the model not to invent property facts, not to add
 * urgency language, and to keep social output plain text — prompted rules alone
 * are the same guarantee class as the hashtag cap and the bracketed-placeholder
 * guard (both of which needed a deterministic half after prompting failed
 * live). This module is that deterministic half:
 *
 *   1. stripUrgencySentences — urgency/scarcity lines are banned outright, so
 *      any sentence carrying one is removed before it reaches the textarea;
 *   2. stripMarkdown — social posts must paste into Instagram/Facebook as
 *      plain text (raw `**INSTAGRAM:**` and `---` used to ship literally);
 *   3. ensureEmailOptOut — every email campaign ends with a plain-language
 *      opt-out line and a labelled postal-address slot (CAN-SPAM, inside the
 *      federal scope the product publicly promises). The address is never
 *      invented: a supplied agent address is used verbatim, otherwise the
 *      labelled slot stays for the agent to fill.
 *
 * All functions are pure text-in/text-out and safe to run on every candidate
 * (model, mock, and refined output alike).
 */

import {
  FAIR_HOUSING_URGENCY_SOURCE,
  scanFairHousing,
  type FairHousingHit,
} from "./fair-housing";

/**
 * Remove every sentence (and therefore every bullet line) that carries a
 * manufactured-urgency/scarcity phrase. Line-aware like
 * stripBracketPlaceholders: original blank lines are preserved, a line left
 * empty by the removal disappears, and text without any urgency phrase is
 * returned byte-identical.
 */
export function stripUrgencySentences(text: string): string {
  if (!text) return text;
  const urgencyRe = new RegExp(FAIR_HOUSING_URGENCY_SOURCE, "i");
  const lines = text.split("\n");
  const kept: string[] = [];
  for (const line of lines) {
    if (!urgencyRe.test(line)) {
      kept.push(line);
      continue;
    }
    // Split the line into sentences, drop the ones carrying the phrase,
    // rejoin the survivors. The sentence splitter needs no lookbehind: it
    // matches "text + optional terminal punctuation + trailing space".
    const sentences = line.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) ?? [line];
    const survived = sentences.filter((s) => !urgencyRe.test(s));
    const rejoined = survived
      .join(" ")
      .replace(/ {2,}/g, " ")
      .replace(/[ \t]+$/, "");
    if (rejoined.trim() === "") continue; // the whole line was urgency — drop it
    kept.push(rejoined);
  }
  return kept.join("\n");
}

/**
 * Fair-housing hits (urgency and any other risk pattern) present in `text`.
 * Used to build the "your copy was changed" notice so the agent sees what the
 * guardrail removed, not just that something happened.
 */
export function urgencyHits(text: string): FairHousingHit[] {
  return scanFairHousing(text).hits.filter((h) => h.category === "manufactured-urgency");
}

/**
 * Strip markdown decoration from generated text so it pastes cleanly into
 * social platforms: bold/italic/code emphasis markers, heading markers and
 * horizontal rules go; words, hashtags, mentions and URLs stay.
 */
export function stripMarkdown(text: string): string {
  if (!text || !/[*#`~-]/.test(text)) return text;
  const lines = text.split("\n");
  const out: string[] = [];
  let changed = false;
  for (const line of lines) {
    let s = line;
    // Horizontal rule (---, ***, ___) — becomes an empty line, dropped below.
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(s)) {
      changed = true;
      continue;
    }
    // Heading markers ("## Heading") — keep the words, drop the hashes.
    const heading = s.replace(/^(\s{0,3})#{1,6}\s+/, "$1");
    if (heading !== s) { changed = true; s = heading; }
    // Bold/italic emphasis ("**word**", "*word*") — keep the word.
    const bold = s.replace(/\*\*([^*\n]+)\*\*/g, "$1");
    if (bold !== s) { changed = true; s = bold; }
    const ital = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,!?;:])/, "$1$2");
    if (ital !== s) { changed = true; s = ital; }
    // Inline code ("`code`") — keep the word.
    const code = s.replace(/`([^`\n]+)`/g, "$1");
    if (code !== s) { changed = true; s = code; }
    out.push(s);
  }
  if (!changed) return text;
  // Collapse blank runs an hr left behind (max one blank line survives).
  const collapsed: string[] = [];
  for (const line of out) {
    const last = collapsed[collapsed.length - 1];
    if (line.trim() === "" && (last === undefined || last.trim() === "")) continue;
    collapsed.push(line);
  }
  return collapsed.join("\n").replace(/\n{3,}/g, "\n\n");
}

const EMAIL_OPTOUT_SENTINEL = /rather\s+not\s+receive|no\s+longer\s+wish|unsubscribe|take\s+you\s+off\s+my\s+list|don'?t\s+wish\s+to\s+receive/i;
const EMAIL_ADDRESS_SLOT_SENTINEL = /postal\s+address|physical\s+address|mailing\s+address/i;

/**
 * The CAN-SPAM footer. `agentAddress` (when the agent supplied one) is used
 * verbatim; otherwise the line stays a labelled slot the agent fills in —
 * the address is never invented and no fake unsubscribe URL is emitted (a
 * reply reaches the agent's own inbox, so "reply and I'll take you off my
 * list" is literally true of every sending path).
 */
export function emailOptOutFooter(agentAddress?: string): string {
  const addressLine = agentAddress?.trim()
    ? `Postal address: ${agentAddress.trim()}`
    : "Postal address (required by law — add your business address here before sending):";
  return [
    "----------------------------------------------",
    "You're receiving this email from me about new listings. If you'd rather not receive these emails, just reply to this one and I'll take you off my list.",
    addressLine,
  ].join("\n");
}

/**
 * Guarantee that an email campaign ends with the opt-out line and the
 * postal-address slot. Idempotent: an existing opt-out sentence and/or
 * address line are left untouched, only what is missing is appended.
 */
export function ensureEmailOptOut(text: string, agentAddress?: string): string {
  if (!text) return text;
  const hasOptOut = EMAIL_OPTOUT_SENTINEL.test(text);
  const hasAddress = EMAIL_ADDRESS_SLOT_SENTINEL.test(text);
  if (hasOptOut && hasAddress) return text;
  if (!hasOptOut && !hasAddress) return `${text.trimEnd()}\n\n${emailOptOutFooter(agentAddress)}`;
  // One of the two exists — append only what's missing so the model's own
  // wording (if compliant) survives.
  if (!hasOptOut) {
    return `${text.trimEnd()}\n\nYou're receiving this email from me about new listings. If you'd rather not receive these emails, just reply to this one and I'll take you off my list.`;
  }
  const addressLine = agentAddress?.trim()
    ? `Postal address: ${agentAddress.trim()}`
    : "Postal address (required by law — add your business address here before sending):";
  return `${text.trimEnd()}\n\n${addressLine}`;
}

// ---------------------------------------------------------------------------
// Open-house invention guard (spec: flyer-open-house-text-guard.md).
//
// Live defect (2026-11-29): with NO open-house date or time supplied, the
// generated flyer text came back containing
//   `5. OPEN HOUSE DATE/TIME: OPEN HOUSE: Saturday, November 22 · 1-3 PM`
// — a publishable schedule for an event that does not exist. The prompt
// already forbids it (prompts.ts: "when they were NOT provided, omit this
// line entirely") and the model ignores that instruction — the same failure
// class as the urgency and markdown defects, which is why those needed a
// deterministic pass. This is that pass for the open-house schedule.
//
// It runs ONLY when the agent supplied neither a date nor a time: a supplied
// schedule is the agent's own claim and is never touched. When nothing was
// supplied, ANY open-house scheduling in the draft is invented, so:
//   1. a line that mentions an open house and carries a calendar date, a
//      clock time, a weekday, or the words "date"/"time" is removed;
//   2. a standalone invented date/time line that follows an "OPEN HOUSE"
//      label (including the numbered-list shape above) is removed;
//   3. a legitimate mention with no schedule ("Join us at the open house")
//      and a flyer simply TITLED "OPEN HOUSE" are left alone;
//   4. text without any open-house scheduling is returned byte-identical.
// The removed lines are returned so the caller can tell the agent a date was
// dropped because none was supplied — never silently.
// ---------------------------------------------------------------------------

/** "open house" in any casing, hyphenated or not. */
const OPEN_HOUSE_RE = /open[\s-]*house/i;

/** A weekday: full name or common abbreviation ("Saturday", "Sat.", "Thurs"). */
const WEEKDAY_RE =
  /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)\b\.?/i;

/** A calendar month-name date: "November 22", "Nov 22nd", "22 November". */
const MONTH_DAY_RE =
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2}(?:st|nd|rd|th)?\b|\b\d{1,2}(?:st|nd|rd|th)?\.?\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?/i;

/** A numeric calendar date: "11/22", "11/22/2026", "2026-11-22". */
const NUMERIC_DATE_RE = /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b|\b20\d{2}-\d{1,2}-\d{1,2}\b/;

/** A clock time: "1-3 PM", "1:00 PM", "5pm", "10 am", "14:00". */
const CLOCK_TIME_RE =
  /\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\b|\b\d{1,2}:\d{2}\b/i;

/** The literal scheduling words "date"/"time" (e.g. an "OPEN HOUSE DATE/TIME:" label). */
const DATE_TIME_WORD_RE = /\b(?:date|time)\b/i;

/** Any calendar/clock signal — what makes a line an invented SCHEDULE. */
function hasDateTimeSignal(line: string): boolean {
  return (
    WEEKDAY_RE.test(line) ||
    MONTH_DAY_RE.test(line) ||
    NUMERIC_DATE_RE.test(line) ||
    CLOCK_TIME_RE.test(line)
  );
}

/** Numbered/bulleted list prefix ("5. ", "a) ", "• "). */
const LIST_MARKER_RE = /^\s*(?:\d{1,2}\s*[.)]|[a-zA-Z][.)]|[-•*+])\s+/;

/** A line that mentions an open house AND carries a schedule signal or the
 *  words "date"/"time" (spec rule 1) — asserted scheduling, invented. */
function lineAssertsOpenHouseSchedule(line: string): boolean {
  if (!OPEN_HOUSE_RE.test(line)) return false;
  return hasDateTimeSignal(line) || DATE_TIME_WORD_RE.test(line);
}

/** A line with a date/time signal but NO open-house mention — the standalone
 *  invented schedule that rule 2 removes when it follows an OPEN HOUSE label. */
function isBareDateTimeLine(line: string): boolean {
  return !OPEN_HOUSE_RE.test(line) && hasDateTimeSignal(line);
}

/** An OPEN HOUSE label line: the heading a standalone schedule is hung under.
 *  Matches "OPEN HOUSE DATE/TIME:", "OPEN HOUSE:" and a bare "OPEN HOUSE"
 *  title, but never prose like "Join us at the open house". */
function isOpenHouseLabelLine(line: string): boolean {
  const bare = line.replace(LIST_MARKER_RE, "").trim();
  if (!OPEN_HOUSE_RE.test(bare)) return false;
  if (DATE_TIME_WORD_RE.test(bare)) return true;
  if (/:\s*$/.test(bare)) return true;
  return /^(?:open[\s-]*house\b)[\s!,.:;-]*$/i.test(bare);
}

export interface OpenHouseGuardResult {
  /** The cleaned text (byte-identical to the input when nothing was removed). */
  text: string;
  /** The removed lines, trimmed — what the notice tells the agent about. */
  removed: string[];
}

/**
 * Remove invented open-house scheduling from generated text.
 * `openHouseSupplied` is true when the agent entered a date or a time — the
 * guard then does nothing at all (spec rule 4: the schedule is the agent's own
 * claim). Idempotent: text without an open-house schedule comes back
 * byte-identical, and re-running on already-cleaned text is a no-op.
 */
export function stripInventedOpenHouse(
  text: string,
  openHouseSupplied: boolean,
): OpenHouseGuardResult {
  if (!text || openHouseSupplied) return { text, removed: [] };
  const lines = text.split("\n");
  const kept: string[] = [];
  const removed: string[] = [];
  let changed = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Rule 1: an open-house mention carrying a schedule (or the words
    // "date"/"time"). For prose, keep the property sentences and drop only the
    // scheduling sentence; for list items and entangled lines, drop the whole
    // line — a lone "5." marker or a surviving "22 from 1-3 PM" fragment is
    // worse than the lost sentence.
    if (lineAssertsOpenHouseSchedule(line)) {
      if (!LIST_MARKER_RE.test(line)) {
        const sentences = line.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) ?? [line];
        const survived = sentences.filter(
          (s) => !(OPEN_HOUSE_RE.test(s) && (hasDateTimeSignal(s) || DATE_TIME_WORD_RE.test(s))),
        );
        const rejoined = survived
          .join(" ")
          .replace(/ {2,}/g, " ")
          .replace(/[ \t]+$/, "");
        // Whole line was scheduling, the remainder still carries a date/time
        // fragment the surgery split mid-token, or an open-house mention
        // survived while the schedule sat in a different sentence — drop it
        // all (the LINE is what rule 1 defines as invented).
        if (
          rejoined.trim() === "" ||
          hasDateTimeSignal(rejoined) ||
          OPEN_HOUSE_RE.test(rejoined)
        ) {
          removed.push(line.trim());
          changed = true;
          continue;
        }
        if (rejoined !== line) {
          removed.push(line.trim());
          changed = true;
          kept.push(rejoined);
          continue;
        }
      } else {
        removed.push(line.trim());
        changed = true;
        continue;
      }
    }

    // Rule 2: a standalone date/time line hanging under an OPEN HOUSE label
    // (the label itself is gone above only when it carried date/time words —
    // the context check uses the ORIGINAL previous line).
    if (i > 0 && isBareDateTimeLine(line) && isOpenHouseLabelLine(lines[i - 1])) {
      removed.push(line.trim());
      changed = true;
      continue;
    }

    kept.push(line);
  }

  if (!changed) return { text, removed: [] };
  return { text: kept.join("\n"), removed };
}
