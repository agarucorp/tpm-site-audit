"use server";

import type { Audit, AuditStage, BulletMark, Mark } from "@prisma/client";
import { prisma } from "../db";
import { bulletRef, getCheck } from "../checks";
import { lineState, LINE_LABEL, STAGE_LABEL, summarize } from "../workflow";
import { actorName, refresh, syncStage, type Actor } from "../stage";
import { approveAudit, createAudit } from "../actions";
import { hostOf } from "../format";
import { fold, HELP_TEXT, looksLikeAuditPaste, parseCommands, siteHints, type Command, type LineRef } from "./parse";
import { validateInterpretation, type Interpretation } from "./interpret";
import { interpretWithModel, MODEL_KEY_ENV, modelConfigured } from "./model";

export type ChatReply = { tone: "ok" | "error" | "info"; text: string; href?: string; linkLabel?: string };
export type ChatResult = { replies: ChatReply[]; auditId?: string };

const ok = (text: string, extra: Partial<ChatReply> = {}): ChatReply => ({ tone: "ok", text, ...extra });
const err = (text: string): ChatReply => ({ tone: "error", text });
const info = (text: string): ChatReply => ({ tone: "info", text });

const MAX_INPUT = 40_000;

type AuditRef = Pick<Audit, "id" | "siteName" | "url" | "stage">;

function norm(s: string) {
  return fold(s).replace(/^www\./, "");
}

async function resolveAudit(
  text: string,
  hints: { site?: string; url?: string },
  currentId?: string,
): Promise<{ audit: AuditRef } | { error: string }> {
  const audits = await prisma.audit.findMany({
    select: { id: true, siteName: true, url: true, stage: true },
    orderBy: { updatedAt: "desc" },
  });
  if (hints.url) {
    const host = norm(hostOf(hints.url));
    const byUrl = audits.find((a) => norm(hostOf(a.url)) === host);
    if (byUrl) return { audit: byUrl };
  }
  if (hints.site) {
    const site = norm(hints.site);
    const bySite =
      audits.find((a) => norm(a.siteName) === site) ??
      audits.find((a) => norm(a.siteName).includes(site) || site.includes(norm(a.siteName)));
    if (bySite) return { audit: bySite };
  }
  const t = norm(text);
  const mentioned = audits
    .map((a) => {
      const names = [a.siteName, hostOf(a.url)].map(norm).filter((n) => n.length >= 3);
      const hit = names.filter((n) => t.includes(n)).sort((x, y) => y.length - x.length)[0];
      return hit ? { a, len: hit.length } : null;
    })
    .filter((x) => x !== null)
    .sort((x, y) => y.len - x.len);
  if (mentioned.length) return { audit: mentioned[0].a };
  if (currentId) {
    const cur = audits.find((a) => a.id === currentId);
    if (cur) return { audit: cur };
  }
  if (hints.site || hints.url) {
    return { error: `No audit matches ${[hints.site, hints.url].filter(Boolean).join(" ")}. Create it first: create audit Name https://…` };
  }
  return { error: "Which site? Open the audit card first, or include the client name." };
}

function lineLabel(checkNumber: number, bullet: number) {
  const text = getCheck(checkNumber).rules[bullet] ?? "";
  return `${bulletRef(checkNumber, bullet)} ${text.length > 60 ? `${text.slice(0, 59)}…` : text}`;
}

type Phase = "first" | "retest";

/**
 * Writes one guide line. Stage 1 marks stay as history once a line is retested; a stage-2
 * mark needs stage 1 done and a line that failed. Returns a confirmation line or an error.
 */
