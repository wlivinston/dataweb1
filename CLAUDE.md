# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

DataAfrik is a self-service analytics platform: a user uploads a spreadsheet and the app
builds a semantic model, answers DAX and plain-English questions over it, draws charts and
exports a paid PDF report. **Correctness is the product.** A wrong number that looks
confident is the worst outcome here, which is why the engine refuses rather than guesses and
why its answers are checked against Power BI rather than against this codebase's own reading
of DAX.

Two deployables, both on Vercel, both auto-deployed from `master`:

- **frontend** — Vite + React 18 + TypeScript (project `dataweb1`)
- **backend** — Express + Postgres/Supabase (project `dataweb1-backend`)

## Commands

Frontend, from the repo root:

```bash
npm run dev          # vite dev server on http://localhost:8080
npm test             # vitest run (the whole suite)
npm run test:watch   # vitest
npm run typecheck    # tsc --noEmit -p tsconfig.app.json
npm run build        # vite build (prebuild regenerates public/sitemap.xml)
npm run lint         # eslint . - see "lint backlog" below
npm run build:engine # rebundle the engine for the backend - see "The server runs the same engine"
```

One test file, or one test:

```bash
npm test -- src/lib/__tests__/daxTime.test.ts
npm test -- -t "<part of the test name>"
```

Backend, from `backend/`:

```bash
npm start            # node server.js, port 3001
npm run dev          # nodemon
npm test             # jest
npm test -- datasets.roundtrip   # one suite
npm run test:smoke:v1
```

`npm run start-backend` from the root does the same as `backend/npm start`. Node >= 18;
CI uses 20.

The frontend needs `VITE_BACKEND_URL` and `VITE_API_VERSION=v1` (see below) in `.env.local`.
Backend secrets live in the gitignored `backend/.env`; `backend/env.example` lists the keys.

## Architecture

### The engine stack

Everything that produces a number lives under `src/lib/` and layers like this:

1. **`semantic/`** — `buildSemanticModel()` turns uploaded `Dataset`s into tables, columns,
   roles (`roles.ts`), date tables (`dateTable.ts`) and relationships. `propagation.ts`
   answers "can a filter on A reach B".
2. **`dax/`** — a real tokenizer → parser → AST → evaluator (`tokenizer.ts`, `parser.ts`,
   `evaluate.ts`, `registry.ts`), entered through `runDax()` in `run.ts`. An expression it
   cannot parse **errors loudly**; it never falls back to a plausible number.
3. **`measures/`** — typed `MeasureTemplate` entries carrying portable DAX, a native
   implementation, required roles and an `interpret()` narrative.
4. **`nlq/`** — plain-English questions compiled to a typed query IR that the DAX engine
   executes. The UI shows the resolved query back to the user. There is no regex pattern
   matching here any more.

**One rule governs filter direction: `relationshipsFrom()` in `semantic/model.ts`.** Filters
travel one side → many side (and back only when `crossFilter === 'both'`). Both the evaluator
and NLQ call that same function, so they cannot drift. NLQ *refuses* a cross-table grouping
the filter cannot reach; that refusal is confirmed correct against Power BI (see the
cross-table sheet) — do not relax it without re-running that case.

### Everything that shows a number uses the engine's rules

The panels around the engine (charts, AI Insights, Advanced Stats, Time Series,
the column profile, Data Cleaning, the relationship diagram) used to do their own
arithmetic, and each drifted from the engine in a way that put a confident wrong
number on screen. They now share the engine's rules; keep it that way:

- **Reading a cell as a number**: `cellAsNumber` / `cellNumber` (`lib/dax/value.ts`,
  NaN for blank and non-numbers) or `chartNumber` (`lib/chartValues.ts`, null).
  Never `Number(cell)` — see the trap below.
- **Grouping by a category**: `CategoryGroups` / `sumByCategory` (`lib/chartValues.ts`),
  which use the model's `keyOf` (trimmed, case-insensitive; blank is `(Blank)`).
  `" workshop "` and `"Workshop"` are one group, as in Ask Data.
- **Correlations**: `pairwiseCorrelation` (rows where both values are present).
- **Relationships shown or joined on**: `diagramRelationships(model)` — the model's
  active relationships, never the detector's raw candidates (which link any two
  columns that share values). Joins for charts use `lookupJoin`, which never
  repeats a row.
