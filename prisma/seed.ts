import { PrismaClient, type Mark } from "@prisma/client";
import { CHECKS } from "../src/lib/checks";

const prisma = new PrismaClient();

type LineSeed = {
  firstPass?: Mark | null;
  retest?: Mark | null;
  finding?: string;
  owner?: string;
  retestResult?: string;
  screenshotLinks?: string[];
};

/** Every guide line gets `fill` unless `lines` overrides it; keys are "04.2". */
function marks(fill: Mark | null, lines: Record<string, LineSeed> = {}) {
  return CHECKS.flatMap((c) =>
    c.rules.map((_, i) => {
      const o = lines[`${c.code}.${i + 1}`] ?? {};
      return { checkNumber: c.number, bullet: i, firstPass: fill, ...o };
    }),
  ).filter((m) => m.firstPass || m.retest);
}

const days = (n: number) => new Date(Date.now() - n * 86_400_000);

async function main() {
  const existing = await prisma.audit.count();
  if (existing > 0) {
    console.log(`Seed skipped: ${existing} audit(s) already exist. Run "npm run db:reset" to start fresh.`);
    return;
  }

  // 1. First pass done with failures -> Fix & retest
  const lumina = await prisma.audit.create({
    data: {
      siteName: "Lumina Wellness",
      url: "https://luminawellness.example.com",
      auditDate: days(2),
      stage: "FIX_RETEST",
      marks: {
        create: marks("CHECK", {
          "01.3": {
            firstPass: "CROSS", retest: "CHECK", owner: "Alex Rivera",
            finding: "Footer 'Careers' link 404s on mobile.", retestResult: "Link fixed, retested on desktop + mobile.",
          },
          "04.2": {
            firstPass: "CROSS", owner: "Dana (content)",
            finding: "Dosing table inside the Semaglutide FAQ image.",
            screenshotLinks: ["https://drive.example.com/lumina/dosing-faq.png"],
          },
          "09.3": {
            firstPass: "CROSS", owner: "Sam (dev)", finding: "LegitScript badge opens a different business domain.",
            screenshotLinks: ["https://drive.example.com/lumina/legitscript.png"],
          },
        }),
      },
      comingSoon: {
        create: [
          { product: "Tirzepatide", reason: "Pharmacy partner not yet live in system", verified: true },
          { product: "NAD+ injections", reason: "Pending pricing approval", verified: false },
        ],
      },
      events: {
        create: [
          { type: "CREATED", actorName: "Alex Rivera", actorRole: "PM", toStage: "IN_AUDIT", createdAt: days(2) },
          { type: "STAGE_CHANGED", actorName: "Alex Rivera", actorRole: "PM", fromStage: "IN_AUDIT", toStage: "FIX_RETEST",
            comment: "First pass complete: every guide line marked.", createdAt: days(1) },
        ],
      },
    },
  });

  // 2. Fresh audit, first pass under way -> In audit
  await prisma.audit.create({
    data: {
      siteName: "Northside Men's Health",
      url: "https://northside.example.com",
      auditDate: days(0),
      marks: {
        create: marks(null, {
          "01.1": { firstPass: "CHECK" },
          "01.2": { firstPass: "CHECK" },
          "02.1": { firstPass: "CROSS", finding: "Homepage offer says 20% off; product pages say 15%." },
        }),
      },
      comingSoon: { create: [{ product: "Enclomiphene", reason: "", verified: false }] },
      events: { create: [{ type: "CREATED", actorName: "Jordan Lee", actorRole: "PM", toStage: "IN_AUDIT" }] },
    },
  });

  // 3. Every line passed or fixed -> Ready for Bree
  await prisma.audit.create({
    data: {
      siteName: "Harbor Hormone Health",
      url: "https://harborhormone.example.com",
      auditDate: days(4),
      stage: "READY_FOR_BREE",
      submittedAt: days(1),
      marks: {
        create: marks("CHECK", {
          "07.3": {
            firstPass: "CROSS", retest: "CHECK", owner: "Sam (dev)",
            finding: "/hrt/women 'Shop now' skipped the intake.", retestResult: "Button now opens intake first; retested.",
          },
        }),
      },
      comingSoon: { create: [{ product: "Estradiol cream", reason: "Compounding pharmacy onboarding", verified: true }] },
      events: {
        create: [
          { type: "CREATED", actorName: "Jordan Lee", actorRole: "PM", toStage: "IN_AUDIT", createdAt: days(4) },
          { type: "STAGE_CHANGED", actorName: "Jordan Lee", actorRole: "PM", fromStage: "FIX_RETEST", toStage: "READY_FOR_BREE",
            comment: "Every guide line passed or was fixed and retested. Submitted to Bree for final approval.", createdAt: days(1) },
        ],
      },
    },
  });

  // 4. Approved and archived
  await prisma.audit.create({
    data: {
      siteName: "Peak Vitality Clinic",
      url: "https://peakvitality.example.com",
      auditDate: days(12),
      stage: "APPROVED",
      submittedAt: days(9),
      approvedAt: days(8),
      approvedBy: "Bree",
      approvalComment: "Clean audit. Coming soon reason for Sermorelin confirmed with ops.",
      marks: {
        create: marks("CHECK", {
          "03.3": {
            firstPass: "CROSS", retest: "CHECK", owner: "Dana (content)",
            finding: "Testosterone cream shown as a vial.", retestResult: "Replaced with pump bottle image.",
          },
        }),
      },
      comingSoon: { create: [{ product: "Sermorelin", reason: "Supplier backorder until Q1", verified: true }] },
      events: {
        create: [
          { type: "CREATED", actorName: "Alex Rivera", actorRole: "PM", toStage: "IN_AUDIT", createdAt: days(12) },
          { type: "STAGE_CHANGED", actorName: "Alex Rivera", actorRole: "PM", fromStage: "FIX_RETEST", toStage: "READY_FOR_BREE",
            comment: "Every guide line passed or was fixed and retested. Submitted to Bree for final approval.", createdAt: days(9) },
          { type: "APPROVED", actorName: "Bree", actorRole: "APPROVER", fromStage: "READY_FOR_BREE", toStage: "APPROVED",
            comment: "Clean audit. Coming soon reason for Sermorelin confirmed with ops.", createdAt: days(8) },
        ],
      },
    },
  });

  console.log(`Seeded 4 sample audits (e.g. ${lumina.siteName}).`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
