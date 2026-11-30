"use server";

import type { AuditStage, Mark } from "@prisma/client";
import { prisma } from "./db";
import { bulletRef, CHECKS } from "./checks";
import { lineState, summarize } from "./workflow";
import { actorName, assertEditable, refresh, syncStage, type Actor } from "./stage";

export type { Actor };
export type ActionResult = { ok: true; notice?: string } | { ok: false; error: string };

const ok: ActionResult = { ok: true };
const fail = (error: string): ActionResult => ({ ok: false, error });

export async function createAudit(
  input: { siteName: string; url: string; auditDate: string },
  actor: Actor,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const siteName = input.siteName.trim();
  const url = input.url.trim();
  if (!siteName) return fail("Client is required.") as { ok: false; error: string };
  if (!url) return fail("URL is required.") as { ok: false; error: string };
  const audit = await prisma.audit.create({
    data: {
      siteName,
      url,
      auditDate: input.auditDate ? new Date(input.auditDate) : new Date(),
      events: {
        create: { type: "CREATED", actorName: actorName(actor), actorRole: actor.role, toStage: "IN_AUDIT" },
      },
    },
  });
  refresh();
  return { ok: true, id: audit.id };
}

export async function updateAuditDetails(
  auditId: string,
  input: { siteName: string; url: string; auditDate: string },
): Promise<ActionResult> {
  const err = await assertEditable(auditId);
  if (err) return fail(err);
  if (!input.siteName.trim() || !input.url.trim()) return fail("Client and URL are required.");
  await prisma.audit.update({
    where: { id: auditId },
    data: {
      siteName: input.siteName.trim(),
      url: input.url.trim(),
      auditDate: new Date(input.auditDate),
    },
  });
  refresh();
  return ok;
}

export async function deleteAudit(auditId: string): Promise<ActionResult> {
  const err = await assertEditable(auditId);
  if (err) return fail(err);
  await prisma.audit.delete({ where: { id: auditId } });
  refresh();
  return ok;
}

export type LinePhase = "first" | "retest";

function lineDef(checkNumber: number, bullet: number) {
  const def = CHECKS.find((c) => c.number === checkNumber);
  return def && Number.isInteger(bullet) && bullet >= 0 && bullet < def.rules.length ? def : null;
}

/**
 * Sets the ✓ / ✗ on one guide line. Stage 1 ("first") marks are kept as history once the
 * line is retested; stage 2 ("retest") marks only apply to lines that failed or were reopened.
 */
export async function markLine(
  auditId: string,
  checkNumber: number,
  bullet: number,
  phase: LinePhase,
  mark: Mark | null,
  actor: Actor,
): Promise<ActionResult> {
  if (actor.role !== "PM") return fail("Only the Technical PM can mark guide lines.");
  if (!lineDef(checkNumber, bullet)) return fail("Unknown guide line.");
  const err = await assertEditable(auditId);
  if (err) return fail(err);
  const key = { auditId_checkNumber_bullet: { auditId, checkNumber, bullet } };
  const current = await prisma.bulletMark.findUnique({ where: key });
  const ref = bulletRef(checkNumber, bullet);

  if (phase === "first") {
    if (current?.retest) return fail(`${ref} was already retested in stage 2; its first-pass mark is kept as history.`);
    await prisma.bulletMark.upsert({
      where: key,
      create: { auditId, checkNumber, bullet, firstPass: mark },
      update: { firstPass: mark },
    });
  } else {
    const marks = await prisma.bulletMark.findMany({ where: { auditId } });
    if (!summarize(marks).stage1Done) return fail("Finish stage 1 first: mark every guide line ✓ or ✗.");
    const state = lineState(current);
    if (state === "open" || state === "passed") return fail(`${ref} didn't fail, so there is nothing to retest.`);
    if (mark === "CHECK" && !current?.retestResult.trim()) return fail(`Add the retest result for ${ref} before marking it fixed.`);
    await prisma.bulletMark.update({ where: key, data: { retest: mark } });
  }
  await syncStage(auditId, actor);
  refresh();
  return ok;
}

export type LineEvidence = Partial<{ finding: string; owner: string; screenshotLinks: string[]; retestResult: string }>;

export async function updateLineEvidence(
  auditId: string,
  checkNumber: number,
  bullet: number,
  patch: LineEvidence,
  actor: Actor,
): Promise<ActionResult> {
  if (actor.role !== "PM") return fail("Only the Technical PM can edit guide lines.");
  if (!lineDef(checkNumber, bullet)) return fail("Unknown guide line.");
  const err = await assertEditable(auditId);
  if (err) return fail(err);
  const data = {
    ...(patch.finding !== undefined ? { finding: patch.finding.trim() } : {}),
    ...(patch.owner !== undefined ? { owner: patch.owner.trim() } : {}),
    ...(patch.retestResult !== undefined ? { retestResult: patch.retestResult.trim() } : {}),
    ...(patch.screenshotLinks ? { screenshotLinks: patch.screenshotLinks.map((l) => l.trim()).filter(Boolean) } : {}),
  };
  await prisma.bulletMark.upsert({
    where: { auditId_checkNumber_bullet: { auditId, checkNumber, bullet } },
    create: { auditId, checkNumber, bullet, ...data },
    update: data,
  });
  refresh();
  return ok;
}