- **Which columns an auto-analysis picks**: `lib/columnMeaning.ts`
  (`isAdditiveColumn` — sum money/quantities/durations, average ages/scores;
  `isIdentifierLike`). Business measures need a matching column name
  (`requiresNameMatch` in `measures/`).
- **The model the UI answers from** is derived from `datasets`
  (`lib/semantic/liveModel.ts`), so an edit, a cleaning step or a deletion can never
  leave Ask Data answering from old rows.

### The server runs the same engine

`src/lib/engine/index.ts` is the engine's public surface for the backend. `npm run
build:engine` bundles it (esbuild, CJS) into **`backend/engine/engine.cjs`, which is
committed** — the backend has no build step. `engineBundle.test.ts` fails if the
committed bundle differs from a fresh build, and runs every Power BI parity case through
both the source and the bundle. **Any change under `src/lib` that the engine imports
needs `npm run build:engine` and the regenerated bundle in the same commit**, or CI fails.

`POST /api/v1/analytics/query` (`backend/modules/analytics`) evaluates DAX or answers a
question over stored datasets with that bundle: owner-scoped, refuses a dataset still
uploading or a short read, caps rows per query, caches models per dataset version. Never
translate DAX to SQL (`docs/server-side-compute-decision.md`); pushdown may only ever
select rows, never decide a value.

### Saved means in the database

Datasets, tax documents and the audit trail choose their storage through `config/durableStore.js`. Memory is only for
tests and a developer with no Postgres. A database that is configured and cannot be reached is a 503
`STORAGE_UNAVAILABLE`, and the next request tries again: they used to switch to memory for the life of the process, so an
upload was reported as saved and lost, and stored datasets looked gone. A deployment on Vercel with no `DATABASE_URL`
refuses too. New stores must use it. Finance jobs (`modules/jobs`) still fall back to memory.

### Every table is locked

Supabase serves every `public` table over REST to anyone with the site's public key; one without row security is open
to read and change (uploaded datasets were, until 2026-12-24). Follow every `CREATE TABLE` in `backend/` with
`await lockTable('name')` (`config/rowSecurity.js`), and every one in a `.sql` file with `ALTER TABLE name ENABLE ROW
LEVEL SECURITY` in the same file. `rowSecurity.test.js` fails otherwise. The server owns the tables, so it needs no policy.

### Audit trail

`backend/modules/audit`: an **append-only** `audit_events` table (a trigger rejects UPDATE
and DELETE). Every route that touches stored data records `audit.record({ req, action, ... })`
on success and on failure (`audit.outcomeForError` marks 401/403/404 as `denied`). **Never
record the data**: no row values, no question or DAX text (it can quote values), no raw IP
(it is HMAC-hashed). New routes on stored data must add their action to `ACTIONS` and record
it. Users read their own trail at `GET /api/v1/audit/me`.

### Field encryption

`backend/modules/security/fieldCrypto.js`: **sensitive columns only** are encrypted at rest
(AES-256-GCM, stored as `enc:v1:<kid>:<iv>:<tag>:<ct>`; the key id makes rotation possible).
A column is sensitive when its name looks like one (`looksSensitive`: SSN, tax ID, bank
account, IBAN, date of birth, Ghana Card, BVN, NIN, …) or the uploader sends
`sensitive: true`. `datasets.service` encrypts on `appendRows` and decrypts in
`getDatasetRows`/`decryptRows`; the analytics engine only ever sees plaintext. Keys come from
`FIELD_ENCRYPTION_KEYS="kid:base64key,..."` and `FIELD_ENCRYPTION_ACTIVE_KEY_ID`. **It fails
closed**: a dataset with a sensitive column and no key configured is refused with
503 `ENCRYPTION_UNAVAILABLE`, never stored in plaintext. Blanks stay blank. Any future SQL
pushdown must not filter or project on an encrypted column — the database holds ciphertext.
A key the server cannot use is reported, never skipped silently: `configurationProblems()`
names the faulty setting (never key material) in the startup log ("field encryption is not
usable") and in the 503. Quotes around a value and a bare key without `a:` are accepted.

### Two-factor sign-in

`backend/modules/security/mfa.js` + `src/lib/mfa.ts` (TOTP via Supabase MFA). Supabase
issues a usable `aal1` token after the password alone, so **the rule lives in the auth
middleware**: a user with a verified factor is refused (401 `MFA_REQUIRED`, audited as
`auth.mfa_required`) until the token says `aal2`. `optionalAuth` treats such a session as
signed out. The browser shows `TwoFactorGate` on every page until the code is entered, and
holds API loads (e.g. stored datasets) until `assurance.satisfied`. The sign-in fallback for
networks that cannot reach Supabase has a matching `POST /api/v1/auth/supabase/mfa/verify`.
Users without a verified factor are unaffected.

### Finance: where a line goes

The finance page places every imported line on a statement, strongest signal first, and
the report shows the basis per account ("Where each line went", `LinePlacementPanel`):

1. **The file's own words.** A type column of statement classes (Asset, Liability, Tax,
   ContraIncome, InventoryInput...) decides the statement (`financeStatementClass.ts`), and
   a section heading such as "Sales Revenue" outranks a name. A column of only
   Income/Expense is a *direction* (a loan repayment can be "Expense") and is not read
   this way.
2. **The account name** (`financeAccountNames.ts`): whole words with plurals, and the word
   that names the *kind* of account (payable, accrued, receivable, expense, fees, revenue)
   beats the thing it is about (property, credit card, payroll). Names that read two
   ways are flagged `name-ambiguous`; nothing-said is `guess`. Both are listed for the user
   to move (`applyPlacementOverrides`).

Never let a name guess overrule what the file declared, and never fold a balancing plug
into an asset: generated balancing rows are excluded and shown as an unreconciled
difference; a file with no equity accounts gets equity *labelled derived* (A - L).
`financeAccountNames.test.ts` is a hand-labelled table of real account names: add to it
when a name misfiles.

### Tax estimate

`/tax` (`components/TaxEstimator.tsx`) estimates federal income tax from W-2 boxes 1-6,
**entirely in the browser** (nothing is sent or stored). `lib/tax/federalTables.ts` holds each
supported year's figures **with their IRS/SSA source**; a year not there is refused, never
extrapolated. `lib/tax/federalEstimate.ts` follows Form 1040 line by line in integer cents,
including two details that move the answer by dollars: below $100,000 of taxable income the
tax is the **Tax Table's** (row midpoint, half a dollar rounds up), and the child tax credit
phases out per $1,000 **or fraction**. Out-of-scope situations are refused (dependent
filers, a spouse W-2 on a non-joint return) or listed as not included. Expected values in
`taxFederal.test.ts` are worked by hand in comments; keep it that way. Adding a year: its
Revenue Procedure figures, sources, and hand-worked cases.

**W-2 PDF upload** (`lib/tax/w2Parse.ts`, `w2Pdf.ts`): pdf.js (`pdfjs-dist`, pinned, loaded
only on upload, worker from our bundle) reads the PDF's text in the browser; each box's amount
is the money text nearest its label, below it or on its line, and nearer to it than to any
other label. Every copy on the page is read and they must agree, or the box is flagged. A box
not found stays empty; a PDF without a W-2 title is refused. Labels of boxes that are not read still own the amounts under
them (a filled box 8 used to be read as an empty box 6). The SSN
is never read. Boxes read from a PDF are marked and the estimate is withheld until the user
ticks that they checked them. `w2Read.test.ts` builds W-2 PDFs with jsPDF and reads them back
through the real pdf.js extraction.

**W-2 photos and scans** (`lib/tax/w2Image.ts`, `w2Scan.ts`, `w2Ocr.ts`): a picture, or a PDF with no text, goes
through Tesseract **in the browser**, every part served from this site (the library's default is a public CDN; the
language file comes from the `ocr-language` plugin in `vite.config.ts`). Plain OCR read $98,906.08 as $8,906.08, so
no reading is trusted alone: the picture is evened, straightened and its ruled lines erased; the page is read once to
find boxes; each amount is cut out and read four more times; a box is filled only when **at least three readings agree
and none differs**, else it is empty with a note. An amount counts only **inside its own column under its own label**:
`parseW2`'s nearest-label rule credited box 6's amount to box 5 when label 6 was unread, and all readings agreed.
Boxes 4 and 6 are checked against 6.2% (of boxes 3 and 7) and 1.45%.
A number that a ruled line runs through is left empty (`lineThrough`): erasing the line damages a digit, and then every
reading agrees on the same wrong value. A box that could not be read must be typed before the user can
confirm (an empty box counts as $0). Changing any of this: re-measure on pictures with known amounts, and any wrong
value is a failure; blanks are fine.

**Box 7, box 12 codes TP and TT, and box b** are read too, into the tips and overtime card (`fillPay`), which opens but
answers none of its questions. They are separate from the six boxes (`pay`, `payUnread`, `ein`): most W-2s have none, so
absence is not a fault, but one that is seen and not read must be typed before the W-2 can be confirmed. In a picture the
box 12 rows are placed from the labels' positions on the IRS form (`PRINTED`, `ROWS`); a form laid out otherwise is left
alone, and the note says no code was found. The employer number is read only as 12-3456789 under its own label.

**Saved W-2s** (`backend/modules/tax`, `/api/v1/tax/w2s`, `lib/taxDocuments.ts`): optional "Save
to my account". The whole W-2 is one fieldCrypto value in `tax_documents.payload` (a CHECK
constraint rejects anything not `enc:v1:`), and it is refused with 503 rather than stored in the
clear. Only boxes 1-7, codes TP and TT, the employer's name and number, and the owner are accepted; any other field - an SSN above all -
is a 400. Every route needs **two-factor sign-in** (`req.user.aal === 'aal2'`, else 403
`TWO_FACTOR_REQUIRED`, audited); audit records carry the year, never amounts or employer.

**Saved 1099s** (`/api/v1/tax/1099s`, `hooks/useSaved1099s.ts`, `toSave`/`draftFromSaved` in `investmentDrafts.ts`): the
same table, encryption and two-factor rule, `kind` `'1099'` (which 1099 it is stays inside the encrypted value). The
boxes the estimate does not use (`others`) are saved too: without them a reopened form would no longer block a wrong Form
1040. `backend/modules/tax/form1099Boxes.js` repeats the box lists of `f1099Boxes.ts`; `savedForms1099.test.ts` fails if
they differ. A saved form counts only for the year it was saved for. `taxDocuments.durable.test.js` needs `DATABASE_URL` (it works in a schema of its own).

**Form 1040 download** (`lib/tax/form1040.ts`, `formPdf.ts`, `components/Form1040Panel.tsx`): the
IRS's own PDFs (`public/forms/<year>`, untouched) filled in the browser with pdf-lib, flattened,
schedules in attachment order. Amounts come from `estimateFederalTax({ wholeDollars: true })`,
never a second calculation. **Line numbers move between years** (Form 8959's total is line 18 in
2025, line 12 in 2026), so each year has its own map in `formFields.json`; `form1040.test.ts` checks
each PDF's hash, that every mapped box sits beside its printed line number, and what is printed
inside every box. `buildReturn` refuses with reasons when a line would be wrong or missing. Names,
SSNs and bank details stay in component state: never send or store them. The 2026 refundable child
credit and earned income credit are refused until the IRS publishes Schedule 3-A in final form (only a draft on 2026-12-22).

**Interest and dividends** (`lib/tax/investmentIncome.ts`, `InvestmentIncome.tsx`): typed from 1099-INT and
1099-DIV. Qualified dividends and capital gain go through the line 16 worksheet; Form 8960 has its own threshold for
a surviving spouse (250,000, not Form 8959's 200,000); a return that would owe alternative minimum tax is refused.
`taxInvestment.test.ts` holds the worksheet and Form 6251 copied out line by line and compares them on random returns:
keep that copy independent of the engine. When Schedule B is attached its totals are the sums of the whole-dollar
rows (`listPayers`), otherwise cents are added first. **Form lines mean different incomes**: Schedules 1-A and 8812
line 1 take all income, 8812 line 18a and the earned income credit take wages. The foreign account question is asked
on every return, because an account abroad needs Schedule B even with no interest.

**Stock sales** (`lib/tax/stockSales.ts`, `stockSalesDrafts.ts`, `StockSales.tsx`): typed from Form 1099-B, one sale or a
broker's category total. `scheduleD()` is the only calculation: the estimate uses it and the forms print it from
`detail.scheduleD` (**cents**, unlike the rest of `detail`). Cost reported and nothing to correct goes on lines 1a/8a;
everything else is a Form 8949 row (rows rounded, then added), a page per box, eleven sales to a page, unused pages left
out. An empty cost is refused, never $0. Sales with their own rules (`SPECIAL_KINDS`) and wash sales the broker does not
show are refused; dates that contradict the chosen term are only noted. Only the long-term gain left after short-term
losses gets the lower rates. A loss is limited to 3,000 (1,500 separate) and makes lines negative (`MAY_BE_NEGATIVE` in
`formPdf.ts`; lines 6, 14 and 21 have printed parentheses). A loss lowers the 3.8% tax but not the earned income credit's
investment limit. The carryover uses income less deductions **before** it is held at zero. 2026 Form 8949 is refused until
the IRS publishes it in final form (Schedule D 2026 is final). `taxStockSales.test.ts` holds Schedule D and the carryover
worksheet copied out line by line: keep that copy independent.

**1099 upload** (`lib/tax/f1099Boxes.ts`, `f1099Parse.ts`, `f1099Scan.ts`, `f1099File.ts`): fills the interest and
dividends cards in the browser; the estimate is withheld until each is ticked **for the selected tax year**. Unlike a
W-2, most boxes are empty, so **a missed amount must never look like an empty box**: odd formats, differing repeats and
unclear print are left to be typed, and an amount that matches no box is reported. In a PDF a label counts only with its
box number, box 4 belongs to the form whose labels are nearest, and a form is read as a grid or as a list, never a mix.
A picture must have the IRS layout (labels fix where each box lies). The printed "$" is painted out before reading, but
only when no ink lies where a plain one has none: a digit printed over it was painted out too, and all readings agreed
on 59.87 for 159.87. Print crossing a box's edge means no empty box on that form is trusted. Boxes that need forms not
made here (INT 9, 10; DIV 2b, 2c, 2d, 13) block the Form 1040. Changing any of this: re-measure as for W-2 pictures.

**Tips and overtime** (`lib/tax/tipsOvertime.ts`, `tipsOvertimeDrafts.ts`, `TipsOvertime.tsx`): Schedule 1-A Parts II and
III. **What counts differs by year**: for 2025 the W-2 does not separate them (tips from box 7, box 14 or tip reports;
overtime by the instructions' fractions, since only the "half" of time and a half counts), while from 2026 only W-2 box 12
codes TP and TT count, never the user's records. Each year has its own fields, so changing the year cannot turn one into
the other. Left out until the questions are answered; unreported or allocated tips are refused (Form 4137). The reduction
is $100 per **full** $1,000 over (the child credit counts part of a thousand). Form 6251 adds back the senior deduction
but not these. The 2026 form lists employers (name, EIN), so line 5 is the sum of whole-dollar rows. Box 4 is 6.2% of
boxes 3 **and 7**.

**Earned income credit** (`lib/tax/earnedIncomeCredit.ts`, `EarnedIncomeQuestions.tsx`): who may claim
follows the line 27a instructions as yes/no questions, and an unanswered one leaves the credit **out**
(a wrong claim can bar someone for 2-10 years). The amount is the printed EIC Table: the formula at the
row's midpoint, except that a row containing the peak or the start of the phase-out shows the maximum and
the last row ends at the income limit; `taxEic.test.ts` checks every cell parsed from the table
(`fixtures/irsEicTable.json`) and its footnotes. It feeds Schedule 8812 Part II-B (three or more
children). Separate returns are not worked out; 2026 forms claiming it are refused until Schedule 3-A is final.

`fixtures/irsTaxTable.json` is Publication 1040's printed Tax Table; the engine matches every cell.

### Upload path

`components/FunctionalDataUpload.tsx` is the hub: file → `lib/excelRows.ts` (shared by the
CSV and Excel paths: `readSheet`, `cellValue`, and `planHeaders` once #12 lands) → `Dataset`
→ everything else. `planHeaders` renames blank headers to `Column N` and duplicates to
`Name (2)`; without it a repeated heading silently dropped a whole column. Stored datasets go
through
`lib/datasetStore.ts` and `hooks/useStoredDatasets.ts` (three-step chunked upload, paged
load, **refuses a short read** rather than returning a partial dataset).

### Frontend → backend URLs

`lib/publicConfig.ts` `getApiUrl()` rewrites `/api/...` to `/api/v1/...` **only when
`VITE_API_VERSION=v1`**. The backend mounts nothing but `/api/v1` (`backend/server.js`), so
without that variable every API call 404s and the failures surface as unrelated symptoms
(e.g. a paid user shown the PDF paywall).

### Backend

`server.js` is the app; `api/index.js` just re-exports it for Vercel's serverless function
(`backend/vercel.json` routes everything there, 30s max duration — there is no build step on
the backend). Routes are `api/v1/routes/*.js`, documented in `openapi/v1.yaml`, and
`tests/openapi-coverage.test.js` fails if a mounted route is undocumented or vice versa.

Database access is `config/database.js`. **`query()` cannot do transactions** — its
`isSqlStatement()` regex does not list BEGIN/COMMIT/ROLLBACK, and each call takes an
arbitrary pooled connection. Use `withTransaction(run)`. Call `closePool()` in `afterAll`
or jest cannot exit.

The Postgres is Supabase, and the durable path is Postgres-specific (JSONB, UUID,
TIMESTAMPTZ, `ON CONFLICT`, `$n` params).

## Verification

### Power BI parity sheets — the thing that makes this engine credible

`src/lib/__tests__/fixtures/powerbi/` holds six sheets (DAX semantics, measures, grouping,
table, blank, cross-table): expressions chosen because the answer is a **judgement call**
rather than a derivation, written so that different readings give different numbers. A human
reads the answers off Power BI Desktop; the suite diffs them automatically. The folder's
`README.md` is the operator's script. A generator builds one pasteable calculated table per
sheet and a drift test asserts the committed `.dax` file still matches the cases.

Why this exists: no property test catches a reading that is wrong *consistently*. If
`SAMEPERIODLASTYEAR` is off by a day everywhere, every law still holds, because they are all
computed from the same misunderstanding.

**Deliberate divergences are pinned, not skipped** — the test asserts the disagreement is
exactly what was recorded, plus a count assertion so it cannot spread. There is one cause:
Power BI's Text/CSV connector stores an empty text field as `""`, while `fromCell` converts
it to BLANK on purpose so missingness stays visible to completeness and null counts. It
changes `ISBLANK`/`COUNTA` on a text column with empty cells and nothing else. A blank
*measure result* (a dimension row with no matching facts) behaves identically in both
engines — the two are distinguishable.

### Test conventions

- **Mutation-test every new guard**: reintroduce the bug, confirm the test fails, restore.
  Several tests in this suite passed vacuously until strengthened this way. A test that
  restates the implementation's logic instead of importing it is two copies that drift while
  staying green — export the real function and call it.
- `src/lib/__tests__/fixtures.ts` has `makeDataset`, `seededRandom` (mulberry32) and
  `seededNormal`. Never put bare `Math.random()` in a test.
- Golden values in the statistics tests came from a high-precision reference implementation,
  not from the engine. Do not "fix" one by pasting what the engine currently returns.
- `vite.config.ts` pins `process.env.TZ = "Pacific/Honolulu"` for the whole suite, and it
  must stay negative: CI runs in UTC, where local-getter and UTC-getter date code behave
  identically and timezone-drift tests pass vacuously. `dateTable.test.ts` asserts the offset
  is behind UTC, so the suite fails loudly if this stops taking effect.
- **The frontend suite is vitest, the backend suite is jest.** `expect(value, message)` works
  in vitest and is a hard error in jest ("Expect takes at most one argument"). In a backend
  test fold the explanation into the compared value:
  `expect(ok ? 'documented' : 'why not').toBe('documented')`.
- The engine's own tests do not exercise the panels beside it. A four-row CSV on the live
  site once found a bug 942 green tests had missed. **Verify UI-visible work in a running
  app with real data**, not only against the suite.

## Repo conventions

- A pre-commit hook runs `scripts/commit-guard.mjs`, which blocks staging `.env*`,
  `public/sitemap.xml` (regenerated by `prebuild`, so it shows as modified most of the time),
  `dist/` and `backend/tmp-*`. Leave those out of commits.
- **Lint backlog**: ~700 pre-existing `no-explicit-any` violations mean CI runs lint with
  `continue-on-error`. The gate is typecheck + tests + build. Don't add to the backlog, and
  check the lint count before/after rather than assuming a clean run.
- The build strips types without checking them, so `npm run typecheck` is a separate gate —
  a type error ships silently without it.
- Merging to `master` deploys to production.

## Traps that have already cost a day

- `Number('')` is `0`. Every aggregation in `kpiFormulaEngine.ts` coerced before the null
  check, so an empty cell became a real zero and `MIN` reported 0 for a column whose smallest
  value was 10 — while the panel beside it answered correctly. Route cell values through
  `cellAsNumber` (`lib/dax/value.ts`), which is the DAX engine's own conversion, so the tiles
  and the engine cannot disagree.
- `Number('')` and `Number(null)` are **0, not NaN**, so `Number(cell)` followed by
  `.filter(v => !isNaN(v))` keeps every blank as a real zero. That pattern sat in ~50
  places and moved a correlation from 0.77 to 0.47 and an average from 65.25 to
  62.62 on a workbook with 10 blank cells. Use `cellNumber` / `chartNumber`.
- Dates are calendar dates at **midnight UTC, read with UTC getters** (the engine's
  convention). `new Date('2026-02-01')` is UTC; reading it with `getMonth()` puts it in
  January anywhere behind UTC. Keying a locally-parsed date with `toISOString()`
  moves it a day back anywhere ahead of UTC.
- In the relationship diagram (an SVG), do not size HTML in a `foreignObject`: its
  height depends on the browser's fonts and it gets cropped. Draw in SVG.
- `Math.min(...values)` throws `RangeError` between 125,000 and 150,000 elements. Use
  `minOf`/`maxOf` in `lib/dataUtils.ts`, which match `Math.min`/`Math.max` exactly
  (`Infinity` on empty, NaN propagation).
- `canvas.toDataURL('image/png')` on a 0×0 canvas returns the **truthy** string `"data:,"`,
  which reaches jsPDF and throws "wrong PNG signature". The guard is `isUsablePng()` in
  `lib/pdfGeneratorEnhanced.ts` (`isUsableImage()` in `lib/chartCapture.ts` once #13 lands).
- Chart capture for the PDF used html2canvas, which clones the whole document and blocks the
  main thread for ~9s **per chart** — a 28-second frozen tab for one report, and its own
  per-chart timeout could not fire because timers do not run on a blocked thread. PR #13
  replaces it with SVG serialisation (`lib/chartCapture.ts`, ~25ms). Related: jsPDF stores a
  PNG as an uncompressed bitmap unless the whole document is deflated, so captures are JPEG.
- `src/lib/pdfGeneratorEnhanced.ts` and the finance report both cap work by dataset size;
  the PDF button is behind a paid-subscription check with 7s + 12s request timeouts.
- Power BI's New Table box reads **everything before the first `=` as the table name**, so a
  comment header above the assignment becomes part of the name. Name first, comments after.
- `IFERROR` cannot catch a *binding* error, only a runtime one, so one compile-error case
  takes a whole `UNION` table down and no case in the sheet answers.
- Never write a NUL separator into a `.ts` source file for composite map keys — the file then
  reads as binary. Use nested maps.

## Where things stand (2026-11-02, evening)

The engine roadmap (PRs #1–#11) and an audit of everything around it (#15–#19) are
merged and deployed:

- #15 Ask Data follows the data (model derived from `datasets`).
- #16 charts: type picker, active dataset first, engine-consistent values, a
  description under every chart.
- #17/#18 relationship diagram draws the engine's links; chart joins no longer fan
  out; Fact/Dimension badge drawn in SVG.
- #19 analysis panels: blanks are missing not zero, business measures need a
  matching column, Time Series averages what does not add up, Advanced Stats picks
  meaningful columns, profile counts match the engine.

~1145 frontend tests and 66 backend tests. Open: #12 (`deliberate-gaps` — header
handling, dataset delete, a jest open handle) and #13 (`pdf-chart-capture`, stacked on
#12 — chart capture without html2canvas). Check `gh pr list` rather than trusting
this paragraph.

Not yet audited: PDF export (paid), the Finance and ML Engine pages, the backend.

Phase 5's server-side compute half is **decided but not built** —
`docs/server-side-compute-decision.md`: keep *one* DAX implementation, run this engine
server-side over Postgres rows, push only row selection and column projection to SQL, never a
value decision. DAX→SQL was rejected because it is a second implementation of ~90
Power BI-verified answers that would have to agree with the first forever. Next steps in that
document, in order: share the engine as one source (it is TypeScript compiled into the
frontend bundle; the backend is plain CommonJS with no build step), then `/api/v1/analytics`,
then a cross-boundary parity test, then pushdown.
