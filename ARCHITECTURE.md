# Eatify — Macro Tracker: Architecture Overview

> Formerly "Ledger". The product name is **Eatify**; the internal code global is
> still `window.LedgerCore` and all `localStorage` keys remain `ledger_*` (renaming
> them would strand existing user data), so those identifiers persist by design.

A single-user **Progressive Web App** for tracking food, bodyweight, strength
training, body measurements, and supplements against a calorie "corridor".
It is deliberately **deterministic**: the nutrition and training math is plain,
testable arithmetic, and any AI/network use is confined to *resolving* data
(looking a food up, reading messy text), never to computing the numbers the app
acts on.

This document is a high-level map for someone (or another model) who needs to
understand what the app does and how it's put together, without reading all
~7,400 lines.

---

## 1. Stack & delivery

- **Vanilla JavaScript, no framework, no build step.** Plain `<script>` tags in
  `index.html`, loaded in dependency order. No bundler, no transpiler, no npm
  runtime deps. You can open `index.html` and it runs.
- **PWA**: `manifest.json` + `sw.js` service worker. Installable, works offline.
  The service worker cache-firsts the app shell and stale-while-revalidates
  Google Fonts; it never caches API traffic.
- **Hosting**: static files served from GitHub Pages off the `main` branch under
  the `/macros-tracker/` path. "Deploy" = merge to `main`.
- **Cache versioning**: `sw.js` has a `const CACHE = 'eatify-vNN'`. **Every code
  change must bump this number** or installed clients keep serving old files.
  On version bump the SW drops old caches and re-fetches the shell with
  `cache: 'reload'` (this bypasses GitHub Pages' 10-min HTTP cache, which
  otherwise silently reinstalls stale bytes).
- **Storage**: `localStorage` is the synchronous working set, mirrored into
  IndexedDB as a recovery copy. Optional end-to-end encrypted sync to Supabase
  handles multiple devices.
- **Timezone**: hard-coded to Pakistan Standard Time (UTC+5, no DST) so the
  day rolls at local midnight. See `TZ_OFFSET_MIN` in `state.js`.

---

## 2. Module map

Scripts load in this order (later files depend on earlier ones); everything
shares one global scope — there are no ES modules.

| File | Role |
|------|------|
| **`core.js`** | The deterministic engine. **No DOM, no globals, no side effects** — every function takes inputs explicitly. Exposes `window.LedgerCore` and is `require()`-able under Node so the test suite exercises the exact code the app runs. All the real math lives here. |
| **`planner.js`** | The session planner's decision engine (`window.LedgerPlanner`). Pure like `core.js` and built on it: readiness (train / pull back / swap / rest), today's session from his own catalogue, the 7-day plan, alternatives, calendar-name linking (`linkCandidates`, `linkAlias`), the nudge record, and the app glue (`appSettings`, `daysSinceRows`, `swapItem`). Version 2 adds: one lower compound first in a session at most every 3 / 7 / 14 days (`lowerFrequency`), knee and back rules, every suggested load passed through `LedgerCore.loadJumpCheck` (`capLoad`), bone loading (`boneStatus`, `isAxialLift`), one incline press a session and one flat barbell press a week, an arms ceiling, per-muscle fatigue that decays with time, rolling debt with age decay, the calendar's lifts as a template, and a phase setting. Rules only, no AI. Design notes: `specs/08b-session-planner.md` (v1), `specs/08c-planner-v2.md` (v2). Tests: `scripts/test-planner.mjs`. |
| `js/storage.js` | Schema migrations, stable record IDs/timestamps, deletion tombstones, and the IndexedDB durability mirror. It loads before all stateful app modules. |
| `js/state.js` | App-wide state & constants: the protocol defaults, live targets, the built-in food DB, API-key storage, and the **logical-day machinery** (view date / active date / close-day). |
| `js/compute.js` | Thin, DOM-free glue over `core.js`: per-entry math (`computeEntry`), day/history aggregates (`totals`, `allDays`, `closedDays`), the `solveFridge` solver, and `escapeHtml`. |
| `js/ui.js` | Shared UI primitives: status lines, spinners, toasts + undo, and the in-app bottom sheets that replace `alert`/`confirm`/`prompt`. Also `haptic()` and screen-reader `announce()`. |
| `js/food.js` | Food resolution: the picker registry, USDA lookup, the AI parsers (Gemini + OpenRouter fallback), the pending-review queue, and meal photos. |
| `js/today.js` | The **Today** view *and* the central `render()` dispatcher. The corridor instrument, pace steering, macro rows, micronutrients, the entry ledger, and one-tap repeats. |
| `js/plan.js` | The **Plan** view: supplement cycles + dose log, gap-closing meal combos, and the ternary "meal engineer" widget. |
| `js/trends.js` | The **Trends** view: history, rolling averages, compliance heatmap, weight/TDEE/goal, the fat-change estimate, and the weekly report card. |
| `js/lift.js` | The **Lift** view: workout logging (parse → confirm → commit), progression trends, the catalogue/alias map, the rest timer, and the "last time" preview. |
| `js/coach.js` | The planner on Lift → Log today: the readiness strip (collapsed) and full card, the generated session handed to the exercise cards, swaps, the "This week" list, and the nudge log storage. Loads after `lift.js`. |
| `js/logs.js` | The **Logs** view: the day's manual entries — weigh-in, body measurements (+ U.S. Navy body-fat estimate), and the supplement dose strip. |
| `js/sync.js` | End-to-end-encrypted multi-device sync over Supabase + WebCrypto. Server only ever stores ciphertext. |
| `js/app.js` | Boot, wiring, tab control, Settings, import/export, service-worker registration. |

