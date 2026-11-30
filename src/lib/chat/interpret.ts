import { AUDIT_PROMPT } from "../audit-prompt";
import { CHECKS } from "../checks";

/** Shape the model must return. Every field is required so the JSON schema can be strict. */
export type RawInterpretation = {
  site: string | null;
  url: string | null;
  results: {
    check: number;
    line: number;
    verdict: "pass" | "fail";
    page: string;
    element: string;
    finding: string;
    evidence: string;
    confidence: "high" | "low";
  }[];
  unclear: { check: number | null; line: number | null; quote: string; why: string }[];
  comingSoon: { product: string; page: string; reason: string; evidence: string }[];
};

export type LineDecision = {
  checkNumber: number;
  bullet: number;
  failed: boolean;
  note: string;
  evidence: string;
};

export type Skipped = { checkNumber: number | null; bullet: number | null; why: string; quote?: string };

export type ComingSoonDecision = { product: string; page: string; reason: string; verified: boolean };

export type Interpretation = {
  site?: string;
  url?: string;
  apply: LineDecision[];
  skipped: Skipped[];
  comingSoon: ComingSoonDecision[];
};

export const INTERPRETATION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["site", "url", "results", "unclear", "comingSoon"],
  properties: {
    site: { type: ["string", "null"] },
    url: { type: ["string", "null"] },
    results: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["check", "line", "verdict", "page", "element", "finding", "evidence", "confidence"],
        properties: {
          check: { type: "integer" },
          line: { type: "integer" },
          verdict: { type: "string", enum: ["pass", "fail"] },
          page: { type: "string" },
          element: { type: "string" },
          finding: { type: "string" },
          evidence: { type: "string" },
          confidence: { type: "string", enum: ["high", "low"] },
        },
      },
    },
    unclear: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["check", "line", "quote", "why"],
        properties: {
          check: { type: ["integer", "null"] },
          line: { type: ["integer", "null"] },
          quote: { type: "string" },
          why: { type: "string" },
        },
      },
    },
    comingSoon: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["product", "page", "reason", "evidence"],
        properties: {
          product: { type: "string" },
          page: { type: "string" },
          reason: { type: "string" },
          evidence: { type: "string" },
        },
      },
    },
  },
} as const;

export function systemPrompt(): string {
  const lines = CHECKS.map(
    (c) => `${c.code} ${c.title}\n${c.rules.map((r, i) => `  ${c.code}.${i + 1} ${r}`).join("\n")}`,
  ).join("\n");
  return `You read website audit reports pasted by a Technical PM and map them onto the lines of an audit guide. The report may be in English or Spanish, in any layout (prose, lists, Markdown tables).

The guide has 12 cards; each card has numbered lines (card.line):
${lines}

Read the WHOLE paste before answering. Then decide, line by line, whether the paste contains a clear RESULT for that guide line.

A result counts only when the text states a verdict about the audited site that addresses THAT line's requirement AND names the page or element. Verdicts can be PASS/FAIL, ✅/❌, "aprobado", "pasa", "ok", "falla", "no pasa", "falló", "reprobado", "works", "broken", etc. Judge the meaning, not the words.

Rules:
- Never mark every line of a card from one overall word ("04: PASS", "Card 3 ok"). A card-level verdict without line-specific detail goes to "unclear".
- One finding may support several lines only when it explicitly covers each of them.
- Do NOT report a result for instructions, the audit prompt itself, a checklist or template ("For each check, report PASS or FAIL", "Do not pass a page while…", "No marques…"); negated, hypothetical or conditional text ("would fail if…", "should not pass", "si falla…"); verdicts with no page or element; text where the line it belongs to is ambiguous; or results contradicted elsewhere in the paste.
- Put those in "unclear" (check and line if known, a short verbatim quote, and why). When in doubt, use "unclear".

For each result:
- check: card number (1-12); line: line number within the card (1-based).
- verdict: "pass" or "fail".
- page and element: as written in the paste (empty string if not given).
- finding: one short sentence of what's wrong (or what was verified), in the paste's language.
- evidence: a VERBATIM quote (exact characters, max ~200 chars) of the text stating the verdict.
- confidence: "high" only if you are sure; otherwise "low".

comingSoon: every product the paste lists as "coming soon"/"próximamente"/unavailable, with its page. "reason" must be the reason the paste gives for the label (empty string if none; never invent one). evidence: verbatim quote.

site / url: the audited site's name and URL if the paste states them, else null.`;
}