async function writeLine(
  auditId: string,
  ref: LineRef,
  phase: Phase,
  mark: Mark | null,
  extra: { finding?: string; retestResult?: string },
  marks: BulletMark[],
): Promise<{ ok: string } | { error: string }> {
  const { checkNumber, bullet } = ref;
  const label = lineLabel(checkNumber, bullet);
  const current = marks.find((m) => m.checkNumber === checkNumber && m.bullet === bullet);
  const key = { auditId_checkNumber_bullet: { auditId, checkNumber, bullet } };
  if (phase === "first") {
    if (current?.retest) return { error: `${label}: already retested in stage 2; first-pass mark kept.` };
    const finding = extra.finding?.trim();
    const data = { firstPass: mark, ...(finding ? { finding } : {}) };
    const saved = await prisma.bulletMark.upsert({ where: key, create: { auditId, checkNumber, bullet, ...data }, update: data });
    if (current) marks[marks.indexOf(current)] = saved;
    else marks.push(saved);
    return { ok: `${label} → ${LINE_LABEL[lineState(saved)]}` };
  }
  if (!summarize(marks).stage1Done) return { error: `${label}: stage 2 opens when every guide line is marked ✓ or ✗.` };
  const state = lineState(current);
  if (state === "open" || state === "passed") return { error: `${label}: didn't fail, nothing to retest.` };
  const retestResult = extra.retestResult?.trim() || current?.retestResult || "";
  if (mark === "CHECK" && !retestResult) return { error: `${label}: add the retest result, e.g. “fixed ${bulletRef(checkNumber, bullet)}: replaced image, retested OK”.` };
  const saved = await prisma.bulletMark.update({ where: key, data: { retest: mark, retestResult } });
  marks[marks.indexOf(current!)] = saved;
  return { ok: `${label} → ${LINE_LABEL[lineState(saved)]}` };
}

async function applyInterpretation(audit: AuditRef, result: Interpretation, replies: ChatReply[]) {
  const marks = await prisma.bulletMark.findMany({ where: { auditId: audit.id } });
  const changed: string[] = [];
  const refused: string[] = [];
  for (const d of result.apply) {
    const ref = { checkNumber: d.checkNumber, bullet: d.bullet };
    const current = marks.find((m) => m.checkNumber === d.checkNumber && m.bullet === d.bullet);
    const verdict: Mark = d.failed ? "CROSS" : "CHECK";
    const state = lineState(current);
    const stage1 = !summarize(marks).stage1Done && !current?.retest;
    let res: { ok: string } | { error: string };
    if (state === "open" || stage1) {
      if (current?.firstPass === verdict) continue;
      res = await writeLine(audit.id, ref, "first", verdict, { finding: d.failed ? d.note : undefined }, marks);
    } else if (verdict === "CHECK" && (state === "passed" || state === "fixed")) {
      continue;
    } else if (verdict === "CROSS" && (state === "failed" || state === "reopened")) {
      continue;
    } else if (state === "passed") {
      res = { error: `${lineLabel(d.checkNumber, d.bullet)}: passed in stage 1; reopen it from Bree's review, not from a paste.` };
    } else {
      res = await writeLine(audit.id, ref, "retest", verdict, { retestResult: d.failed ? undefined : d.note || d.evidence }, marks);
    }
    if ("ok" in res) changed.push(`• ${res.ok}\n   Why: “${d.evidence}”`);
    else refused.push(`• ${res.error}`);
  }

  replies.unshift(
    changed.length
      ? ok(`${audit.siteName}: changed ${changed.length} guide line(s) from the paste\n${changed.join("\n")}`)
      : info(`${audit.siteName}: no guide lines changed. I didn't find a new, clear result (verdict + quote + page or element) for any line.`),
  );
  if (refused.length) replies.push(err(`Not applied:\n${refused.join("\n")}`));

  const seen = new Set<string>();
  const left = result.skipped
    .filter((s) => {
      const k = `${s.checkNumber}|${s.bullet}|${s.why}|${s.quote}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 20)
    .map((s) => {
      const where = s.checkNumber && s.bullet !== null ? lineLabel(s.checkNumber, s.bullet) : s.checkNumber ? `${getCheck(s.checkNumber).code} ${getCheck(s.checkNumber).shortTitle}` : "Line";
      return `• ${where}: ${s.why}${s.quote ? ` (“${s.quote}”)` : ""}`;
    });
  if (left.length) replies.push(info(`Left unmarked — not clear enough:\n${left.join("\n")}`));

  if (result.comingSoon.length) {
    const existing = await prisma.comingSoonItem.findMany({ where: { auditId: audit.id } });
    const lines: string[] = [];
    for (const item of result.comingSoon) {
      const match = existing.find((e) => norm(e.product) === norm(item.product));
      const where = item.page ? ` (${item.page})` : "";
      if (match) {
        if (item.verified && !match.reason.trim()) {
          await prisma.comingSoonItem.update({ where: { id: match.id }, data: { reason: item.reason, verified: true } });
          lines.push(`• ${match.product}${where}: reason added and verified — “${item.reason}”`);
        } else {
          lines.push(`• ${match.product}${where}: already listed, unchanged`);
        }
        continue;
      }
      await prisma.comingSoonItem.create({
        data: { auditId: audit.id, product: item.product, reason: item.reason, verified: item.verified },
      });
      lines.push(
        item.verified
          ? `• ${item.product}${where}: added, verified — reason “${item.reason}”`
          : `• ${item.product}${where}: added, NOT verified — the paste gives no reason for the label`,
      );
    }
    replies.push(info(`Coming soon\n${lines.join("\n")}`));
  }
}

async function moveTo(audit: AuditRef, target: AuditStage, actor: Actor, replies: ChatReply[], comment?: string) {
  if (audit.stage === "APPROVED") return replies.push(err(`${audit.siteName} is already approved and archived.`));
  if (target === audit.stage) return replies.push(info(`${audit.siteName} is already in ${STAGE_LABEL[target]}.`));

  if (target === "APPROVED") {
    if (actor.role !== "APPROVER") return replies.push(err("Bree approves: switch the role to Approver to approve."));
    if (audit.stage !== "READY_FOR_BREE")
      return replies.push(err(`${audit.siteName} must be in Ready for Bree before approval (now: ${STAGE_LABEL[audit.stage]}).`));
    const res = await approveAudit(audit.id, actor, comment ?? "");
    return replies.push(
      res.ok ? ok(`${audit.siteName} approved by ${actorName(actor)} and moved to History.`, { href: "/history", linkLabel: "Open History" }) : err(res.error),
    );
  }

  if (target === "READY_FOR_BREE") {
    const sum = summarize(await prisma.bulletMark.findMany({ where: { auditId: audit.id } }));
    if (!sum.stage2Done) {
      return replies.push(
        err(
          sum.stage1Done
            ? `Can't move to Ready for Bree: ${sum.openFailures} failed line(s) still need a fix + retest.`
            : `Can't move to Ready for Bree: stage 1 isn't done (${sum.marked}/${sum.total} lines marked).`,
        ),
      );
    }
    await prisma.audit.update({ where: { id: audit.id }, data: { changesRequested: false } });
    await syncStage(audit.id, actor);
    return replies.push(ok(`${audit.siteName} → Ready for Bree.`));
  }

  replies.push(
    info(
      `${audit.siteName} is in ${STAGE_LABEL[audit.stage]}. Stages follow the guide lines: stage 1 ends when every line is marked ✓ or ✗, stage 2 when every failed line is fixed and retested. Mark lines (e.g. “04.2 fail: …”) instead of moving the card.`,
    ),
  );
}