`tests.html` is the in-browser core test runner; `scripts/run-core-tests.mjs`
runs the same assertions under Node in CI. `scripts/check-cache-version.mjs`
checks that every shell file exists and cached changes bump the service worker.

---

## 3. Data model & storage

State is keyed by day where it makes sense. Food entries, exercises, and sets
carry stable `_id`, `loggedAt`, and `updatedAt` fields; deletions carry
tombstones. Concurrent changes to the same day therefore merge by record rather
than replacing the whole day. Scalar maps remain per-day last-write-wins.

Key families:

Food entries, exercises, and sets have stable IDs plus log/update timestamps.
Workout days also carry automatic session start/end times. Deletion tombstones
(`ledger_entry_tombstones`, `ledger_day_clears`) prevent another device from
resurrecting deleted records.

- `ledger_YYYY-MM-DD` — the food entries for that day (an array of entry objects).
- `ledger_workout_YYYY-MM-DD` — that day's training session `{date, split, exercises:[{id,name,sets:[{kg,reps,bw}],rir}]}`.
- `ledger_weights` / `ledger_measures` — weigh-ins and body measurements as `{date: value}` maps.
- `ledger_supp_log` — supplement doses taken, `{date: [ids]}`.
- `ledger_exercises` — the exercise catalogue + aliases (the map that keeps one lift on one trend line).
- `ledger_supps` — supplement protocol definitions.
- `ledger_targets` — the full settings bundle: corridor, protein/carb/fat targets, goal, meal plan, training schedule, body profile, maintenance band, and `planner` (the workout planner settings: `{priorities, daysPerWeek, availableWeekdays, restMode, sessionMinutes, lowerFrequency, phase}`; `null` = the app defaults chest > side delts > lats > forearms, 5 days, Mon–Fri, lighter session instead of rest, 90 min, lower body twice a week, bulk). Checked by `LedgerPlanner.appSettings` before saving.
- `ledger_nudges` / `ledger_nudges_meta` — one planner nudge record per day (`LedgerPlanner.nudgeRecord` plus `choice`: `use` / `keep` / `null`), merged per day in account sync like the dose log, and carried in export/import.
- `eatify_coach_day` — this device only: today's "how do you feel" tap and any lift swaps; a new day starts clean.
- `*_meta` / `*_updated` keys — per-record timestamps that drive last-write-wins during sync.
- `ledger_active_date` — which logical day is "live".
- Optional personal provider keys (`ledger_usda_key`, `ledger_gemini_key`, `ledger_openrouter_key`) — **never exported, never synced.**
- `eatify_account_session` — the Supabase email session used for hosted allowances and account sync.

### The logical day (important, non-obvious)

The "day" the app is logging is **decoupled from the wall clock**:

- `ACTIVE_DATE` — the live logical day. It only advances when the user
  explicitly **closes the day**, never automatically at midnight. This lets
  eating that runs past midnight land on the day it belongs to.
- `VIEW_DATE` — the day currently on screen / being edited. Usually tracks
  `ACTIVE_DATE`, but clicking a past day in the heatmap/history retargets it so
  history can be viewed and backfilled. Not persisted (a reload returns to the
  live day).
- Closing a day seals it, computes an end-of-day "digest" verdict (corridor hit?
  protein hit? current streak), and opens the next day fresh.

---

## 4. The deterministic core (`core.js`)