export async function addComingSoon(
  auditId: string,
  input: { product: string; reason: string },
  actor: Actor,
): Promise<ActionResult> {
  const err = await assertEditable(auditId);
  if (err) return fail(err);
  if (!input.product.trim()) return fail("Product is required.");
  await prisma.comingSoonItem.create({
    data: { auditId, product: input.product.trim(), reason: input.reason.trim() },
  });
  await syncStage(auditId, actor);
  refresh();
  return ok;
}

export async function updateComingSoon(
  id: string,
  patch: Partial<{ product: string; reason: string; verified: boolean }>,
  actor: Actor,
): Promise<ActionResult> {
  const item = await prisma.comingSoonItem.findUnique({ where: { id } });
  if (!item) return fail("Item not found.");
  const err = await assertEditable(item.auditId);
  if (err) return fail(err);
  const reason = patch.reason ?? item.reason;
  if (patch.verified && !reason.trim()) return fail("Add the reason for the label before verifying it.");
  await prisma.comingSoonItem.update({
    where: { id },
    data: { ...patch, ...(patch.reason !== undefined && !patch.reason.trim() ? { verified: false } : {}) },
  });
  await syncStage(item.auditId, actor);
  refresh();
  return ok;
}

export async function deleteComingSoon(id: string, actor: Actor): Promise<ActionResult> {
  const item = await prisma.comingSoonItem.findUnique({ where: { id } });
  if (!item) return fail("Item not found.");
  const err = await assertEditable(item.auditId);
  if (err) return fail(err);
  await prisma.comingSoonItem.delete({ where: { id } });
  await syncStage(item.auditId, actor);
  refresh();
  return ok;
}

export async function resubmitToBree(auditId: string, actor: Actor, comment: string): Promise<ActionResult> {
  if (actor.role !== "PM") return fail("Only the Technical PM can resubmit.");
  const err = await assertEditable(auditId);
  if (err) return fail(err);
  const marks = await prisma.bulletMark.findMany({ where: { auditId } });
  if (!summarize(marks).stage2Done) return fail("Fix and retest every failed line before resubmitting.");
  await prisma.$transaction([
    prisma.audit.update({ where: { id: auditId }, data: { changesRequested: false } }),
    prisma.auditEvent.create({
      data: {
        auditId,
        type: "RESUBMITTED",
        actorName: actorName(actor),
        actorRole: actor.role,
        comment: comment.trim(),
      },
    }),
  ]);
  await syncStage(auditId, actor);
  refresh();
  return ok;
}

export async function approveAudit(auditId: string, actor: Actor, comment: string): Promise<ActionResult> {
  if (actor.role !== "APPROVER") return fail("Only the approver can approve an audit.");
  const audit = await prisma.audit.findUnique({ where: { id: auditId } });
  if (!audit) return fail("Audit not found.");
  if (audit.stage !== "READY_FOR_BREE") return fail("Only audits in Ready for Bree can be approved.");
  const name = actorName(actor);
  await prisma.$transaction([
    prisma.audit.update({
      where: { id: auditId },
      data: { stage: "APPROVED", approvedAt: new Date(), approvedBy: name, approvalComment: comment.trim() },
    }),
    prisma.auditEvent.create({
      data: {
        auditId,
        type: "APPROVED",
        actorName: name,
        actorRole: actor.role,
        comment: comment.trim(),
        fromStage: "READY_FOR_BREE",
        toStage: "APPROVED",
      },
    }),
  ]);
  refresh();
  return ok;
}

export async function requestChanges(
  auditId: string,
  actor: Actor,
  comment: string,
  reopenChecks: number[],
): Promise<ActionResult> {
  if (actor.role !== "APPROVER") return fail("Only the approver can request changes.");
  if (!comment.trim()) return fail("Add a comment explaining the requested changes.");
  const audit = await prisma.audit.findUnique({ where: { id: auditId } });
  if (!audit) return fail("Audit not found.");
  if (audit.stage !== "READY_FOR_BREE") return fail("Only audits in Ready for Bree can be sent back.");
  const from: AuditStage = audit.stage;
  await prisma.$transaction([
    ...(reopenChecks.length
      ? [
          prisma.bulletMark.updateMany({
            where: { auditId, checkNumber: { in: reopenChecks }, NOT: { firstPass: null } },
            data: { retest: "CROSS" },
          }),
        ]
      : []),
    prisma.audit.update({ where: { id: auditId }, data: { stage: "FIX_RETEST", changesRequested: true } }),
    prisma.auditEvent.create({
      data: {
        auditId,
        type: "CHANGES_REQUESTED",
        actorName: actorName(actor),
        actorRole: actor.role,
        comment:
          comment.trim() +
          (reopenChecks.length
            ? `\n\nReopened cards: ${reopenChecks.map((n) => String(n).padStart(2, "0")).join(", ")}`
            : ""),
        fromStage: from,
        toStage: "FIX_RETEST",
      },
    }),
  ]);
  refresh();
  return ok;
}