async function runCommand(
  cmd: Command,
  line: string,
  ctxId: string | undefined,
  actor: Actor,
  replies: ChatReply[],
  remember: (id: string) => Promise<void>,
): Promise<string | undefined> {
  if (cmd.kind === "help") {
    replies.push(info(HELP_TEXT));
    return;
  }
  if (cmd.kind === "create") {
    if (actor.role !== "PM") return void replies.push(err("Switch to Technical PM to create audits."));
    if (!cmd.siteName || !cmd.url) return void replies.push(err("Give a client name and URL, e.g. create audit Acme Health https://acme.com"));
    const res = await createAudit({ siteName: cmd.siteName, url: cmd.url, auditDate: new Date().toISOString().slice(0, 10) }, actor);
    if (!res.ok) return void replies.push(err(res.error));
    replies.push(ok(`Created audit ${cmd.siteName} (${cmd.url}) in In audit.`, { href: `/audits/${res.id}`, linkLabel: "Open audit" }));
    return res.id;
  }

  if (cmd.kind === "card-only") {
    const c = getCheck(cmd.cards[0] ?? 1);
    return void replies.push(
      err(`Name the guide line, not the whole card: e.g. “${c.code}.1 pass” or “${c.code}.2 fail: …”. One word never marks a whole card.`),
    );
  }

  const found = await resolveAudit(cmd.rest + " " + line, {}, ctxId);
  if ("error" in found) return void replies.push(err(found.error));
  const audit = found.audit;
  await remember(audit.id);

  if (cmd.kind === "approve") return void (await moveTo(audit, "APPROVED", actor, replies, cmd.comment));
  if (cmd.kind === "move") return void (await moveTo(audit, cmd.target, actor, replies));

  if (actor.role !== "PM") return void replies.push(err("Switch to Technical PM to mark guide lines."));
  if (audit.stage === "APPROVED") return void replies.push(err(`${audit.siteName} is approved and read-only.`));
  const marks = await prisma.bulletMark.findMany({ where: { auditId: audit.id } });
  const lines: string[] = [];
  for (const ref of cmd.lines) {
    const res =
      cmd.kind === "mark"
        ? await writeLine(audit.id, ref, "first", cmd.mark, { finding: cmd.mark === "CROSS" ? cmd.note : undefined }, marks)
        : await writeLine(audit.id, ref, "retest", cmd.mark, { retestResult: cmd.note }, marks);
    lines.push("ok" in res ? res.ok : `✗ ${res.error}`);
  }
  replies.push((lines.some((l) => !l.startsWith("✗")) ? ok : err)(`${audit.siteName}\n${lines.join("\n")}`));
  return audit.id;
}

