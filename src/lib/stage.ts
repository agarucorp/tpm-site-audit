import { revalidatePath } from "next/cache";
import type { ActorRole } from "@prisma/client";
import { prisma } from "./db";
import { deriveStage } from "./workflow";

export type Actor = { name: string; role: ActorRole };

export function actorName(actor: Actor) {
  return actor.name.trim() || (actor.role === "APPROVER" ? "Bree" : "Technical PM");
}

export function refresh() {
  revalidatePath("/", "layout");
}

export async function assertEditable(auditId: string): Promise<string | null> {
  const audit = await prisma.audit.findUnique({ where: { id: auditId }, select: { stage: true } });
  if (!audit) return "Audit not found.";
  if (audit.stage === "APPROVED") return "This audit is approved and archived. It can no longer be edited.";
  return null;
}

/** Moves the card to the stage derived from its guide lines and logs the move. */
export async function syncStage(auditId: string, actor: Actor) {
  const audit = await prisma.audit.findUniqueOrThrow({
    where: { id: auditId },
    include: { marks: true, comingSoon: true },
  });
  if (audit.stage === "APPROVED") return;
  const next = deriveStage(audit);
  if (next === audit.stage) return;

  await prisma.$transaction([
    prisma.audit.update({
      where: { id: auditId },
      data: { stage: next, ...(next === "READY_FOR_BREE" ? { submittedAt: new Date() } : {}) },
    }),
    prisma.auditEvent.create({
      data: {
        auditId,
        type: "STAGE_CHANGED",
        actorName: actorName(actor),
        actorRole: actor.role,
        fromStage: audit.stage,
        toStage: next,
        comment:
          next === "READY_FOR_BREE"
            ? "Every guide line passed or was fixed and retested. Submitted to Bree for final approval."
            : next === "FIX_RETEST" && audit.stage === "IN_AUDIT"
              ? "First pass complete: every guide line marked."
              : audit.stage === "READY_FOR_BREE"
                ? "A line was reopened. Moved back to Fix & retest."
                : "",
      },
    }),
  ]);
}
