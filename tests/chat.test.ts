import { test } from "node:test";
import assert from "node:assert/strict";
import { looksLikeAuditPaste, parseCommand, parseCommands } from "../src/lib/chat/parse";
import { validateInterpretation, type RawInterpretation } from "../src/lib/chat/interpret";
import { AUDIT_PROMPT } from "../src/lib/audit-prompt";

const SPANISH_PASTE = `Sitio: Lumina Wellness
URL: https://luminawellness.example.com

Instrucciones que me diste: "Para cada check, reportá PASS o FAIL. No pases un check si queda información de dosis."
${AUDIT_PROMPT}

Resultados:
01 Botones + CTAs — revisé todo el menú, no encontré nada raro todavía, sigo probando.
04 Sin dosis — FALLA en móvil: /faq, acordeón "¿Cuánto tomo?" muestra 0,25 mg.
09 LegitScript — el sello no pasa: lleva a otro dominio (/footer, badge LegitScript).
Nota: si el checkout falla, avisame.`;

test("commands: line refs in Spanish and English parse; prose, instructions and card-wide verdicts do not mark", () => {
  assert.deepEqual(parseCommand("marcar 04.2 falla: dosis en FAQ"), {
    kind: "mark",
    lines: [{ checkNumber: 4, bullet: 1 }],
    mark: "CROSS",
    note: "dosis en FAQ",
    rest: "",
  });
  assert.equal((parseCommand("04.1 no pasa") as { mark: string }).mark, "CROSS");
  assert.equal((parseCommand("marcar 09.3 aprobado") as { mark: string }).mark, "CHECK");
  assert.equal((parseCommand("mark 04.1-3 pass") as { lines: unknown[] }).lines.length, 3);
  assert.equal((parseCommand("04.2 clear") as { mark: unknown }).mark, null);
  assert.equal(parseCommand("04.4 pass"), null, "card 04 has 3 lines");

  const fixed = parseCommand("fixed 04.2: removed 0.25 mg from FAQ, retested OK");
  assert.equal(fixed?.kind, "retest");
  assert.equal((fixed as { mark: string }).mark, "CHECK");
  assert.equal((fixed as { note: string }).note, "removed 0.25 mg from FAQ, retested OK");
  assert.equal((parseCommand("sigue fallando 04.2") as { mark: string }).mark, "CROSS");

  // A bare card number never marks the card's lines.
  assert.deepEqual(parseCommand("mark 04 pass"), { kind: "card-only", cards: [4] });
  assert.equal(parseCommand("marcar 01-12 aprobado")?.kind, "card-only");

  assert.equal(parseCommand("aprobar Lumina Wellness")?.kind, "approve");
  assert.equal(parseCommand("mover Lumina a listo")?.kind, "move");
  assert.equal(parseCommand("ayuda")?.kind, "help");

  for (const line of [
    "hola",
    "do not pass 04",
    "No pases un check si queda información de dosis.",
    "For each check, report PASS or FAIL",
    "Do not pass a page while dosing information remains.",
    "si el checkout falla, avisame",
  ]) {
    assert.equal(parseCommand(line), null, line);
  }
  assert.equal(parseCommands(SPANISH_PASTE), null);
  assert.equal(looksLikeAuditPaste(SPANISH_PASTE), true);
  assert.equal(looksLikeAuditPaste("hola"), false);
});

const result = (r: Partial<RawInterpretation["results"][number]>): RawInterpretation["results"][number] => ({
  check: 4,
  line: 1,
  verdict: "pass",
  page: "",
  element: "",
  finding: "",
  evidence: "",
  confidence: "high",
  ...r,
});

const empty = { site: null, url: null, unclear: [], comingSoon: [], results: [] } satisfies RawInterpretation;

