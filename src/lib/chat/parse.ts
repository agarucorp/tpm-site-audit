import type { AuditStage, Mark } from "@prisma/client";
import { CHECKS } from "../checks";

/** checkNumber + 0-based bullet index. */
export type LineRef = { checkNumber: number; bullet: number };

export type Command =
  | { kind: "help" }
  | { kind: "create"; siteName: string; url: string }
  | { kind: "mark"; lines: LineRef[]; mark: Mark | null; note?: string; rest: string }
  | { kind: "retest"; lines: LineRef[]; mark: Mark; note?: string; rest: string }
  | { kind: "card-only"; cards: number[] }
  | { kind: "move"; target: AuditStage; rest: string }
  | { kind: "approve"; rest: string; comment?: string };

/** Lowercase, strip accents and collapse whitespace so Spanish and English input compare the same way. */
export function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const STAGE_ALIASES: [RegExp, AuditStage][] = [
  [/^(in\s*|en\s*)?(audit|auditoria)/, "IN_AUDIT"],
  [/^(fix|retest|re-test|arreglar|corregir|correccion)/, "FIX_RETEST"],
  [/^(ready|listo|lista|bree)/, "READY_FOR_BREE"],
  [/^(approved?|aprobad[oa]|done|hecho|archive|archivo)/, "APPROVED"],
];

