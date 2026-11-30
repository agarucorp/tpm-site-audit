# TPM Site Audit

Internal tool for the **Technical PM Quality Standard — "The site audit"** (whitelabelmd.com).
Technical PM audits. Bree approves.

- **Board** (Kanban, one card per client site): `In audit` → `Fix & retest` → `Ready for Bree` → `Approved`.
- **Audit detail: the guide is the tracker.** Each project shows the guide's 12 cards as sticky notes, with every
  bullet (37 lines) verbatim from the PDF. Each line has two controls: **✓ done** (line struck through) and
  **✗ failed** (line stays red, card stays pending). A card is complete once every line is marked ✓ or ✗.
  The three stages in the header follow the lines; they aren't cards:
  1. **Stage 1 – first pass**: complete only when all 37 lines are marked ✓ or ✗.
  2. **Stage 2 – fix + retest**: each ✗ line keeps its evidence (what failed, owner, screenshots, retest result) and is
     marked **✓ Fixed** (needs a retest result) or **✗ Still failing**. The stage-1 mark is kept as history.
  3. **Stage 3 – Bree sign-off**: Approve, or Request changes with a comment (optionally reopening cards for retest).
  A finished project still shows what failed in stage 1 and what was fixed in stage 2.
- **Coming soon** items with their verified reason, inside card 12 and in the sign-off gate.
- **History**: approved audits with every guide line (stage 1 ✓/✗, stage 2 fix, finding, owner, retest, screenshots),
  dates, approver and comments; search + filter by client and approval date.
- **Audit prompt** (top bar, and in each audit with `Site:` / `URL:` prepended): a short prompt to paste into the
  site's Lovable project, with a Copy button. Text lives in [`src/lib/audit-prompt.ts`](src/lib/audit-prompt.ts).
- **Audit chat** (bottom-right), English or Spanish ([`src/lib/chat/`](src/lib/chat/)):
  - **Pasted audits are read, not keyword-scanned.** The whole paste goes to a model (`OPENAI_API_KEY`), which returns
    per-line results (card + line, verdict, page, element, verbatim quote). A server-side guard
    (`validateInterpretation`) then changes a line only when the model is confident, the quote is really in the paste,
    it isn't the audit instructions or a condition ("do not pass…", "si falla…"), and a page or element is named.
    Conflicting results for one line, and one card-level word ("04: PASS") spread over several lines, are not applied.
    Everything else is listed as *left unmarked* with the reason. Coming-soon items are verified only when the paste
    gives a reason. Without `OPENAI_API_KEY` the chat says so and changes nothing.
  - Explicit commands work without a model, by line (`card.line`): `04.2 fail: dosing in FAQ` /
    `marcar 04.2 falla: …` · `01.1-3 pass` · `04.2 clear` · `fixed 04.2: replaced image, retested OK` /
    `arreglado 04.2: …` · `still failing 04.2` · `move Acme to ready` (resubmit) · `create audit Acme https://acme.com` /
    `crear auditoría …` · `approve Acme` / `aprobar Acme` (Approver role) · `help` / `ayuda`.
    `mark 04 pass` (a whole card) is refused. Only whole-line commands count.

All check text comes verbatim from the guide in [`src/lib/checks.ts`](src/lib/checks.ts).

## Workflow rules

| Rule | Where |
| --- | --- |
| A line is marked ✓ or ✗ in stage 1. Once it has a stage-2 result its stage-1 mark is locked as history. | `markLine()` |
| A card is complete when every line is marked; any ✗ keeps it *Pending fix* until fixed and retested. | `cardState()` |
| All 37 lines marked → `Fix & retest` (stage 2). Before that the card stays `In audit`. | `deriveStage()` |
| ✓ Fixed needs a retest result. Every ✗ line fixed + coming-soon reasons verified → `Ready for Bree`. | `markLine()`, `deriveStage()` |
| Request changes (comment required) → `Fix & retest`, optionally reopening cards; the card stays there until the PM clicks **Resubmit to Bree** with every line resolved. | `requestChanges()`, `resubmitToBree()` |
| The board column is derived from the lines, so audits saved under the old checklist model display correctly without a data migration. | `src/app/page.tsx` |
| Approved audits are read-only and appear in History. | `assertEditable()` |

### Roles (no login)

There is no authentication. The header has a role switcher (**Technical PM** / **Approver**) and a free-text name, both
stored in the browser's `localStorage`. The name is recorded on every action in the activity log.
- Approver sees an **Awaiting review** inbox badge with every card in `Ready for Bree`.
- Technical PM sees a **Changes requested** inbox for cards Bree sent back.

> Because there is no auth, anyone with the URL can act as either role. Put the deployment behind
> Vercel Deployment Protection (or add auth) if the URL must stay private.

## Tech