This is the heart of the app and the reason it exists. It's a pure library
(returns one big object of functions) covering:

- **Nutrition**: `computeEntry` (per-entry macros with unweighed-food penalties
  applied), USDA nutrient extraction, macro completion, free-sugar estimation,
  micronutrient references.
- **The solver**: `solveFridge` — given a day's running totals, solve for grams
  of rice + chicken to *land at* the calorie floor with protein as a *floor*
  constraint (equality on kcal, inequality on protein — the distinction avoids
  false "impossible" flags). Plus `budgetCombos`, food ranking/scoring.
- **Energy balance**: Mifflin–St Jeor BMR, **adaptive TDEE calibration** from
  weight-change vs. intake, corridor derivation from TDEE, meal-pace budgeting.
- **Body composition**: U.S. Navy body-fat from measurements, weight/measure
  trend fitting.
- **Training**: `e1RM` (estimated 1-rep max), `sessionMetrics`, `exerciseTrend`
  (the progression verdict engine), `liftVsWeight` (the recomp cross-reference),
  exercise name normalization/matching, and `parseWorkout` (the free-text set
  grammar).
- **Sync**: record/tombstone merging for food and workout sets;
  `mergeSyncStates` remains the per-day LWW merge for scalar maps.
- **Ternary geometry**: barycentric math for the meal-engineer widget.
- **Derived insights**: robust weight trends, coverage-aware adaptive TDEE,
  expected-vs-actual lift performance, and rolling personal training frequency.
- Shared stats helpers: `linearTrend`, `median`, robust JSON repair for AI output.

Everything else in the app is UI and storage glue around these functions.

---

## 5. Rendering model

- One global `render()` (in `today.js`) is the single entry point. It resolves
  the adaptive corridor and protein target, refreshes cross-tab chrome, then
  **rebuilds only the active tab** (`ACTIVE_TAB`) — not all views.
- Rendering is old-school: build an HTML string, set `innerHTML`, re-bind event
  handlers. No virtual DOM, no reactivity. State changes call `render()`.
- **All user/AI/USDA/import text is passed through `escapeHtml` before it
  touches `innerHTML`** — food names are the one attacker-shapeable field and
  `localStorage` may hold personal fallback API keys, so an unescaped name
  would be a credential-theft XSS. This is a load-bearing invariant.
- Tabs live in a slide-out drawer (not a bottom bar — the bottom edge belongs to
  the meal composer). Tabs: **Today, Logs, Plan, Lift, Trends**, plus Settings.

---

## 6. The five tabs

**Today** — the primary screen. A calorie "corridor" (a floor and a ceiling, not
a single target) is drawn on a half-circle **arc gauge** (`LedgerCore.gaugeGeometry`
computes the dial: scale maximum = ceiling × 1.15, grown if intake passes it): the
corridor is a band on the arc, the fill runs to the current intake (green inside the
corridor, amber below the floor, red over the ceiling), the kcal eaten is the headline
number and one verdict line says how far from the nearest edge. A pace tick on the arc
marks where you should be by now; the whole dial is exposed as one `role="meter"` with a
spoken reading. Three **macro tiles** (protein as a floor, optional carb/fat caps) show
value, target, a thin bar and a status colour. Below them each day's entries are grouped
into **meals** (`LedgerCore.mealRows`: consecutive entries eaten within 30 minutes of
the previous one), one collapsed `<details>` row per meal that opens to its ingredients
with the same edit/remove actions as before; the row's name is the dish, a saved usual,
or the time of day. Grams per kg, the fat notes, the micronutrient panel and today's
supplements sit in a collapsed "More detail" block. Above the composer, `#suggestRow` offers past
meals (`LedgerCore.mealUnits` / `rankMeals`): by time of day while the box is empty, by what is typed
otherwise. A tap opens the weigh sheet; no AI call.
The **Offline meals** sheet indexes every distinct meal already present in the
local ledger history, sorted by frequency. It does not duplicate those meals in
Supabase or localStorage. Saved usuals are the pinned subset and sync through the
existing templates field. After one successful account sync on a device, the
history-derived library and its stored nutrition bases work without a network.
The meal engineer's three preferred foods, including their nutrition bases, live
inside the synced targets bundle so custom USDA choices also survive offline.
First-run help uses a single dismissible item inside **Today's read**, never an
automatic modal. Its five-screen plain-language walkthrough is device-local and
can always be reopened from Settings. Every Settings section also begins with a
collapsed **How to set this up** guide that explains each field and gives a safe
beginner setup without adding permanent help text around every control.
The micronutrient panel has an averaging-window selector — Today / Week /
2 Wks / Month (weekly is the default) — so a nutrient that is *consistently*
short reads apart from a single off day. `LedgerCore.microAverages` divides each
nutrient's window total by the number of **logged** days (a day never logged is
not a zero-intake day), which is deliberately how a rarely-taken supplement
surfaces as a low average.

