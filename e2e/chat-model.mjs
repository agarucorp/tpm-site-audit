// Paste interpretation through the real server path, with a stand-in model.
// Start the app pointing at the mock first:
//   OPENAI_API_KEY=test OPENAI_BASE_URL=http://127.0.0.1:4011/v1 npm run dev
//   node e2e/chat-model.mjs
// The mock deliberately returns bad answers too (instruction text quoted as a result,
// an invented quote, a low-confidence guess) to prove the server-side guard drops them.
import { createServer } from "node:http";
import { chromium } from "playwright";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";

const PASTE = [
  "Sitio: Northside Men's Health",
  "Instrucciones: para cada check reportá PASS o FAIL. No pases un check si queda información de dosis.",
  "",
  "01 Botones + CTAs: todavía revisando el menú, sin veredicto.",
  "05 Duraciones + checkout — FALLA en móvil: /checkout, el selector de 3 meses vuelve a 1 mes en el carrito.",
  "07 HRT: PASS en /hrt, el intake aparece antes del checkout.",
  "07 HRT: FALLA en /hrt/testosterone, el intake aparece antes del checkout pero se puede saltear.",
  "08 Laboratorios: PASS",
  "12 Próximamente: Sermorelin — /wellness",
].join("\n");

const line = (r) => ({ page: "", element: "", finding: "", confidence: "high", ...r });

let calls = 0;
const mock = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    calls++;
    const auth = req.headers.authorization;
    const content = JSON.stringify({
      site: "Northside Men's Health",
      url: null,
      results: [
        line({ check: 5, line: 3, verdict: "fail", page: "/checkout", element: "selector de 3 meses",
          finding: "Vuelve a 1 mes en el carrito.",
          evidence: "05 Duraciones + checkout — FALLA en móvil: /checkout, el selector de 3 meses vuelve a 1 mes en el carrito." }),
        // Instruction text quoted as a result.
        line({ check: 4, line: 3, verdict: "pass", page: "all", evidence: "No pases un check si queda información de dosis." }),
        // Invented quote.
        line({ check: 2, line: 1, verdict: "pass", page: "/", element: "hero", evidence: "02 Continuidad: PASS en /" }),
        // Guess.
        line({ check: 1, line: 3, verdict: "pass", page: "/", element: "menú", confidence: "low",
          evidence: "01 Botones + CTAs: todavía revisando el menú" }),
        // Conflict on one line.
        line({ check: 7, line: 2, verdict: "pass", page: "/hrt", evidence: "07 HRT: PASS en /hrt, el intake aparece antes del checkout." }),
        line({ check: 7, line: 2, verdict: "fail", page: "/hrt/testosterone",
          evidence: "07 HRT: FALLA en /hrt/testosterone, el intake aparece antes del checkout pero se puede saltear." }),
        // One bare word spread over a whole card.
        ...[1, 2, 3].map((n) => line({ check: 8, line: n, verdict: "pass", page: "/labs", evidence: "08 Laboratorios: PASS" })),
      ],
      unclear: [{ check: 1, line: null, quote: "todavía revisando el menú", why: "Still testing, no verdict." }],
      comingSoon: [{ product: "Sermorelin", page: "/wellness", reason: "", evidence: "Sermorelin — /wellness" }],
    });
    res.writeHead(auth === "Bearer test" ? 200 : 401, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
});
await new Promise((r) => mock.listen(4011, "127.0.0.1", r));

const log = (m) => console.log(`✓ ${m}`);
async function until(fn, msg, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out: ${msg}`);
}

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1480, height: 1000 } })).newPage();
try {
  await page.goto(BASE);
  await page.getByTestId("role-pm").click();
  await page.getByTestId("name-input").fill("Alex Rivera");
  await page.getByTestId("audit-card").filter({ hasText: "Northside" }).click();
  await page.getByTestId("audit-detail").waitFor();
  const REFS = ["01.3", "02.1", "04.3", "05.3", "07.2", "08.1", "08.2", "08.3"];
  const read = async () => Object.fromEntries(await Promise.all(REFS.map(async (r) => [r, await page.getByTestId(`line-${r}`).getAttribute("data-state")])));
  const before = await read();
  if (before["05.3"] !== "open" || before["02.1"] !== "failed") throw new Error(`Unexpected seed: ${JSON.stringify(before)}`);

  if (!(await page.getByTestId("chat-panel").count())) await page.getByTestId("chat-open").click();
  await page.getByTestId("chat-input").fill(PASTE);
  await page.getByTestId("chat-send").click();
  const list = page.getByTestId("chat-list");
  await list.getByText("changed 1 guide line(s) from the paste").waitFor({ timeout: 15000 });
  await until(async () => (await read())["05.3"] === "failed", "05.3 failed");
  const after = await read();
  for (const r of REFS.filter((r) => r !== "05.3")) if (after[r] !== before[r]) throw new Error(`${r} must not change`);
  await list.getByText("That's the audit instructions, not a result.").or(list.getByText("Reads as an instruction")).first().waitFor();
  await list.getByText("The quoted result isn't in the paste.").waitFor();
  await list.getByText("conflicting results for this line").waitFor();
  await list.getByText("One card-level verdict doesn't say which line").first().waitFor();
  await list.getByText("NOT verified").waitFor();
  if (calls !== 1) throw new Error(`expected 1 model call, got ${calls}`);
  log("paste read by the model: only 05.3 changed; instruction, invented quote, guess, conflict and card-wide PASS were reported, not applied");
  console.log("\nCHAT MODEL E2E PASSED");
} catch (e) {
  console.error("\nCHAT MODEL E2E FAILED:", e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
  mock.close();
}