function normalizeText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[*_`#>|“”"'’‘]/g, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const INSTRUCTION_TEXT = normalizeText(
  [AUDIT_PROMPT, ...CHECKS.flatMap((c) => [c.title, ...c.rules])].join("\n"),
);

const INSTRUCTION_START =
  /^(?:for each|para cada|do not|don't|dont|never|no (?:marques|marcar|pases|apruebes|aprobar|cambies|cambiar)|nunca|report|reporta|return|devolve|devuelve|indica|marca (?:pass|fail)|mark (?:pass|fail))\b/;
const CONDITIONAL =
  /\b(?:unless|a menos que|salvo que|would (?:pass|fail)|should (?:not )?(?:pass|fail)|deberia (?:pasar|fallar)|no deberia)\b|(?:^|[\s,.;])(?:if|si|when|cuando)\s[^.;]{0,60}?\b(?:pass(?:es)?|fail(?:s)?|falla|pasa)\b/;

function quote(s: string, max = 140): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

// What's left of a quote once the card number/title and verdict words are removed.
function substance(evidence: string, checkNumber: number): string {
  const def = CHECKS.find((c) => c.number === checkNumber);
  let t = normalizeText(evidence);
  if (def) for (const w of normalizeText(`${def.title} ${def.shortTitle}`).split(" ")) if (w.length > 2) t = t.replaceAll(w, " ");
  return t
    .replace(/\b(?:0?\d|1[0-2])(?:\.\d)?\b/g, " ")
    .replace(/\b(?:pass(?:ed)?|fail(?:ed)?|ok|aprobad[oa]|pasa|paso|falla|fallo|no|result(?:ado)?|check|card)\b/g, " ")
    .replace(/[^a-z0-9/]+/g, " ")
    .trim();
}

/**
 * Deterministic guard over the model's answer. A line changes only when the model is
 * confident, quotes the paste verbatim, the quote isn't the audit instructions or a
 * conditional, a page or element is named, and no other result contradicts it. One bare
 * verdict can't mark a whole card. Everything else is reported, not applied.
 */
export function validateInterpretation(paste: string, raw: RawInterpretation): Interpretation {
  const body = normalizeText(paste);
  const skipped: Skipped[] = [];
  const candidates: LineDecision[] = [];
  const validLine = (c: unknown, l: unknown) => {
    const def = CHECKS.find((d) => d.number === c);
    return def && Number.isInteger(l) && (l as number) >= 1 && (l as number) <= def.rules.length ? def : null;
  };

  for (const u of raw.unclear ?? []) {
    const ok = validLine(u.check, u.line);
    const cardOk = CHECKS.some((d) => d.number === u.check);
    skipped.push({
      checkNumber: cardOk ? (u.check as number) : null,
      bullet: ok ? (u.line as number) - 1 : null,
      why: u.why || "Not clearly a result.",
      quote: u.quote ? quote(u.quote) : undefined,
    });
  }

  for (const r of raw.results ?? []) {
    if (!validLine(r.check, r.line)) continue;
    const checkNumber = r.check;
    const bullet = r.line - 1;
    const ev = normalizeText(r.evidence ?? "");
    const q = quote(r.evidence ?? "");
    const skip = (why: string) => skipped.push({ checkNumber, bullet, why, quote: q || undefined });

    if (r.confidence !== "high") {
      skip("Not clearly a result for this line.");
      continue;
    }
    if (r.verdict !== "pass" && r.verdict !== "fail") {
      skip("No verdict stated.");
      continue;
    }
    if (ev.length < 6 || !body.includes(ev)) {
      skip("The quoted result isn't in the paste.");
      continue;
    }
    if (INSTRUCTION_TEXT.includes(ev)) {
      skip("That's the audit instructions, not a result.");
      continue;
    }
    if (INSTRUCTION_START.test(ev) || CONDITIONAL.test(ev)) {
      skip("Reads as an instruction or a condition, not a result.");
      continue;
    }
    if (!(r.page ?? "").trim() && !(r.element ?? "").trim()) {
      skip("No page or element given for the verdict.");
      continue;
    }
    const where = [r.page, r.element].map((x) => (x ?? "").trim()).filter(Boolean).join(" — ");
    candidates.push({
      checkNumber,
      bullet,
      failed: r.verdict === "fail",
      note: [where, (r.finding ?? "").trim()].filter(Boolean).join(": "),
      evidence: q,
    });
  }

  // One bare verdict quoted for several lines of a card ("04: PASS") doesn't say which lines.
  const byQuote = new Map<string, LineDecision[]>();
  for (const c of candidates) {
    const k = `${c.checkNumber}|${normalizeText(c.evidence)}`;
    byQuote.set(k, [...(byQuote.get(k) ?? []), c]);
  }
  const bare = new Set<LineDecision>();
  for (const group of byQuote.values()) {
    if (group.length > 1 && substance(group[0].evidence, group[0].checkNumber).length < 25) group.forEach((g) => bare.add(g));
  }

  const apply: LineDecision[] = [];
  for (const c of candidates) {
    if (bare.has(c)) {
      skipped.push({ checkNumber: c.checkNumber, bullet: c.bullet, why: "One card-level verdict doesn't say which line it covers.", quote: c.evidence });
      continue;
    }
    const same = candidates.filter((x) => x.checkNumber === c.checkNumber && x.bullet === c.bullet && !bare.has(x));
    if (same[0] !== c) continue;
    if (same.every((x) => x.failed === c.failed)) {
      apply.push({ ...c, note: [...new Set(same.map((x) => x.note).filter(Boolean))].join("\n") });
    } else {
      skipped.push({ checkNumber: c.checkNumber, bullet: c.bullet, why: "The paste gives conflicting results for this line.", quote: c.evidence });
    }
  }

  const comingSoon: ComingSoonDecision[] = [];
  for (const item of raw.comingSoon ?? []) {
    const product = (item.product ?? "").trim();
    if (!product) continue;
    const ev = normalizeText(item.evidence ?? "");
    if (ev.length < 3 || !body.includes(ev) || INSTRUCTION_TEXT.includes(ev)) continue;
    const reason = (item.reason ?? "").trim();
    const reasonInPaste = reason && body.includes(normalizeText(reason));
    const genericReason = /^(coming soon|proximamente|unavailable|no disponible)\.?$/i.test(normalizeText(reason));
    const verified = !!reasonInPaste && !genericReason;
    comingSoon.push({ product, page: (item.page ?? "").trim(), reason: verified ? reason : "", verified });
  }

  apply.sort((a, b) => a.checkNumber - b.checkNumber || a.bullet - b.bullet);
  return {
    site: raw.site?.trim() || undefined,
    url: raw.url?.trim() || undefined,
    apply,
    skipped,
    comingSoon,
  };
}