- Next.js 15 (App Router, TypeScript, Server Actions)
- Prisma 6 + PostgreSQL (any Postgres: local, Neon, RDS, Cloud SQL, Supabase…)
- No vendor-specific SDKs; the only runtime dependency on infrastructure is `DATABASE_URL`.

## Environment variables

| Name | Used by | Description |
| --- | --- | --- |
| `DATABASE_URL` | app runtime | Postgres connection string (pooled is fine). |
| `DATABASE_URL_UNPOOLED` | Prisma migrations | Direct (non-pooled) connection string. Locally it can equal `DATABASE_URL`. |
| `OPENAI_API_KEY` | audit chat | Needed to read pasted audits. Without it the chat only runs explicit commands. |
| `OPENAI_MODEL` | audit chat | Optional, default `gpt-4o-mini`. |
| `OPENAI_BASE_URL` | audit chat | Optional, any OpenAI-compatible endpoint (default `https://api.openai.com/v1`). |

Neon's Vercel integration creates both variables automatically.

## Local development

Requirements: Node 20+, a local PostgreSQL 14+.

```bash
# 1. Create a local database (example with the default postgres user)
createdb tpm_audit            # or: psql -U postgres -c "CREATE DATABASE tpm_audit;"

# 2. Configure env
cp .env.example .env          # edit credentials if needed

# 3. Install, migrate, seed
npm install
npx prisma migrate deploy     # or `npm run db:migrate` while changing the schema
npm run db:seed               # 4 sample audits (one per column); skipped if data exists

# 4. Run
npm run dev                   # http://localhost:3000
```

Docker alternative for step 1:

```bash
docker run -d --name tpm-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=tpm_audit -p 5432:5432 postgres:16
```

Useful scripts:

| Script | What it does |
| --- | --- |
| `npm run dev` / `build` / `start` | Next.js |
| `npm run lint` | Type-check |
| `npm run db:migrate` | Create/apply a migration after editing `prisma/schema.prisma` |
| `npm run db:deploy` | Apply pending migrations (used in production) |
| `npm run db:seed` | Insert sample data |
| `npm run db:reset` | Drop and recreate the **local** database, then seed |
| `npm run test:e2e` | Full browser walkthrough against a running app (see below) |
| `npm test` | Unit tests for the chat command parser and the paste guard |
| `node e2e/chat-model.mjs` | Paste interpretation through the server with a stand-in model (start the app with `OPENAI_API_KEY=test OPENAI_BASE_URL=http://127.0.0.1:4011/v1`) |

### End-to-end test

```bash
npx playwright install chromium   # once
npm run build && npm start        # in one terminal
npm run test:e2e                  # in another (BASE_URL defaults to http://localhost:3000)
```

It creates an audit and walks the full flow: ✓/✗ on guide lines, card completion, evidence on a failed line, a verified
coming-soon item, all 37 lines → Fix & retest, fix + retest → Ready for Bree, Request changes reopening a card →
Resubmit, Approve, History, and the chat (no-key paste changes nothing, line commands, card-wide verdict refused).

## Deploy to Vercel + Neon

1. **Import the repo** – In Vercel: *Add New… → Project → Import Git Repository* → pick `agarucorp/tpm-site-audit`.
   Framework preset: **Next.js** (auto-detected). Leave build settings at their defaults — Vercel runs the
   `vercel-build` script from `package.json` (`prisma generate && prisma migrate deploy && next build`).
   Click **Deploy**. The first deployment fails because there is no database yet; that's expected.
2. **Add Neon** – Open the project → **Storage** tab → **Create Database** → choose **Neon** (Marketplace) →
   accept the terms, pick a region close to your Vercel functions (e.g. `us-east-1` / Washington D.C.), plan, and create.
3. **Connect it to the project** – When prompted, connect the database to this project for **Production, Preview and
   Development**. Keep the default env var prefix so the variables are named `DATABASE_URL` and
   `DATABASE_URL_UNPOOLED`. Check *Settings → Environment Variables* to confirm both exist.
4. **Redeploy** – *Deployments* → latest deployment → **⋯ → Redeploy**. The build applies the migrations to Neon.
5. **(Optional) Load the sample data** into the new database from your machine:
   ```bash
   npm i -g vercel && vercel link        # link this folder to the Vercel project
   vercel env pull .env.production.local --environment=production
   npx dotenv -e .env.production.local -- npm run db:seed
   ```
   (or paste the two connection strings into `.env` temporarily and run `npm run db:seed`).
6. **(Recommended)** Enable *Settings → Deployment Protection* so only your team can open the app.

## Migrating later

The schema lives in `prisma/schema.prisma` and plain SQL migrations in `prisma/migrations/`. To move to another
Postgres provider, `pg_dump` the Neon database, restore it on the new host and point `DATABASE_URL` /
`DATABASE_URL_UNPOOLED` there. The app also runs on any Node host (`npm run build && npm start`).