**Logs** — the day's manual, non-food inputs: weigh-in, body measurements (which
feed the Navy body-fat estimate), and the supplement dose strip. Writes to
`VIEW_DATE`, syncs per-day.

**Plan** — supplement protocols (alternate-day cycles + dose scheduling),
gap-closing meal combinations to hit the remaining budget, and a **ternary meal
engineer**: an interactive equilateral-triangle widget for balancing three foods
against a calorie target with a protein-floor "green zone" overlay.

**Lift** — three underlined tabs: **Log today** (the planner's readiness strip and card, one-tap set logger on each card (`liftQuick`), typed logger, pinned rest timer, "last time" preview,
the calendar plan and one card per exercise with its set chips), **History** (progression
trends, past sessions) and **Catalogue** (aliases, muscle maps, AI categorisation). The
chosen tab is a variable in `lift.js`, so a re-render never changes it.
The readiness strip opens to a card that may replace today's list with the generated session ("Use this plan") or keep the calendar's ("Train as planned"); with no calendar plan the generated session is the list. Its settings live in Settings → Training → Workout planner. A calendar exercise the catalogue cannot match offers "link to…" with three candidates and saves the choice as an alias. A collapsed "This week" list shows `planWeek`'s seven days, computed only while open. Free-text workout logging ("bench 60kg 8, 8, 6 rir 2"), parsed by a
grammar in `core.js` (with an AI fallback only for lines the grammar can't read).
Each lift is tracked on a **progression trend** with a verdict (progressing /
grinding / stalled / effort-drift / regressing) judged on estimated-1RM (or work
capacity for high-rep work), with confidence earned from the data. An exercise
catalogue with aliases keeps one lift on one trend line, and a **metadata seed**
(`EXERCISE_META`) gives each catalogue lift its muscles, movement pattern,
equipment and loading class. Also:
  - a live **"last time" preview** (previous session's top set as you type a name);
  - a **rest timer** whose duration is set by the movement's class (compound
    ~150 s, isolation ~90 s), persisted so it survives the app being backgrounded;
  - a non-blocking **load-jump guardrail** at review time (flags a big weekly load
    increase vs recent history, e.g. a machine jump over ~10 %/week);
  - a **fatigue readout** per exercise (within-set rep drop-off at a fixed load —
    a rest-adequacy signal);
  - **warm-up set** toggling (tap a set chip) so warm-ups leave volume, top set,
    e1RM and fatigue untouched;
  - a **deload** marker on the session, which keeps a deliberate light week out of
    every lift's trend fit so it doesn't read as regression;
  - **AI categorisation** — a pass in the Exercises catalogue that sends lift names
    to the AI and gets back muscles + movement pattern, validated against the app's
    fixed muscle vocabulary (`cleanCategory`) and shown for confirmation before
    applying. Two entry points: one auto-surfaces to tag anything still *untagged*;
    a second re-tags **every** exercise, the built-in seed lifts included, so their
    assistor muscles (a bench press also works front delts + triceps) can be written
    onto the record as an explicit, adjustable map and fed to the per-muscle trends —
    the review shows the current map vs the proposed one. Like every AI use here it
    only *resolves* names to metadata; the volume math stays deterministic.
Trend identity is keyed by exercise **and** equipment, so the same movement under
different equipment does not share one line. The Exercises catalogue shows each
lift's full muscle map (primary bold, assistors dimmed, labelled *seed* or *tagged*)
and lets the muscle/pattern be set or corrected by hand — a manual primary change now
keeps the existing assistors rather than flattening the lift to one muscle. Seed
metadata lives in `EXERCISE_META`; an explicit map on the catalogue record overrides
it (`exerciseMeta().explicit`).

**Trends** — history and rolling averages, a compliance heatmap, the
weight/TDEE/goal picture, an adaptive fat-change estimate, and a **recomp card**
that cross-references strength against bodyweight (and waist, when available) —
the reading a pure lifting app can't produce because it doesn't know what you ate.
Plus two data-driven panels:
  - **Data quality** — matched-day coverage, weigh-in density and trend uncertainty, the earned confidence tier
    of the adaptive TDEE, the disagreement between the weight-trend and formula
    estimates, and a per-signal "how much to trust the reads" checklist. Input
    quality is made visible rather than hidden behind a single number.
  - **Volume per muscle** — weekly fractional working-sets per muscle group (from
    the exercise metadata), with training frequency, the gaps between sessions
    that hit each muscle, optional per-muscle targets, and a prompt for any
    exercise still lacking a muscle tag (pooled, never silently dropped). Under
    each muscle bar sits a **progression footnote** (`LedgerCore.muscleProgress`):
    the individual exercise trends rolled up onto the muscle behind them. A single
    lift's progress is confounded (session order, pre-exhaustion), so each muscle's
    read is the **involvement-weighted, trust-weighted mean** of every lift that
    trains it — weight = (working sets × muscle involvement) × trend-confidence —
    over the 8-week trend window. Its error bar combines each lift's own trend
    error *and* the disagreement between lifts (a falling isolation against a rising
    compound widens the bar rather than cancelling into false confidence), and only
    corroborated, separable moves earn medium/high confidence. This surfaces a
    muscle that is genuinely under-performing even when no single lift makes it
    obvious.

---

## 7. External integrations (all optional, all user-keyed)

The app is fully functional offline with its built-in food DB. These extend it,
and each requires the user to paste their own key in Settings:

- **USDA FoodData Central** — food nutrient lookup. Free personal key
  (data.gov deactivates any key committed to a public repo, so no shared default
  is embedded).
- **AI parsing (hosted Gemini, with personal Gemini/OpenRouter as fallback)** — used *only* to resolve
  things the deterministic path can't: reading a free-text meal into structured
  foods, reading a photo of a meal, or reading a workout line the grammar
  rejected. **The AI never computes calories or verdicts** — every number it
  returns is shown for confirmation before it's committed, and it's told to
  transcribe only, never to total or invent.
- **Supabase** — email magic-link auth, the sync backend, quota counters, USDA
  cache, and Edge Functions that keep shared provider keys off the client. A
  publishable anon key is built in; it's public by design.

---

## 8. Sync

Optional and off by default:

- Identity is an **email magic-link account**, matching Hisaab. The same account
  on another device pulls the same logs, targets, workouts, measurements,
  supplements, and settings.
- Supabase stores the merged sync document behind row-level security scoped to
  `auth.uid()`. Provider keys are never part of that document.
- Every sync is **pull → merge → push**. Food entries and workout sets merge by
  stable record ID with deletion tombstones; scalar day maps use last-write-wins.
- All failures degrade gracefully to offline-only.

---

## 9. Key domain concepts (glossary)

- **Corridor** — intake target expressed as a floor + ceiling, not a point. The
  goal is to *land inside*, and being inside is shown in plain colour (an
  instrument doesn't light up when it's fine).
- **Adaptive TDEE / Goal** — when a goal (cut / maintain / lean bulk / custom) is
  active, the corridor is derived each day from a calibrated TDEE (learned from
  weight change vs. logged intake) plus an offset, rather than from hand-entered
  numbers. The manual base is preserved and never overwritten.
- **Penalties** — an unweighed (estimated-portion) food entry has its **energy
  inflated by `INFLATE` (default +10%) and its protein deducted by `DEDUCT`
  (default −10%)**, biasing against the optimistic error of eyeballed portions
  (`computeEntry` in `core.js`). Both coefficients are user-configurable in
  Settings (stored as `penK`/`penP`); a weighed entry is untouched. The applied
  adjustment is shown on the entry as a flag.
- **e1RM** — estimated one-rep max, the strength metric lift trends are judged on
  at low reps; past a rep cap the app switches to "work capacity" and says so.
- **RIR** — reps-in-reserve; only its *change* over time is read, so a consistent
  personal bias cancels out.
- **Recomp verdict** — strength × bodyweight (× waist) → building / spinning /
  retaining / shedding / recomping / holding.
- **Close day** — the explicit ritual that seals the live day, emits a verdict,
  and advances the logical day.

---

## 10. Conventions for changing the code

- Put real math in `core.js` (pure, tested); keep DOM and storage out of it.
- Font sizes in `css/style.css` come from the six `--fs-1..--fs-6` tokens at the top (12px minimum, 16px body); do not add a new size.
- Escape every externally-sourced string before `innerHTML`.
- Anything per-day should carry a `*_meta`/`*_updated` timestamp so sync merges it.
- **Bump `CACHE` in `sw.js` on every shippable change**, or clients won't update.
- Deploy = merge to `main` (GitHub Pages). There is no CI/build.
