import type { AuditStage, Mark } from "@prisma/client";
import { BULLET_COUNT, CHECKS } from "./checks";

export const STAGES: { id: AuditStage; label: string; hint: string }[] = [
  { id: "IN_AUDIT", label: "In audit", hint: "Stage 1 · first pass on every guide line" },
  { id: "FIX_RETEST", label: "Fix & retest", hint: "Stage 2 · fixing and retesting failed lines" },
  { id: "READY_FOR_BREE", label: "Ready for Bree", hint: "Stage 3 · every line resolved, awaiting sign-off" },
  { id: "APPROVED", label: "Approved", hint: "Signed off by Bree" },
];

export const STAGE_LABEL: Record<AuditStage, string> = Object.fromEntries(
  STAGES.map((s) => [s.id, s.label]),
) as Record<AuditStage, string>;

export type MarkLike = { checkNumber: number; bullet: number; firstPass: Mark | null; retest: Mark | null };
type ComingSoonLike = { reason: string; verified: boolean };

/**
 * open      not marked yet
 * passed    ✓ in stage 1
 * failed    ✗ in stage 1 (or retest still failing), waiting for a fix
 * fixed     ✗ in stage 1, ✓ after the stage-2 retest
 * reopened  ✓ in stage 1, sent back (✗) in stage 2
 */
export type LineState = "open" | "passed" | "failed" | "fixed" | "reopened";

export function lineState(m?: Pick<MarkLike, "firstPass" | "retest"> | null): LineState {
  if (!m?.firstPass) return "open";
  if (m.retest === "CROSS") return m.firstPass === "CHECK" ? "reopened" : "failed";
  if (m.retest === "CHECK") return "fixed";
  return m.firstPass === "CHECK" ? "passed" : "failed";
}

export const isResolved = (s: LineState) => s === "passed" || s === "fixed";
export const needsFix = (s: LineState) => s === "failed" || s === "reopened";

export const LINE_LABEL: Record<LineState, string> = {
  open: "Not checked",
  passed: "Done",
  failed: "Failed",
  fixed: "Fixed",
  reopened: "Reopened",
};

export type CardState = "not_started" | "in_progress" | "pending_fix" | "fixed" | "done";

export const CARD_LABEL: Record<CardState, string> = {
  not_started: "Not started",
  in_progress: "In progress",
  pending_fix: "Pending fix",
  fixed: "Fixed + retested",
  done: "Done",
};

export function markFor<T extends MarkLike>(marks: T[], checkNumber: number, bullet: number): T | undefined {
  return marks.find((m) => m.checkNumber === checkNumber && m.bullet === bullet);
}

export function cardLines<T extends MarkLike>(marks: T[], checkNumber: number) {
  const def = CHECKS.find((c) => c.number === checkNumber)!;
  return def.rules.map((text, bullet) => {
    const mark = markFor(marks, checkNumber, bullet);
    return { bullet, text, mark, state: lineState(mark) };
  });
}

export function cardState(marks: MarkLike[], checkNumber: number): CardState {
  const states = cardLines(marks, checkNumber).map((l) => l.state);
  if (states.every((s) => s === "open")) return "not_started";
  if (states.some((s) => s === "open")) return "in_progress";
  if (states.some(needsFix)) return "pending_fix";
  if (states.some((s) => s === "fixed")) return "fixed";
  return "done";
}

export function summarize(marks: MarkLike[]) {
  const states = CHECKS.flatMap((c) => cardLines(marks, c.number).map((l) => l.state));
  const marked = states.filter((s) => s !== "open").length;
  const firstPassFailed = marks.filter((m) => m.firstPass === "CROSS").length;
  const open = states.filter(needsFix).length;
  const fixed = states.filter((s) => s === "fixed").length;
  const cardsMarked = CHECKS.filter((c) => {
    const s = cardState(marks, c.number);
    return s !== "not_started" && s !== "in_progress";
  }).length;
  const stage1Done = marked === BULLET_COUNT;
  return {
    total: BULLET_COUNT,
    marked,
    firstPassFailed,
    openFailures: open,
    fixed,
    cardsMarked,
    stage1Done,
    stage2Done: stage1Done && open === 0,
  };
}

export function comingSoonVerified(items: ComingSoonLike[]): boolean {
  return items.every((i) => i.verified && i.reason.trim().length > 0);
}

/** Stage derived from the guide lines: 1 first pass → 2 fix + retest → 3 Bree. */
export function deriveStage(audit: {
  stage: AuditStage;
  changesRequested: boolean;
  marks: MarkLike[];
  comingSoon: ComingSoonLike[];
}): AuditStage {
  if (audit.stage === "APPROVED") return "APPROVED";
  const s = summarize(audit.marks);
  if (s.stage2Done && comingSoonVerified(audit.comingSoon) && !audit.changesRequested) return "READY_FOR_BREE";
  if (audit.changesRequested || s.stage1Done) return "FIX_RETEST";
  return "IN_AUDIT";
}