async function handle(text: string, ctx: { auditId?: string }, actor: Actor): Promise<ChatResult> {
  const replies: ChatReply[] = [];
  const touched = new Map<string, AuditStage>();
  const remember = async (id: string) => {
    if (touched.has(id)) return;
    const a = await prisma.audit.findUnique({ where: { id }, select: { stage: true } });
    if (a) touched.set(id, a.stage);
  };
  let focus: string | undefined;

  const commands = parseCommands(text);
  if (commands) {
    const lines = text.split(/\n|;/).map((l) => l.trim()).filter(Boolean);
    for (let i = 0; i < commands.length; i++) {
      const id = await runCommand(commands[i], lines[i], ctx.auditId, actor, replies, remember);
      focus = id ?? focus;
    }
  } else if (!looksLikeAuditPaste(text)) {
    return {
      replies: [err(`I didn't understand “${text.slice(0, 120)}”. Paste the full audit result, or type help (ayuda) for commands.`)],
    };
  } else {
    if (actor.role !== "PM") return { replies: [err("Switch to Technical PM to apply an audit result.")] };
    const found = await resolveAudit(text, siteHints(text), ctx.auditId);
    if ("error" in found) return { replies: [err(found.error)] };
    const audit = found.audit;
    if (audit.stage === "APPROVED") return { replies: [err(`${audit.siteName} is approved and read-only.`)] };
    if (!modelConfigured()) {
      return {
        replies: [
          err(
            `I can't read pasted audits yet: ${MODEL_KEY_ENV} is not set on the server, and I won't guess results from keywords. Nothing was changed.\n\nAdd ${MODEL_KEY_ENV} in Vercel → Project → Settings → Environment Variables and redeploy. Until then, use ✓ / ✗ on each guide line, or a command such as “04.2 fail: dosing in FAQ” / “marcar 04.2 falla: dosis en FAQ”.`,
          ),
        ],
      };
    }
    let raw;
    try {
      raw = await interpretWithModel(text);
    } catch (e) {
      return { replies: [err(`I couldn't read that paste (${(e as Error).message}). Nothing was changed. Try again in a moment.`)] };
    }
    await remember(audit.id);
    await applyInterpretation(audit, validateInterpretation(text, raw), replies);
    focus = audit.id;
  }

  for (const [id, before] of touched) {
    await syncStage(id, actor);
    const after = await prisma.audit.findUnique({ where: { id }, select: { stage: true, siteName: true, changesRequested: true } });
    if (!after) continue;
    if (after.stage !== before) replies.push(ok(`Card moved: ${after.siteName} — ${STAGE_LABEL[before]} → ${STAGE_LABEL[after.stage]}.`));
    else if (after.changesRequested && after.stage === "FIX_RETEST")
      replies.push(info(`${after.siteName} stays in Fix & retest until you resubmit to Bree (changes were requested).`));
  }

  refresh();
  return { replies, auditId: focus };
}

/** Never throws: the chat panel always gets replies it can render. */
export async function runChat(input: unknown, ctx: { auditId?: string }, actor: Actor): Promise<ChatResult> {
  const text = typeof input === "string" ? input.replace(/\r/g, "").trim() : "";
  if (!text) return { replies: [] };
  if (text.length > MAX_INPUT) {
    return { replies: [err(`That message is too long (${text.length.toLocaleString("en-US")} characters, max ${MAX_INPUT.toLocaleString("en-US")}). Paste the results section only.`)] };
  }
  const safeActor: Actor = {
    name: typeof actor?.name === "string" ? actor.name : "",
    role: actor?.role === "APPROVER" ? "APPROVER" : "PM",
  };
  try {
    return await handle(text, { auditId: typeof ctx?.auditId === "string" ? ctx.auditId : undefined }, safeActor);
  } catch (e) {
    console.error("chat failed", e);
    return {
      replies: [err(`Something went wrong while handling that message (${(e as Error).message?.slice(0, 160) || "server error"}). Check the card before retrying.`)],
    };
  }
}
