// End-to-end walkthrough of the guide-as-tracker flow: create audit -> stage 1 (mark every
// guide line ✓/✗) -> stage 2 (fix + retest the ✗ lines) -> Ready for Bree -> request changes
// -> resubmit -> approve -> History, plus the chat. Run against a running app (local DB):
//   BASE_URL=http://localhost:3000 node e2e/flow.mjs
import { chromium } from "playwright";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const site = `Test Clinic ${Date.now().toString().slice(-5)}`;

// Lines per card, as in the guide PDF.
const CARDS = [3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 4];
const LINES = CARDS.flatMap((n, i) =>
  Array.from({ length: n }, (_, j) => `${String(i + 1).padStart(2, "0")}.${j + 1}`),
);

const log = (m) => console.log(`✓ ${m}`);
async function until(fn, msg, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out: ${msg}`);
}

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1480, height: 1000 } });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
const page = await context.newPage();
page.on("pageerror", (e) => console.error("PAGE ERROR", e));

const stage = () => page.getByTestId("audit-detail").getAttribute("data-stage");
const waitStage = (s) => until(async () => (await stage()) === s, `stage ${s}`);
const lineState = (ref) => page.getByTestId(`line-${ref}`).getAttribute("data-state");
const waitLine = (ref, s) => until(async () => (await lineState(ref)) === s, `${ref} ${s}`);
const cardState = (code) => page.getByTestId(`card-${code}`).getAttribute("data-state");

async function setRole(role, name) {
  await page.getByTestId(role === "PM" ? "role-pm" : "role-approver").click();
  await page.getByTestId("name-input").fill(name);
}

async function mark(ref, kind) {
  await page.getByTestId(`line-${ref}-${kind}`).click();
  await waitLine(ref, kind === "check" ? "passed" : "failed");
}

async function fix(ref, result) {
  await page.getByTestId(`line-${ref}-retest`).fill(result);
  await page.getByTestId(`line-${ref}-retest`).blur();
  await until(async () => (await page.getByTestId(`line-${ref}-fixed`).isEnabled()), `${ref} retest saved`);
  await page.getByTestId(`line-${ref}-fixed`).click();
  await waitLine(ref, "fixed");
}

async function chat(text, expect) {
  await page.getByTestId("chat-input").fill(text);
  await page.getByTestId("chat-send").click();
  if (expect) await page.getByTestId("chat-list").getByText(expect).last().waitFor({ timeout: 15000 });
}

try {
  await page.goto(BASE);
  await setRole("PM", "Alex Rivera");
  if (await page.locator(".tabs").getByText("Guide", { exact: true }).count()) throw new Error("Separate Guide tab still shown");
  log("board loaded, no separate Guide section");

  // Global audit prompt
  await page.getByTestId("audit-prompt-global").click();
  const globalPrompt = await page.getByTestId("prompt-text").inputValue();
  if (!globalPrompt.startsWith("Perform a full site audit following these 12 checks"))
    throw new Error("Global prompt must start with the audit instruction");
  if ((globalPrompt.match(/^(0[1-9]|1[0-2]) /gm) ?? []).length !== 12) throw new Error("Prompt must list 12 checks");
  await page.getByTestId("prompt-copy").click();
  await page.getByText("Copied ✓").waitFor();
  if ((await page.evaluate(() => navigator.clipboard.readText())) !== globalPrompt) throw new Error("Clipboard mismatch");
  await page.keyboard.press("Escape");
  log("global audit prompt copied");

  // Create
  await page.getByTestId("new-audit").click();
  const modal = page.locator(".modal");
  if ((await modal.locator("input").count()) !== 3) throw new Error("Create form should only ask Client, URL and date");
  await page.locator('input[name="siteName"]').fill(site);
  await page.locator('input[name="url"]').fill("https://testclinic.example.com");
  await page.getByRole("button", { name: "Create audit" }).click();
  await page.waitForURL(/\/audits\//);
  await waitStage("IN_AUDIT");
  log("audit created in In audit");

  // The 12 guide cards with their 37 lines live inside the project; no coverage tables.
  if ((await page.locator("article.guide-card").count()) !== 12) throw new Error("Expected 12 guide cards");
  if ((await page.locator("li.line").count()) !== 37) throw new Error("Expected 37 guide lines");
  await page.getByTestId("line-04.3").getByText("Do not pass a page while dosing information remains.").waitFor();
  await page.getByTestId("line-12.4").getByText("Bring any remaining “coming soon” item and its reason to Bree.").waitFor();
  if (await page.getByTestId("coverage").count()) throw new Error("Coverage add-row table still present");
  if (await page.locator('[data-testid="audit-detail"] table').count()) throw new Error("Project page still has tables");
  if ((await page.getByTestId("stage-01").getAttribute("data-state")) !== "active") throw new Error("Stage 1 should be active");
  log("12 guide cards, 37 verbatim lines, stage 1 active, no coverage tables");

  // ✓ strikes the line, clicking it again clears; ✗ keeps it red and the card pending.
  await mark("02.1", "check");
  if (!(await page.getByTestId("line-02.1").evaluate((el) => getComputedStyle(el.querySelector(".line-text")).textDecorationLine.includes("line-through"))))
    throw new Error("Done line should be struck through");
  await page.getByTestId("line-02.1-check").click();
  await waitLine("02.1", "open");
  await mark("04.2", "cross");
  await until(async () => (await cardState("04")) === "in_progress", "card 04 in progress");
  if (await page.getByTestId("line-04.2-fixed").isEnabled()) throw new Error("Retest must wait for stage 1");
  log("✓ strikes and toggles off; ✗ stays red; retest locked during stage 1");

  // Card complete when every line is marked (check or cross).
  await mark("09.1", "check");
  await mark("09.2", "check");
  if ((await cardState("09")) === "done") throw new Error("Card 09 done too early");
  await mark("09.3", "cross");
  await until(async () => (await cardState("09")) === "pending_fix", "card 09 marked, pending fix");
  await mark("01.1", "check");
  await mark("01.2", "check");
  await mark("01.3", "check");
  await until(async () => (await cardState("01")) === "done", "card 01 done");
  log("a card completes when every line is marked; a ✗ keeps it pending");

  // Evidence on a failed line
  await page.getByTestId("line-04.2-finding").fill("Dosing table in the /faq accordion image.");
  await page.getByTestId("line-04.2-finding").blur();
  await page.getByTestId("line-04.2-owner").fill("Dana (content)");
  await page.getByTestId("line-04.2-owner").blur();
  await page.getByTestId("line-04.2-link").fill("https://drive.example.com/shot-04.png");
  await page.getByTestId("line-04.2-link").press("Enter");
  await page.getByTestId("line-04.2").getByText("https://drive.example.com/shot-04.png").waitFor();
  log("finding, owner and screenshot saved on the failed line");

  // Coming soon with a verified reason, inside card 12
  await page.getByTestId("card-12").getByTestId("soon-product").fill("Tirzepatide");
  await page.getByTestId("soon-reason").fill("Pharmacy partner not live yet");
  await page.getByTestId("soon-add").click();
  await page.getByTestId("soon-verify-Tirzepatide").check();
  await until(() => page.getByTestId("soon-verify-Tirzepatide").isChecked(), "soon verified");
  log("coming soon item verified inside card 12");

  // Stage 1: mark every remaining line
  const remaining = LINES.filter((r) => !["01.1", "01.2", "01.3", "04.2", "09.1", "09.2", "09.3"].includes(r));
  for (const [i, ref] of remaining.entries()) {
    await mark(ref, "check");
    if (i < remaining.length - 1 && (await stage()) !== "IN_AUDIT") throw new Error(`Left stage 1 too early at ${ref}`);
  }
  await waitStage("FIX_RETEST");
  await until(async () => (await page.getByTestId("stage-01").getAttribute("data-state")) === "done", "stage 1 done");
  log("stage 1 completes only when all 37 lines are marked -> Fix & retest");

  // Stage 2: fix + retest the failures; first-pass marks stay locked as history
  await page.getByTestId("line-09.3-fixed").click();
  await page.getByTestId("line-09.3").getByText("add the retest result", { exact: false }).waitFor();
  await page.getByTestId("line-09.3").getByRole("button", { name: "Dismiss" }).click();
  await fix("04.2", "Image replaced, retested on desktop + mobile.");
  if (await page.getByTestId("line-04.2-check").isEnabled()) throw new Error("Stage 1 mark should lock after retest");
  if ((await stage()) !== "FIX_RETEST") throw new Error("Should wait for every failure");
  await fix("09.3", "Badge now opens the client's LegitScript page.");
  await waitStage("READY_FOR_BREE");
  await page.getByTestId("line-04.2").getByText("✗ Stage 1").waitFor();
  await page.getByTestId("line-04.2").getByText("✓ Fixed + retested").waitFor();
  log("stage 2: retest needs a result; both failures fixed -> Ready for Bree; stage 1 ✗ still shown");

  // Bree: inbox + request changes reopening card 11
  await setRole("APPROVER", "Bree");
  await until(async () => Number(await page.getByTestId("inbox-count").textContent()) >= 1, "inbox badge");
  await page.getByTestId("changes-open").click();
  await page.getByTestId("signoff-comment").fill("Hero image still looks AI-generated. Please replace and retest.");
  await page.getByTestId("reopen-11").check();
  await page.getByTestId("changes-confirm").click();
  await waitStage("FIX_RETEST");
  await page.getByTestId("changes-requested").waitFor();
  for (const r of ["11.1", "11.2", "11.3"]) await waitLine(r, "reopened");
  log("request changes reopened card 11's lines");

  // PM fixes and resubmits
  await setRole("PM", "Alex Rivera");
  for (const r of ["11.1", "11.2", "11.3"]) await fix(r, "Replaced hero with real photography.");
  if ((await stage()) !== "FIX_RETEST") throw new Error("Should wait for an explicit resubmit");
  await page.getByTestId("resubmit-comment").fill("Replaced hero image with real photography.");
  await page.getByTestId("resubmit").click();
  await waitStage("READY_FOR_BREE");
  log("PM fixed reopened lines and resubmitted -> Ready for Bree");

  // Bree approves
  await setRole("APPROVER", "Bree");
  await page.getByTestId("approve-open").click();
  await page.getByTestId("signoff-comment").fill("Approved. Tirzepatide coming-soon reason confirmed.");
  await page.getByTestId("approve-confirm").click();
  await waitStage("APPROVED");
  if (await page.getByTestId("line-01.1-check").isEnabled()) throw new Error("Approved audit should be read-only");
  await page.getByTestId("line-04.2").getByText("✗ Stage 1").waitFor();
  log("approved; read-only; stage 1 failures and stage 2 fixes still visible");

  // History
  await page.goto(`${BASE}/history`);
  await page.getByTestId("history-search").fill(site);
  await page.getByRole("button", { name: "Apply" }).click();
  await until(async () => (await page.getByTestId("history-row").count()) === 1, "history search");
  const row = page.getByTestId("history-row").filter({ hasText: site });
  await row.locator("summary").click();
  await row.getByText("Dosing table in the /faq accordion image.").waitFor();
  await row.getByText("Hero image still looks AI-generated").waitFor();
  log("history shows the guide lines with stage 1 failures and fixes");

  await page.goto(BASE);
  await page.getByTestId("column-APPROVED").getByText(site).waitFor();
  log("card shows in Approved column");

  // Chat on a seeded audit still in stage 1
  await setRole("PM", "Alex Rivera");
  await page.getByTestId("audit-card").filter({ hasText: "Northside" }).click();
  await page.getByTestId("audit-detail").waitFor();
  await page.evaluate(() => localStorage.setItem("tpm-site-audit:chat", '{"open":true,"messages":[{"bad":1},null,"x"]'));
  await page.reload();
  await page.getByTestId("audit-detail").waitFor();
  if (!(await page.getByTestId("chat-panel").count())) await page.getByTestId("chat-open").click();
  await chat("hola", "I didn't understand");
  await chat("x".repeat(41000), "That message is too long");
  if (await page.getByTestId("error-page").count()) throw new Error("App showed the error screen");
  log("chat: bad saved history, unknown text and oversized input answered, no crash");

  const snapshot = async () => JSON.stringify(await Promise.all(LINES.map(lineState)));
  const before = await snapshot();
  const spanishPaste = [
    "Instrucciones: para cada check reportá PASS o FAIL. No pases un check si queda información de dosis.",
    "01 Botones + CTAs: pass? todavía no terminé de revisar el menú.",
    "04 Sin dosis — do not pass hasta revisar el FAQ.",
    "09 LegitScript: fail / pass (pendiente)",
    "12 Próximamente: Tirzepatide — /weight-loss",
  ].join("\n");
  await chat(spanishPaste, "OPENAI_API_KEY is not set");
  await page.waitForTimeout(600);
  if ((await snapshot()) !== before) throw new Error("Paste changed guide lines without the model");
  log("chat: paste without a model key changed nothing and named OPENAI_API_KEY");

  await chat("marcar 04.2 falla: tabla de dosis en /faq", "04.2 Check product copy");
  await waitLine("04.2", "failed");
  await page.getByTestId("line-04.2-finding").evaluate((el) => el.value).then((v) => {
    if (v !== "tabla de dosis en /faq") throw new Error(`Finding not saved from chat: ${v}`);
  });
  const card04 = await Promise.all(["04.1", "04.3"].map(lineState));
  await chat("mark 04 pass", "Name the guide line, not the whole card");
  await page.waitForTimeout(400);
  if (JSON.stringify(await Promise.all(["04.1", "04.3"].map(lineState))) !== JSON.stringify(card04))
    throw new Error("A card-wide verdict changed lines");
  await chat("04.1, 04.3 ok", "04.3 Do not pass");
  await waitLine("04.1", "passed");
  await waitLine("04.3", "passed");
  await chat("04.3 clear");
  await waitLine("04.3", "open");
  await chat("fixed 04.2: removed", "stage 2 opens when every guide line is marked");
  log("chat: line commands mark single lines; 'mark 04 pass' refused; retest waits for stage 1");

  await chat("crear auditoría Chat Clinic https://chatclinic.example.com", "Created audit Chat Clinic");
  await chat("03.1 fail: vial shown for a cream on Chat Clinic", "03.1 Injection: correct injectable vial or pen. → Failed");
  await chat("mover Chat Clinic a fix", "Stages follow the guide lines");
  log("chat: create audit (Spanish), mark a line on a named site, stages are not moved by hand");

  await setRole("APPROVER", "Bree");
  await chat("aprobar Harbor Hormone Health: verificado por chat", "Harbor Hormone Health approved by Bree");
  await setRole("PM", "Alex Rivera");
  await chat("04.2 fail: dosing table on Harbor Hormone Health", "approved and read-only");
  await chat("help", "Commands name a guide line");
  log("chat: approve via chat; approved audits read-only; help");

  console.log("\nE2E PASSED");
} catch (e) {
  console.error("\nE2E FAILED:", e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