function parseStage(s: string): AuditStage | null {
  const t = s.trim().replace(/^["“'«]|["”'»]$/g, "");
  for (const [re, stage] of STAGE_ALIASES) if (re.test(t)) return stage;
  return null;
}

// "04.2", "4.2", "04.1-3", separated by commas, spaces, "and", "y".
const REF = "\\d{1,2}\\.\\d(?:\\s*-\\s*\\d)?";
const REFS = `${REF}(?:\\s*(?:,|&|\\band\\b|\\by\\b|\\s)\\s*${REF})*`;

function parseRefs(s: string): LineRef[] | null {
  const out: LineRef[] = [];
  for (const m of s.matchAll(/(\d{1,2})\.(\d)(?:\s*-\s*(\d))?/g)) {
    const checkNumber = Number(m[1]);
    const def = CHECKS.find((c) => c.number === checkNumber);
    if (!def) return null;
    const from = Number(m[2]);
    const to = m[3] ? Number(m[3]) : from;
    if (from < 1 || to < from || to > def.rules.length) return null;
    for (let b = from; b <= to; b++) out.push({ checkNumber, bullet: b - 1 });
  }
  return out.length ? out : null;
}

const FAIL_WORDS = "no pasa|no paso|fail(?:ed)?|falla|fallo|fallad[oa]|fallid[oa]|reprobad[oa]|desaprobad[oa]|cross|x|✗";
const PASS_WORDS = "pass(?:ed)?|ok|done|aprobad[oa]|pasa|paso|hecho|check|✓";
const CLEAR_WORDS = "clear|unmark|pending|pendiente|borrar|desmarcar";
const VERDICT = `${FAIL_WORDS}|${PASS_WORDS}|${CLEAR_WORDS}`;

function verdictMark(word: string): Mark | null | undefined {
  if (new RegExp(`^(?:${FAIL_WORDS})$`).test(word)) return "CROSS";
  if (new RegExp(`^(?:${PASS_WORDS})$`).test(word)) return "CHECK";
  if (new RegExp(`^(?:${CLEAR_WORDS})$`).test(word)) return null;
  return undefined;
}

function splitNote(tail: string): { note?: string; rest: string } {
  const m = tail.match(/\s*[:\u2014]\s*(.+)$|\s+-\s+(.+)$/);
  if (!m) return { rest: tail.trim() };
  return { note: (m[1] ?? m[2]).trim(), rest: tail.slice(0, m.index).trim() };
}

/**
 * Parses one explicit command line. Only whole-line matches count, so text that merely
 * contains "pass" or "fail" is never treated as a command. Marks always name a guide line
 * (04.2); a bare card number is refused so one word never marks a whole card.
 */
export function parseCommand(input: string): Command | null {
  const raw = input.trim().replace(/\s+/g, " ");
  const text = fold(raw);
  if (/^(help|ayuda|\?|commands|comandos)$/.test(text)) return { kind: "help" };

  const create = raw.match(
    /^(?:create|new|add|crear|crea|nueva|nuevo|agregar|agrega|añadir)\s+(?:an?\s+|una?\s+)?(?:new\s+|nueva\s+)?(?:client|audit|site|project|cliente|auditor[ií]a|sitio|proyecto)\s*:?\s+(.+)$/i,
  );
  if (create) {
    let rest = create[1];
    const url = rest.match(/(?:url\s*[:=]?\s*)?((?:https?:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?)/i);
    if (url) rest = rest.replace(url[0], " ");
    const siteName = rest
      .replace(/\b(?:client|cliente|site|sitio|name|nombre|url)\s*[:=]/gi, " ")
      .replace(/[,;"“”]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return { kind: "create", siteName, url: url?.[1] ?? "" };
  }

  const retest = text.match(
    new RegExp(`^(fixed|arreglad[oa]|corregid[oa]|retest(?:ed)? ok|retest pass|still failing|sigue fallando|retest fail(?:ed)?)\\s+(?:lines?\\s+|lineas?\\s+)?(${REFS})\\b(.*)$`),
  );
  if (retest) {
    const lines = parseRefs(retest[2]);
    const failing = /^(still|sigue|retest fail)/.test(retest[1]);
    if (lines) {
      const { note, rest } = splitNote(raw.slice(raw.length - retest[3].length));
      return { kind: "retest", lines, mark: failing ? "CROSS" : "CHECK", note, rest };
    }
  }

  const mark = text.match(
    new RegExp(`^(?:mark|set|marcar|marca|marque|poner|pon)?\\s*(?:lines?\\s+|lineas?\\s+)?(${REFS})\\s+(?:as\\s+|to\\s+|como\\s+|en\\s+)?(${VERDICT})(?=\\s|:|$|,)(.*)$`),
  );
  if (mark) {
    const lines = parseRefs(mark[1]);
    const value = verdictMark(mark[2]);
    if (lines && value !== undefined) {
      const { note, rest } = splitNote(raw.slice(raw.length - mark[3].length));
      return { kind: "mark", lines, mark: value, note, rest };
    }
  }

  const cardOnly = text.match(
    new RegExp(`^(?:mark|set|marcar|marca)?\\s*(?:checks?\\s+|cards?\\s+)?#?((?:all|todos|\\d{1,2})(?:\\s*(?:,|-|\\band\\b|\\by\\b|\\s)\\s*\\d{1,2})*)\\s+(?:as\\s+|como\\s+)?(?:${VERDICT})\\b`),
  );
  if (cardOnly) {
    const nums = [...cardOnly[1].matchAll(/\d{1,2}/g)].map((m) => Number(m[0])).filter((n) => n >= 1 && n <= 12);
    return { kind: "card-only", cards: nums.length ? nums : [] };
  }

  const move = raw.match(/^(?:move|mover|mueve|pasar|pasa)\s+(?:(?:the\s+)?card\s+|(?:la\s+)?tarjeta\s+)?(.*?)\s*(?:\bto\b|\ba\b|->|→)\s+(.+)$/i);
  if (move && !/^\d/.test(move[1])) {
    const target = parseStage(fold(move[2]));
    if (target) return { kind: "move", target, rest: move[1] };
  }

  const approve =
    raw.match(/^(?:approve|aprobar|aprueba|aprobá)\b\s*(.*?)(?:\s*[:\u2014-]\s+(.+))?$/i) ??
    raw.match(/^(?:mark|marcar|marca)\s+(.+?)\s+(?:as\s+|como\s+)?(?:done|approved|hecho|aprobad[oa])(?:\s*[:\u2014-]\s+(.+))?$/i);
  if (approve && !/^\s*\d/.test(approve[1] ?? "")) {
    return { kind: "approve", rest: approve[1] ?? "", comment: approve[2] };
  }

  return null;
}

/** Splits a message into command lines; returns null unless every line is a command. */
export function parseCommands(text: string): Command[] | null {
  const lines = text
    .split(/\n|;/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length || lines.length > 12) return null;
  const cmds = lines.map(parseCommand);
  return cmds.every((c): c is Command => c !== null) ? cmds : null;
}

/**
 * True when a message should go to the paste interpreter rather than be rejected as
 * an unknown command. This only routes the message; it never changes a line.
 */
export function looksLikeAuditPaste(text: string): boolean {
  const lines = text.split("\n").filter((l) => l.trim());
  if (lines.length >= 2) return true;
  if (text.length > 160) return true;
  return /(?:^|\D)(0[1-9]|1[0-2])(?:\D|$)/.test(text);
}

export function siteHints(text: string): { site?: string; url?: string } {
  const out: { site?: string; url?: string } = {};
  for (const line of text.replace(/\r/g, "").split("\n").slice(0, 15)) {
    const site = line.match(/^\s*[*_#>\s]*(?:site(?:\s*name)?|sitio|client|cliente)\s*[*_]*\s*[:\-]\s*(.+)$/i);
    if (site && !out.site) out.site = site[1].replace(/[*_`]/g, "").trim();
    const url = line.match(/^\s*[*_#>\s]*url\s*[*_]*\s*[:\-]\s*(\S+)/i);
    if (url && !out.url) out.url = url[1].replace(/[*_`]/g, "").trim();
  }
  return out;
}

export const HELP_TEXT = `Paste the full audit result (English or Spanish). I read all of it, then mark only the guide lines it clearly reports (verdict + quote + page or element) and list everything I left alone.

Commands name a guide line: card.line, e.g. 04.2 = card 04, second line.
• 04.2 fail: dosing in FAQ image on /faq   ·   marcar 04.2 falla: dosis en /faq
• 01.1-3 pass   ·   04.1, 04.3 ok   ·   04.2 clear
• fixed 04.2: image replaced, retested OK   ·   arreglado 04.2: …   ·   still failing 04.2
• create audit Acme https://acme.com   ·   crear auditoría Acme https://acme.com
• move Acme to ready for Bree (resubmit)   ·   mover Acme a listo
• approve Acme: looks good   ·   aprobar Acme
Add the client name to target another audit; otherwise the open audit is used.`;