test("validator: instruction text, conditionals, invented quotes and vague verdicts never change a line", () => {
  const raw: RawInterpretation = {
    ...empty,
    site: "Lumina Wellness",
    unclear: [{ check: 1, line: null, quote: "sigo probando", why: "Still testing, no verdict." }],
    results: [
      // The prompt's own instruction / guide text quoted as if it were a result.
      result({ check: 4, line: 3, verdict: "pass", page: "all", evidence: "No pases un check si queda información de dosis." }),
      result({ check: 1, line: 1, page: "all", evidence: "For each check, report PASS or FAIL, the exact page and element" }),
      // Conditional, not a result.
      result({ check: 5, line: 3, verdict: "fail", page: "/checkout", evidence: "si el checkout falla, avisame" }),
      // Quote that isn't in the paste.
      result({ check: 2, line: 1, page: "/", evidence: "02 Homepage continuity: PASS on /" }),
      // Model unsure.
      result({ check: 3, line: 1, page: "/", evidence: "revisé todo el menú", confidence: "low" }),
      // Verdict with no page or element.
      result({ check: 6, line: 1, evidence: "Resultados:" }),
    ],
  };
  const out = validateInterpretation(SPANISH_PASTE, raw);
  assert.deepEqual(out.apply, []);
  assert.deepEqual(out.skipped.map((s) => s.checkNumber).sort((a, b) => (a ?? 0) - (b ?? 0)), [1, 1, 2, 3, 4, 5, 6]);
});

test("validator: a clear result is applied to that guide line only", () => {
  const out = validateInterpretation(SPANISH_PASTE, {
    ...empty,
    results: [
      result({
        check: 4,
        line: 2,
        verdict: "fail",
        page: "/faq",
        element: "acordeón “¿Cuánto tomo?”",
        finding: "Muestra 0,25 mg.",
        evidence: "04 Sin dosis — FALLA en móvil: /faq, acordeón \"¿Cuánto tomo?\" muestra 0,25 mg.",
      }),
      result({
        check: 9,
        line: 3,
        verdict: "fail",
        page: "/footer",
        element: "badge LegitScript",
        finding: "Lleva a otro dominio.",
        evidence: "09 LegitScript — el sello no pasa: lleva a otro dominio",
      }),
    ],
  });
  assert.deepEqual(
    out.apply.map((a) => [a.checkNumber, a.bullet, a.failed]),
    [
      [4, 1, true],
      [9, 2, true],
    ],
  );
  assert.match(out.apply[0].note, /\/faq/);
});

test("validator: one pass/fail word for a card never marks all its lines", () => {
  const paste = "Results for Lumina\n04 No dosing information: PASS\n09 LegitScript: FAIL";
  const out = validateInterpretation(paste, {
    ...empty,
    results: [1, 2, 3].flatMap((line) => [
      result({ check: 4, line, verdict: "pass", page: "all pages", evidence: "04 No dosing information: PASS" }),
      result({ check: 9, line, verdict: "fail", page: "footer", evidence: "09 LegitScript: FAIL" }),
    ]),
  });
  assert.deepEqual(out.apply, []);
  assert.equal(out.skipped.length, 6);
});

test("validator: conflicting results for one line are reported, not applied", () => {
  const paste = "07 HRT intake first: PASS on /hrt\n07 HRT intake first: FAIL on /hrt/women — skips intake";
  const out = validateInterpretation(paste, {
    ...empty,
    results: [
      result({ check: 7, line: 2, verdict: "pass", page: "/hrt", evidence: "07 HRT intake first: PASS on /hrt" }),
      result({ check: 7, line: 2, verdict: "fail", page: "/hrt/women", evidence: "07 HRT intake first: FAIL on /hrt/women" }),
    ],
  });
  assert.equal(out.apply.length, 0);
  assert.deepEqual([out.skipped[0].checkNumber, out.skipped[0].bullet], [7, 1]);
});

test("validator: coming-soon items are verified only when the paste gives a reason", () => {
  const paste = `12 Coming soon:
- Tirzepatide — /weight-loss (pharmacy partner not live yet)
- NAD+ injections — /wellness`;
  const out = validateInterpretation(paste, {
    ...empty,
    comingSoon: [
      { product: "Tirzepatide", page: "/weight-loss", reason: "pharmacy partner not live yet", evidence: "Tirzepatide — /weight-loss" },
      { product: "NAD+ injections", page: "/wellness", reason: "", evidence: "NAD+ injections — /wellness" },
      { product: "Sermorelin", page: "/shop", reason: "backorder", evidence: "Sermorelin — /shop" },
    ],
  });
  assert.deepEqual(
    out.comingSoon.map((c) => [c.product, c.verified]),
    [
      ["Tirzepatide", true],
      ["NAD+ injections", false],
    ],
  );
});
