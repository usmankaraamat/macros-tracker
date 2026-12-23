// test-planner.mjs — tests for planner.js on synthetic fixtures (never the owner's data).
//   node scripts/test-planner.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const C = require('../core.js');
const RAW = require('../planner.js');
// Engine fixtures were written for chest > lats > side delts. The engine's new default adds
// forearms (and the catalogue below has no forearm lift), so fixtures state their priorities and
// the new defaults are tested through RAW.
const LEGACY_PRIORITIES = ['chest', 'lats', 'sideDelts'];
const wrapCfg = c => (c && c.__resolved) ? c : Object.assign({ priorities: LEGACY_PRIORITIES }, c || {});
const P = Object.assign({}, RAW, {
  resolveConfig: c => RAW.resolveConfig(wrapCfg(c)),
  planToday: i => RAW.planToday(Object.assign({}, i, { config: wrapCfg(i.config) })),
  planWeek: i => RAW.planWeek(Object.assign({}, i, { config: wrapCfg(i.config) }))
});

let passed = 0, failed = 0;
function ok(cond, name, info) {
  if (cond) passed++;
  else { failed++; console.log('FAIL', name, info !== undefined ? JSON.stringify(info).slice(0, 400) : ''); }
}
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b });

// ---- Fixtures -------------------------------------------------------------------------
// A catalogue with three familiar lifts for each priority muscle, two per leg muscle, and
// a few maintenance lifts. Seed ids pick up core's EXERCISE_META; custom ones carry maps.
const CAT = [
  { id: 'bench-press', name: 'Bench press', aliases: ['bench'] },
  { id: 'incline-dumbbell-press', name: 'Incline dumbbell press', aliases: [] },
  { id: 'machine-chest-fly', name: 'Machine chest fly', aliases: ['pec deck'], muscles: { chest: 1 }, pattern: 'isolation' },
  { id: 'lat-pulldown', name: 'Lat pulldown', aliases: [] },
  { id: 'cable-pulldown-v-bar', name: 'Cable pulldown (V-bar)', aliases: [], muscles: { lats: 1, biceps: 0.4 }, pattern: 'compound' },
  { id: 'straight-arm-pulldown', name: 'Straight arm pulldown', aliases: [], muscles: { lats: 1 }, pattern: 'isolation' },
  { id: 'lateral-raise', name: 'Lateral raise', aliases: [] },
  { id: 'cable-lateral-raise', name: 'Cable lateral raise', aliases: [], muscles: { sideDelts: 1 }, pattern: 'isolation' },
  { id: 'machine-lateral-raise', name: 'Machine lateral raise', aliases: [], muscles: { sideDelts: 1 }, pattern: 'isolation' },
  { id: 'seated-cable-row', name: 'Seated cable row', aliases: [] },
  { id: 'face-pull', name: 'Face pull', aliases: [] },
  { id: 'tricep-pushdown', name: 'Tricep pushdown', aliases: [] },
  { id: 'bicep-curl', name: 'Bicep curl', aliases: [] },
  { id: 'leg-press', name: 'Leg press', aliases: [] },
  { id: 'leg-extension', name: 'Leg extension', aliases: [] },
  { id: 'leg-curl', name: 'Leg curl', aliases: [] },
  { id: 'romanian-deadlift', name: 'Romanian deadlift', aliases: ['rdl'] },
  { id: 'never-done-press', name: 'Decline machine press', aliases: [], muscles: { chest: 1 }, pattern: 'compound' }
];
const BASE = { 'bench-press': 60, 'incline-dumbbell-press': 24, 'machine-chest-fly': 40, 'lat-pulldown': 55,
  'cable-pulldown-v-bar': 50, 'straight-arm-pulldown': 25, 'lateral-raise': 8, 'cable-lateral-raise': 7,
  'machine-lateral-raise': 30, 'seated-cable-row': 50, 'face-pull': 20, 'tricep-pushdown': 25,
  'bicep-curl': 12, 'leg-press': 120, 'leg-extension': 50, 'leg-curl': 40, 'romanian-deadlift': 70 };
const A = ['bench-press', 'lat-pulldown', 'lateral-raise', 'machine-chest-fly', 'face-pull', 'tricep-pushdown'];
const B = ['incline-dumbbell-press', 'cable-pulldown-v-bar', 'cable-lateral-raise', 'seated-cable-row', 'bicep-curl'];
const Cc = ['machine-chest-fly', 'straight-arm-pulldown', 'machine-lateral-raise', 'bench-press', 'face-pull'];
const LEGS = ['leg-press', 'leg-curl', 'leg-extension', 'romanian-deadlift'];
const add = (iso, n) => P.addDays(iso, n);

// One session: each lift gets 3 sets at a load that climbs `prog` per week, reps 10,9,8.
function sess(date, ids, o) {
  const opt = o || {};
  const week = Math.floor((Date.parse(date) - Date.parse('2026-01-01')) / (7 * 864e5));
  return { date, deload: false, exercises: ids.map(id => ({
    id, name: (CAT.find(c => c.id === id) || { name: id }).name, rir: opt.rir != null ? opt.rir : 2,
    sets: (opt.reps || [10, 9, 8]).map(r => ({ kg: Math.round((BASE[id] || 20) * (1 + (opt.prog != null ? opt.prog : 0.01) * week) * 2) / 2, reps: r }))
  })) };
}
// Six weeks, training Mon/Wed/Fri/Sun-ish on a rotating A/B/C split, legs in the first 3 weeks.
function history(end, o) {
  const opt = o || {};
  const out = [];
  const start = add(end, -42);
  const days = [0, 2, 4, 6];
  let k = 0;
  for (let w = 0; w < 6; w++) days.forEach(d => {
    const date = add(start, w * 7 + d);
    if (date >= end) return;
    const ids = [A, B, Cc][k++ % 3].slice();
    if (opt.legs !== false && w < 3 && d === 0) ids.unshift('leg-press', 'leg-curl');
    out.push(sess(date, ids, opt));
  });
  return out.filter(s => !opt.until || s.date <= opt.until);
}
const cfg = P.resolveConfig({});
const T = '2026-03-02';                    // a Monday

// ---- 1. Config validation -------------------------------------------------------------
{
  ok(P.validateConfig({}).ok, 'defaults validate');
  ok(P.validateConfig({ priorities: ['chest', 'lats'], daysPerWeek: { min: 3, max: 4, preferred: 3 } }).ok, 'custom priorities validate');
  const bad = [
    [{ priorities: ['pecs'] }, 'unknown muscle'],
    [{ priorities: ['chest', 'chest'] }, 'duplicate priority'],
    [{ daysPerWeek: { min: 5, max: 3, preferred: 4 } }, 'min > max days'],
    [{ daysPerWeek: { min: 3, max: 9, preferred: 4 } }, 'max days > 7'],
    [{ liftWindow: { earliest: 6, idealMin: 4, idealMax: 8 } }, 'earliest > idealMin'],
    [{ weeklySets: { priority: { min: 20, aim: 14, max: 12 } } }, 'band out of order'],
    [{ weeklySets: { legsFloor: { quads: -3 } } }, 'negative leg floor'],
    [{ restMode: 'nap' }, 'bad restMode'],
    [{ rirCap: { compound: 9 } }, 'rir cap > 5'],
    [{ repRange: { compound: [10, 6] } }, 'rep range reversed'],
    [{ sessionMinutes: 5 }, 'session too short'],
    [{ maxConsecutiveDays: 0 }, 'zero consecutive days'],
    [{ volumeAims: { wings: 10 } }, 'unknown muscle in volumeAims']
  ];
  bad.forEach(([c, name]) => ok(!P.validateConfig(c).ok, 'rejects: ' + name, P.validateConfig(c).errors));
  let threw = false; try { P.resolveConfig({ restMode: 'nap' }); } catch (e) { threw = true; }
  ok(threw, 'resolveConfig throws on invalid config');
  const w = P.validateConfig({ priorities: ['lats', 'chest'] }).config.priorities;
  ok(w[0].muscle === 'lats' && w[0].weight > w[1].weight, 'priority order sets weight');
}

// ---- 2. Readiness: the four answers ---------------------------------------------------
function ready(sessions, today, input, c) {
  const conf = P.resolveConfig(c || {});
  const index = P.buildIndex(sessions, CAT, today);
  const model = P.recoveryModel(index, conf);
  const state = P.weekState(index, conf, model);
  return { r: P.readiness(index, state, conf, input || {}, model), index, state, model, conf };
}
{
  // Last session 3 days ago, RIR 2, steady progress -> train.
  const h = history(T, { until: add(T, -3) });
  const { r } = ready(h, T);
  eq(r.answer, 'train', 'train: rested, RIR 2, progressing');
  ok(r.reasons.some(x => x.code === 'CLEAR'), 'train carries CLEAR code');
  ok(r.facts.length >= 4 && r.facts.every(f => f.code && f.label), 'train has four or more labelled facts', r.facts);

  // REMOVED RULE (step 1): "most recent exercises at RIR 0" used to pull back. He logs one RIR for
  // the hardest set only, so RIR 0 everywhere is normal and must not change the answer.
  const hf = history(T, { until: add(T, -3) }).map(s => s.date >= add(T, -7) ? sess(s.date, s.exercises.map(x => x.id), { rir: 0 }) : s);
  const pf = ready(hf, T).r;
  eq(pf.answer, 'train', 'RIR 0 on every lift no longer pulls back');
  ok(!pf.reasons.some(x => x.code === 'FAILURE_SHARE_HIGH') && !pf.facts.some(f => f.code === 'TO_FAILURE'), 'no failure-share reason or fact exists');
  ok(pf.modifiers.rirExtra === 0, 'RIR 0 everywhere leaves the RIR cap alone');

  // Low intake yesterday -> pull back with its code.
  const li = ready(h, T, { intake: { kcal: 1500, floor: 2500 } }).r;
  ok(li.answer === 'pull_back' && li.reasons.some(x => x.code === 'LOW_INTAKE_YESTERDAY'), 'low intake yesterday pulls back', li.reasons);
  const unl = ready(h, T, { intake: { kcal: 0, floor: 2500 } }).r;
  eq(unl.answer, 'train', 'an unlogged day (0 kcal) is not low intake');

  // Chest yesterday (after a rest day), chest is the top priority -> swap.
  // Top priority = highest weight x share of weekly aim missing; with chest the only priority
  // and chest trained yesterday after a rest day, chest is both top and unrecovered.
  const hs = history(T, { until: add(T, -3) }).concat([sess(add(T, -1), ['bench-press'])]);
  const sw = ready(hs, T, {}, { priorities: ['chest'] }).r;
  eq(sw.answer, 'swap', 'swap: top priority trained yesterday');
  ok(sw.reasons.some(x => x.code === 'PRIORITY_NOT_RECOVERED'), 'swap reason PRIORITY_NOT_RECOVERED', sw.reasons);

  // Planned lift inside its window -> swap with PLANNED_IN_WINDOW, and it is avoided.
  const hp = history(T, { until: add(T, -3) }).concat([sess(add(T, -2), ['lateral-raise'])]);
  const pw = ready(hp, T, { planned: ['lateral-raise'] }).r;
  ok(pw.answer === 'swap' && pw.reasons.some(x => x.code === 'PLANNED_IN_WINDOW'), 'swap: planned lift inside its window', pw.reasons);
  eq(pw.modifiers.avoid['lateral-raise'], 'IN_WINDOW', 'planned lift in window is avoided');

  // REMOVED RULES (step 1): CONSECUTIVE_LIMIT (rest) and SECOND_DAY_IN_A_ROW (pull back). Days in a
  // row are a fact on the card and nothing else.
  const hc = history(T, { until: add(T, -4) }).concat([sess(add(T, -3), A), sess(add(T, -2), B), sess(add(T, -1), Cc)]);
  const cs = ready(hc, T);
  ok(cs.state.consecutive === 3 && !cs.r.reasons.some(x => x.code === 'CONSECUTIVE_LIMIT' || x.code === 'SECOND_DAY_IN_A_ROW'), 'days in a row fire no rule', cs.r.reasons);
  ok(cs.r.facts.some(f => f.code === 'IN_A_ROW' && f.value === 4), 'days in a row stay on the card as a fact', cs.r.facts);
  eq(P.resolveConfig({}).maxConsecutiveDays, 7, 'maxConsecutiveDays defaults to 7 (kept for compatibility)');

  // Rest still comes from real signals: feel low plus two fatigue signals (rep drop-off on two lifts
  // in the last session, and low intake).
  const hr = history(T, { until: add(T, -3) }).concat([sess(add(T, -1), A, { reps: [10, 6, 5] })]);
  const rin = { feel: 'low', intake: { kcal: 1000, floor: 2500 } };
  const rs = ready(hr, T, rin).r;
  eq(rs.answer, 'rest', 'rest: low feel with drop-off and low intake');
  ok(rs.reasons.some(x => x.code === 'LOW_FEEL_AND_FATIGUE'), 'rest reason LOW_FEEL_AND_FATIGUE');

  // restMode 'lighter' never says rest.
  const lt = ready(hr, T, rin, { restMode: 'lighter' }).r;
  ok(lt.answer === 'pull_back' && lt.lighter && lt.reasons.some(x => x.code === 'LIGHTER_INSTEAD_OF_REST'), 'restMode lighter turns rest into a lighter session', lt);
  ok(['train', 'pull_back', 'swap', 'rest'].indexOf(lt.answer) >= 0, 'answer is one of the four');
}

// ---- 3. Session generator -------------------------------------------------------------
function today(sessions, day, c, input) {
  return P.planToday({ sessions, catalogue: CAT, today: day, config: c || {}, readinessInput: input || {} });
}
{
  // Never inside a lift's window: every item's daysSince >= its effective earliest.
  for (let i = 0; i < 10; i++) {
    const day = add(T, i);
    const h = history(day);
    const out = today(h, day);
    out.session.items.forEach(it => {
      const l = out.state.lifts[it.id];
      ok(l.daysSince == null || l.daysSince >= it.window.earliest, `no lift inside its window (${day} ${it.id})`, { ds: l.daysSince, w: it.window });
    });
  }

  // Leg block first when legs are under their floor, gone when they are met.
  const noLegs = history(T, { until: add(T, -3) });           // legs only in weeks 1-3, so 0 in the last 7 days
  const s1 = today(noLegs, T).session;
  ok(s1.legBlock && s1.items[0].block === 'legs', 'leg block first when legs are under floor', s1.items.map(i => i.id));
  ok(s1.items.filter(i => i.block === 'legs').every(i => i.prescription.rirCap >= cfg.rirCap.legs), 'leg block capped at the legs RIR');
  const legDone = noLegs.concat([sess(add(T, -3), ['leg-press', 'leg-extension', 'leg-curl', 'romanian-deadlift'], { reps: [10, 10, 10, 10] })]);
  const s2 = today(legDone, T).session;
  ok(!s2.legBlock, 'no leg block when legs met their floor', s2.items.map(i => i.id));

  // Never-logged lift is not chosen while staples exist.
  ok(!s1.items.some(i => i.id === 'never-done-press'), 'a never-logged lift is not chosen over staples');

  // Time budget: a 35-minute budget drops the lowest-value items and fits.
  const tight = today(noLegs, T, { sessionMinutes: 35 }).session;
  const loose = today(noLegs, T, { sessionMinutes: 120 }).session;
  ok(tight.minutes <= 35, 'time budget respected', tight.minutes);
  ok(tight.dropped.length > 0, 'time budget drops items');
  const keptMin = Math.min.apply(null, tight.items.map(i => i.value));
  ok(tight.dropped.every(d => d.value <= keptMin + 1e-9), 'dropped items are the lowest value', { dropped: tight.dropped, keptMin });
  ok(loose.items.length >= tight.items.length, 'a bigger budget keeps at least as much');

  // Rest answer gives an empty session; lighter gives fewer sets, more RIR.
  const hr = history(T, { until: add(T, -3) }).concat([sess(add(T, -1), A, { reps: [10, 6, 5] })]);
  const rin = { feel: 'low', intake: { kcal: 1000, floor: 2500 } };
  const r = today(hr, T, {}, rin);
  ok(r.session.rest && r.session.items.length === 0, 'rest answer -> no session');
  const lt = today(hr, T, { restMode: 'lighter' }, rin);
  ok(!lt.session.rest && lt.session.lighter && lt.session.items.length <= 4 && !lt.session.legBlock, 'lighter session is short, no leg block', lt.session.items.map(i => i.id));

  // Every item carries a reason code and a reason sentence.
  ok(s1.items.every(i => i.reasons.length && i.reasonText), 'every item has reasons');
}

// ---- 4. Double progression ----------------------------------------------------------
{
  const mk = (sets, rir, pattern, equipment) => ({ info: { pattern: pattern || 'compound', equipment: equipment || 'barbell' },
    lastTop: { kg: sets[0].kg, reps: sets[0].reps, bw: false, date: '2026-01-01' }, lastSets: sets, lastRir: rir });
  const s = n => Array.from({ length: 3 }, () => ({ kg: 60, reps: n }));
  const up = P.prescribe(mk(s(10), 2), cfg, 2, 3, false);
  ok(up.rule === 'ADD_LOAD' && up.kg === 62.5 && up.reps === 6, 'top of range -> add load, back to bottom', up);
  const reps = P.prescribe(mk([{ kg: 60, reps: 8 }, { kg: 60, reps: 8 }, { kg: 60, reps: 7 }], 2), cfg, 2, 3, false);
  ok(reps.rule === 'ADD_REPS' && reps.kg === 60 && reps.reps === 9, 'inside range at same RIR -> one more rep', reps);
  const fail = P.prescribe(mk([{ kg: 60, reps: 9 }, { kg: 60, reps: 8 }], 0), cfg, 2, 3, false);
  ok(fail.kg === 60 && fail.reps === 7 && fail.rule === 'HOLD', 'from failure to RIR 2 -> same load, reps you can do 2 short', fail);
  const db = P.prescribe(mk([{ kg: 12, reps: 15 }, { kg: 12, reps: 15 }], 1, 'isolation', 'dumbbell'), cfg, 1, 3, false);
  ok(db.kg === 14 && db.reps === 10, 'dumbbell steps 2 kg', db);
  const fresh = P.prescribe({ info: { pattern: 'isolation', equipment: 'cable' }, lastTop: null, lastSets: [] }, cfg, 1, 3, false);
  ok(fresh.rule === 'NEW' && fresh.kg === null, 'no history -> find a load');
}

// ---- 5. Week planner ----------------------------------------------------------------
function plan(sessions, day, n, c) {
  return P.planWeek({ sessions, catalogue: CAT, today: day, config: c || {}, daysPerWeek: n });
}
function validWeek(w, sessions, n, label) {
  const conf = P.resolveConfig({});
  const trainDays = w.days.filter(d => d.train);
  ok(trainDays.length === n, `${label}: ${n} training days`, trainDays.length);
  // No more than maxConsecutive in a row, counting the history into today.
  const trained = new Set(sessions.map(s => s.date).concat(trainDays.map(d => d.date)));
  let run = 0, worst = 0;
  for (let i = -7; i < 7; i++) { const d = add(w.from, i); if (trained.has(d)) { run++; worst = Math.max(worst, run); } else run = 0; }
  ok(worst <= conf.maxConsecutiveDays || sessions.some(s => s.date >= add(w.from, -conf.maxConsecutiveDays)), `${label}: no run longer than ${conf.maxConsecutiveDays}`, worst);
  // Each session fits the budget; lifts never repeat inside their window across the week.
  const last = {};
  sessions.forEach(s => s.exercises.forEach(x => { last[x.id] = s.date; }));
  trainDays.forEach(d => {
    ok(d.session.minutes <= conf.sessionMinutes, `${label}: ${d.date} fits the time budget`, d.session.minutes);
    d.session.items.forEach(it => {
      const gap = last[it.id] ? (Date.parse(d.date) - Date.parse(last[it.id])) / 864e5 : null;
      ok(gap == null || gap >= it.window.earliest, `${label}: ${it.id} on ${d.date} respects its window`, { gap, w: it.window.earliest });
    });
    d.session.items.forEach(it => { last[it.id] = d.date; });
  });
  // Version 2: a muscle may be the main target on two consecutive days, but only when the first
  // day left it recovered by the engine's rule (fatigue under recoveredBelow a day later). The
  // first day's own sets, decayed by 24 hours, are a lower bound on that fatigue.
  const TAU = g => ['quads', 'hamstrings', 'glutes', 'lowerBack', 'calves'].indexOf(g) >= 0 ? conf.fatigueTauHours.legs
    : ['chest', 'lats', 'upperBack', 'traps'].indexOf(g) >= 0 ? conf.fatigueTauHours.torso : conf.fatigueTauHours.small;
  const hitDay = {};
  trainDays.forEach(d => d.session.items.forEach(it => {
    const prev = hitDay[it.muscle];
    if (prev && prev.date !== d.date) {
      const gap = (Date.parse(d.date) - Date.parse(prev.date)) / 864e5;
      const left = (prev.session.muscles[it.muscle] || 0) * Math.exp(-24 / TAU(it.muscle));
      ok(gap >= conf.muscleMinGapDays || left < conf.recoveredBelow, `${label}: ${it.muscle} back-to-back only when recovered`, { gap, left });
    }
    hitDay[it.muscle] = d;
  }));
}
{
  const h = history(T, { until: add(T, -2) });
  [3, 4, 5].forEach(n => validWeek(plan(h, T, n), h, n, `${n}-day week`));
  const w4 = plan(h, T, 4);
  ['chest', 'lats', 'sideDelts'].forEach(g => {
    const s = w4.summary[g];
    ok(s && s.days >= 2 && s.lifts >= 2, `4-day week: ${g} twice, through two different lifts`, s);
  });
  ok(w4.legBlocks >= 1 && w4.legBlocks <= 2, '4-day week has one or two leg blocks', w4.legBlocks);

  // Asked for 5 days right after two days in a row: today must be rest, plan stays valid.
  const tired = h.concat([sess(add(T, -2), A), sess(add(T, -1), B)]);
  // (Changed in step 1: two days in a row no longer force rest, so today is a session.)
  const w5 = plan(tired, T, 5);
  ok(w5.days[0].train, 'after two consecutive days, today is still a training day');
  validWeek(w5, tired, w5.daysPerWeek, '5-day week after two in a row');

  // A missed day re-plans: plan today, skip it, plan tomorrow from what happened.
  const p0 = plan(h, T, 4);
  ok(p0.days[0].train, 'baseline plan trains today');
  const p1 = plan(h, add(T, 1), 4);               // nothing logged today
  validWeek(p1, h, 4, 'replan after a missed day');
  const p0first = p0.days[0].session.items.map(i => i.muscle);
  const p1first = (p1.days.find(d => d.train) || { session: { items: [] } }).session.items.map(i => i.muscle);
  ok(p0first.filter(g => ['chest', 'lats', 'sideDelts'].indexOf(g) >= 0).some(g => p1first.indexOf(g) >= 0),
    'the missed session\'s priority muscles move to the next training day', { p0first, p1first });

  // An extra day: he trained today although the plan said rest -> tomorrow respects the run.
  const extra = h.concat([sess(add(T, 1), Cc)]);
  const pe = plan(extra, add(T, 2), 4);
  validWeek(pe, extra, 4, 'replan after an extra day');
}

// ---- 6. Thin data falls back to defaults ------------------------------------------
{
  const tiny = [sess(add(T, -9), A), sess(add(T, -4), A)];
  const idx = P.buildIndex(tiny, CAT, T);
  const m = P.recoveryModel(idx, cfg);
  ok(m.global.source === 'default' && m.global.confidence === 'none' && m.global.value === cfg.liftWindow.earliest, 'thin data keeps the default lift window', m.global);
  ok(/default kept/.test(m.global.note), 'thin data says the default was kept', m.global.note);
  const win = P.effectiveWindow(m, cfg, 'bench-press', 'chest');
  ok(win.source === 'default' && win.earliest === cfg.liftWindow.earliest, 'effective window falls back to config');

  // learnFloor on synthetic observations: a clear effect with plenty of data is adopted,
  // the same effect on a small sample is not.
  const evs = (nShort, nLong, pShort, pLong) => {
    const out = [];
    for (let i = 0; i < nShort; i++) out.push({ gapLift: 1 + (i % 3), pr: i < nShort * pShort });
    for (let i = 0; i < nLong; i++) out.push({ gapLift: 4 + (i % 6), pr: i < nLong * pLong });
    return out;
  };
  const big = P.learnFloor(evs(60, 150, 0.2, 0.5), 'gapLift', [2, 3, 4, 5], 3, cfg.learning);
  ok(big.source === 'learned' && big.value === 4 && (big.confidence === 'high' || big.confidence === 'medium'), 'clear effect on enough data is learned', big);
  const small = P.learnFloor(evs(8, 12, 0.2, 0.5), 'gapLift', [2, 3, 4, 5], 3, cfg.learning);
  ok(small.source === 'default' && small.value === 3 && small.confidence === 'none', 'same effect on a small sample is not adopted', small);
  const weak = P.learnFloor(evs(40, 120, 0.38, 0.42), 'gapLift', [2, 3, 4, 5], 3, cfg.learning);
  ok(weak.source === 'default' && weak.confidence === 'low', 'a weak difference is reported but not adopted', weak);
  const floorGuard = P.learnFloor(evs(60, 150, 0.2, 0.5).map(e => ({ gapLift: e.gapLift === 1 ? 1 : e.gapLift, pr: e.pr })), 'gapLift', [2], 3, cfg.learning);
  ok(floorGuard.value >= cfg.learning.hardFloorDays, 'learned value never under the hard floor');
}

// ---- 7. Determinism ---------------------------------------------------------------
{
  const h = history(T, { until: add(T, -2) });
  const a = JSON.stringify(plan(h, T, 4).days);
  const b = JSON.stringify(plan(h, T, 4).days);
  ok(a === b, 'same input, same week plan');
  const shuffled = P.planWeek({ sessions: h.slice().reverse(), catalogue: CAT.slice().reverse(), today: T, config: {}, daysPerWeek: 4 });
  ok(JSON.stringify(shuffled.days) === a, 'input order does not change the plan',
    JSON.parse(a).map((d, i) => d.train ? d.session.items.map(x => x.id + ':' + x.sets).join(',') + ' VS ' + (shuffled.days[i].session ? shuffled.days[i].session.items.map(x => x.id + ':' + x.sets).join(',') : '-') : '').filter(Boolean));
  const t1 = JSON.stringify(today(h, T).session), t2 = JSON.stringify(today(h, T).session);
  ok(t1 === t2, 'same input, same session');
}

// ---- 8. Alternatives, volume adjustment, calendar linking, nudge log -----------------
{
  const h = history(T, { until: add(T, -3) });
  const out = today(h, T);
  const alts = P.alternatives('lateral-raise', { state: out.state, index: out.index, config: {}, model: out.model, readiness: out.readiness }, 3);
  ok(alts.length >= 2 && alts.every(a => a.id !== 'lateral-raise'), 'alternatives exclude the lift itself', alts);
  ok(alts[0].sameFamily && out.state.lifts[alts[0].id].info.primary === 'sideDelts', 'first alternative trains the same muscle with the same movement', alts[0]);

  // Volume adjustment on hand-built states.
  const st = (verdicts, done, drops) => {
    const lifts = {}, byLift = {};
    verdicts.forEach((v, i) => {
      const id = 'x' + i;
      lifts[id] = { id, info: { primary: 'chest' }, verdict: v, lastDate: add(T, -2) };
      byLift[id] = [0, 1, 2].map(k => ({ date: add(T, -2 - 3 * k), sets: drops ? [{ kg: 50, reps: 10 }, { kg: 50, reps: 5 }] : [{ kg: 50, reps: 10 }, { kg: 50, reps: 10 }], rir: 1 }));
    });
    const muscles = {};
    C.MUSCLE_GROUPS.forEach(g => { muscles[g] = { target: { min: 0, aim: 0, max: 0 }, done: 0 }; });
    muscles.chest = { target: { min: 12, aim: 14, max: 20 }, done: done };
    return { index: { today: T, byLift }, state: { lifts, muscles } };
  };
  const addCase = st(['progressing', 'progressing'], 15, false);
  eq(P.adjustVolume(addCase.index, addCase.state, {}).muscles.chest.to, 16, 'progressing cleanly with the aim met adds a set step');
  const remCase = st(['regressing', 'regressing'], 15, false);
  eq(P.adjustVolume(remCase.index, remCase.state, {}).muscles.chest.to, 12, 'two regressing lifts remove a set step');
  const dropCase = st(['stalled'], 15, true);
  eq(P.adjustVolume(dropCase.index, dropCase.state, {}).muscles.chest.action, 'REMOVE', 'repeated rep loss removes a set step');
  const holdCase = st(['progressing'], 8, false);
  eq(P.adjustVolume(holdCase.index, holdCase.state, {}).muscles.chest.action, 'HOLD', 'aim not reached -> hold');

  // Calendar linking.
  const rdl = P.linkCandidates('Barbell RDL — FIRST, free bar', CAT);
  ok(rdl.length && rdl[0].id === 'romanian-deadlift', 'calendar "Barbell RDL — notes" links to Romanian deadlift', rdl);
  const pec = P.linkCandidates('Pec deck', CAT);
  ok(pec[0] && pec[0].id === 'machine-chest-fly' && pec[0].score === 100, 'alias match scores 100', pec);
  const inc = P.linkCandidates('Incline DB press', CAT);
  ok(inc[0] && inc[0].id === 'incline-dumbbell-press', 'abbreviations expand (DB -> dumbbell)', inc);
  ok(P.linkCandidates('Zercher carry', CAT).length === 0, 'unrelated name offers nothing');
  const lp = P.linkCandidates('Cable pulldown', CAT);
  ok(lp.length >= 2 && lp[0].score >= lp[1].score, 'candidates are ranked', lp);

  // Nudge log.
  const days = [add(T, -3), add(T, -2), add(T, -1)];
  const recs = days.map(d => {
    const o = today(h.filter(s => s.date < d), d);
    return P.nudgeRecord(o.readiness, o.session);
  });
  recs[1].advised.answer = 'rest';
  const sessions = h.concat([sess(add(T, -2), A)]);
  const sc = P.scoreNudges(recs, sessions, CAT);
  const r2 = sc.rows.find(r => r.date === add(T, -2));
  ok(r2.answerFollowed === false && r2.followed === false, 'advised rest but trained -> not followed', r2);
  const r1row = sc.rows.find(r => r.date === add(T, -1));
  ok(r1row.answerFollowed === null, 'non-rest advice on a rest day is not judged', r1row);
  ok(typeof sc.followed.days === 'number' && typeof sc.notFollowed.days === 'number', 'groups report sample sizes');
  ok(recs.every(r => r.date && r.advised && Array.isArray(r.advised.lifts)), 'nudge records have the documented shape');
}

// ---- 13. Available weekdays -------------------------------------------------------------
// He trains Monday to Friday only: nothing may land on a weekend, a weekend day answers
// "rest" even in lighter mode, and five weekdays do not fit a two-in-a-row limit.
{
  const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  ok(!P.validateConfig({ availableWeekdays: ['Funday'] }).ok, 'unknown weekday rejected');
  ok(!P.validateConfig({ availableWeekdays: [] }).ok, 'empty weekday list rejected');
  ok(P.validateConfig({ availableWeekdays: WD }).ok, 'Monday to Friday validates');
  const h = history(T, { until: add(T, -2) });          // last session on the Saturday before
  const c = { availableWeekdays: WD };
  [3, 4].forEach(n => {
    const w = plan(h, T, n, c);
    const tr = w.days.filter(d => d.train);
    ok(tr.length === n, `weekdays only: ${n} training days`, tr.length);
    ok(tr.every(d => WD.indexOf(d.weekday) >= 0), `weekdays only: ${n}-day week has no weekend session`, tr.map(d => d.weekday));
  });
  const five = plan(h, T, 5, c);
  ok(five.days.filter(d => d.train).every(d => WD.indexOf(d.weekday) >= 0), '5 asked, weekdays only: still no weekend session');
  // (Changed in step 1: the old 2-in-a-row cap reduced this to 4 with a warning.)
  ok(five.daysPerWeek === 5 && !five.warnings.some(x => x.code === 'DAYS_REDUCED'),
     'Monday to Friday with 5 asked plans 5, no reduction', { n: five.daysPerWeek, w: five.warnings });
  ok(five.days.filter(d => d.train).map(d => d.weekday).join() === 'Mon,Tue,Wed,Thu,Fri', 'the five days are Monday to Friday', five.days.map(d => d.weekday + d.train));
  const allFive = plan(h, T, 5, { availableWeekdays: WD, maxConsecutiveDays: 5 });
  ok(allFive.daysPerWeek === 5, 'raising the in-a-row limit allows all five weekdays', allFive.daysPerWeek);
  const sat = add(T, 5);
  const wk = plan(h, sat, 4, c);
  ok(wk.days[0].train === false && wk.days[1].train === false, 'planning from a Saturday: Saturday and Sunday stay empty',
     wk.days.slice(0, 2).map(d => d.weekday + ':' + d.train));
  ok(wk.days.filter(d => d.train).every(d => WD.indexOf(d.weekday) >= 0), 'planning from a Saturday: sessions fall on weekdays');
  const today = P.planToday({ sessions: h, catalogue: CAT, today: sat, config: { availableWeekdays: WD, restMode: 'lighter' } });
  ok(today.readiness.answer === 'rest' && today.readiness.reasons.some(r => r.code === 'NOT_A_TRAINING_DAY'),
     'a day off answers rest even in lighter mode', today.readiness.answer);
  ok(today.session.rest === true && today.session.items.length === 0, 'a day off has no session');
  ok(today.readiness.headline === 'Not a training day' && /Saturday/.test(today.readiness.sentence), 'the card names the day off',
     { h: today.readiness.headline, s: today.readiness.sentence });
  const all = plan(h, T, 4, {});
  ok(all.days.filter(d => d.train).length === 4, 'default (all seven days) still plans four days');
}

// ---- App glue: settings form, days-since rows, swap ------------------------------------
{
  const d = RAW.appSettings(null);
  ok(d.ok, 'app settings: nothing stored is valid', d.errors);
  eq(d.settings.priorities, ['chest', 'sideDelts', 'lats', 'forearms'], 'app settings: default priorities');
  eq(d.settings.availableWeekdays, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], 'app settings: default weekdays Mon to Fri');
  ok(d.config.restMode === 'lighter' && d.config.sessionMinutes === 90 && d.config.daysPerWeek.preferred === 5,
     'app settings: lighter, 90 min, 5 days', d.config);
  eq(d.config.priorities.map(p => p.weight), [1.5, 1.4, 1.3, 1.2], 'app settings: priority weights 1.5, 1.4, 1.3, 1.2');
  ok(d.config.legWeight === 1 && d.config.maintenanceWeight === 1, 'other muscles weigh 1.0');
  eq(RAW.SESSION_LENGTHS, [60, 75, 90, 120], 'session lengths 60 / 75 / 90 / 120');
  // Yesterday's stored shape still loads: 3 priorities, 75 minutes, 4 days.
  const old = RAW.appSettings({ priorities: ['chest', 'lats', 'sideDelts'], daysPerWeek: 4, availableWeekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], restMode: 'lighter', sessionMinutes: 75 });
  ok(old.ok && old.settings.priorities.length === 3 && old.config.sessionMinutes === 75, 'a stored 3-priority, 75-minute setting still loads', old.errors);
  eq(old.config.priorities.map(p => p.weight), [1.5, 1.4, 1.3], 'a stored 3-priority list gets the first three weights');
  ok(RAW.appSettings({ priorities: ['chest', 'sideDelts', 'lats', 'forearms'] }).ok, 'four priorities are accepted, forearms among them');
  eq(d.config.availableWeekdays, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], 'app settings: engine config gets the weekdays');
  const order = P.appSettings({ availableWeekdays: ['Fri', 'Mon'] });
  eq(order.settings.availableWeekdays, ['Mon', 'Fri'], 'app settings: weekdays are put in week order');
  const bad = (s, re, name) => { const r = RAW.appSettings(s); ok(!r.ok && r.errors.some(x => re.test(x)), name, r.errors); };
  bad({ priorities: ['chest', 'chest'] }, /once/, 'app settings: a duplicate priority is refused');
  bad({ priorities: ['quads'] }, /cannot be a priority/, 'app settings: a leg muscle is refused as a priority');
  bad({ priorities: [] }, /at least one/, 'app settings: no priority is refused');
  bad({ priorities: ['chest', 'lats', 'sideDelts', 'biceps', 'triceps'] }, /at most four/, 'app settings: five priorities are refused');
  bad({ daysPerWeek: 6 }, /3, 4 or 5/, 'app settings: 6 days a week is refused');
  bad({ availableWeekdays: [] }, /at least one weekday/, 'app settings: no weekdays is refused');
  bad({ availableWeekdays: ['Mon', 'Tue'] }, /at least 5 weekdays/, 'app settings: two weekdays for the default 5 days is refused');
  bad({ sessionMinutes: 10 }, /20 to 240/, 'app settings: a 10-minute session is refused');
  bad({ restMode: 'nap' }, /rest day is due/, 'app settings: an unknown rest mode is refused');
  ok(P.appSettings({ priorities: ['lats', '', null] }).settings.priorities.length === 1, 'app settings: blank priority slots are dropped');

  const h = history(T);
  const t = P.planToday({ sessions: h, catalogue: CAT, today: T, config: d.config });
  const rows = P.daysSinceRows(t.state, d.config);
  eq(rows.slice(0, 5).map(r => r.label), ['Chest', 'Side delts', 'Lats', 'Forearms', 'Legs'], 'days since: priorities in order, then legs');
  ok(rows.every(r => ['bad', 'warn', 'ok', 'info'].indexOf(r.tone) >= 0 && r.width > 0 && r.width <= 1), 'days since: tones and widths are in range', rows);
  const chest = t.state.muscles.chest;
  ok(rows[0].days === chest.daysSince, 'days since: chest row reads the week state', { row: rows[0], state: chest.daysSince });
  const legsRow = rows[4];
  const legMax = Math.max(t.state.muscles.quads.daysSince, t.state.muscles.hamstrings.daysSince);
  ok(legsRow.days === legMax, 'days since: legs is the later of quads and hamstrings', { row: legsRow, legMax });
  ok(rows.slice(5).every(r => r.behind >= 1), 'days since: extra rows are muscles behind their aim', rows.slice(4));
  const empty = P.planToday({ sessions: [], catalogue: CAT, today: T, config: d.config });
  const er = P.daysSinceRows(empty.state, d.config);
  ok(er[0].days === null && er[0].tone === 'info' && er[0].width === 1, 'days since: never trained reads as overdue', er[0]);

  // The first upper-body item, from T on, that has another lift for the same muscle.
  let item = null;
  for (let i = 0; i < 5 && !item; i++) {
    const tt = P.planToday({ sessions: h, catalogue: CAT, today: add(T, i), config: d.config });
    item = tt.session.items.filter(x => x.block !== 'legs' && P.alternatives(x.id,
      { index: tt.index, state: tt.state, readiness: tt.readiness, config: d.config, model: tt.model }, 3).length)[0] || null;
    if (item) Object.assign(t, tt);
  }
  ok(!!item, 'swap: there is an upper-body item to swap');
  if (item) {
    const alts = P.alternatives(item.id, { index: t.index, state: t.state, readiness: t.readiness, config: d.config, model: t.model }, 3);
    ok(alts.length > 0, 'swap: the item has alternatives', { item: item.id, muscle: item.muscle, items: t.session.items.map(x => x.id) });
    const s = P.swapItem(item, alts[0].id, { state: t.state, config: d.config });
    ok(s.id === alts[0].id && s.sets === item.sets && s.prescription.rirCap === item.prescription.rirCap && s.muscle === item.muscle,
       'swap: same sets, cap and muscle, new lift', s);
    ok(s.swappedFrom.id === item.id && /swapped in for/.test(s.reasonText), 'swap: remembers what it replaced', s.reasonText);
    ok(item.id !== s.id, 'swap: the original item is not mutated');
    ok(P.swapItem(item, 'no-such-lift', { state: t.state, config: d.config }) === null, 'swap: an unknown lift returns null');
  }
}

// ---- Calendar link: alias saved on the chosen lift -------------------------------------
{
  const name = 'Barbell RDL — FIRST, free bar';
  ok(C.matchExercise('Barbell RDL', CAT) === null, 'link: the calendar name does not match before linking');
  const top = P.linkCandidates(name, CAT)[0];
  const cat2 = P.linkAlias(CAT, top.id, name);
  ok(cat2 && cat2 !== CAT, 'link: a new catalogue comes back');
  const rec = cat2.find(c => c.id === top.id);
  ok(rec.aliases.indexOf('Barbell RDL') >= 0, 'link: the bare calendar name is the alias, notes dropped', rec.aliases);
  ok(CAT.find(c => c.id === top.id).aliases.indexOf('Barbell RDL') < 0, 'link: the input catalogue is untouched');
  const m = C.matchExercise('Barbell RDL', cat2);
  ok(m && m.exercise.id === top.id, 'link: after linking, the calendar name matches that lift', m && m.exercise.id);
  const again = P.linkAlias(cat2, top.id, 'barbell rdl');
  ok(again.find(c => c.id === top.id).aliases.length === rec.aliases.length, 'link: linking the same wording twice adds nothing');
  ok(P.linkAlias(CAT, 'no-such-id', name) === null && P.linkAlias(CAT, top.id, '  ') === null, 'link: unknown id or empty name returns null');
}

// ---- Calendar-week counting (weekStart) and short-day top-up ----------------------------
{
  const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  ok(!P.validateConfig({ weekStart: 'Xyz' }).ok && P.validateConfig({ weekStart: 'Mon' }).ok, 'weekStart: validated');
  // A heavy chest end to the previous week (Thu and Fri before Monday T).
  const h = history(T).filter(s => s.date < add(T, -4)).concat([
    sess(add(T, -4), ['bench-press', 'incline-dumbbell-press', 'machine-chest-fly', 'lat-pulldown'], { reps: [10, 9, 8, 8] }),
    sess(add(T, -3), ['machine-chest-fly', 'never-done-press', 'cable-lateral-raise'])]);
  const cfgOf = (ws, min) => P.resolveConfig({ availableWeekdays: WD, restMode: 'lighter', weekStart: ws, sessionMinutes: min || 75 });
  const stateOn = (day, ws) => { const ix = P.buildIndex(h, CAT, day, {}); return P.weekState(ix, cfgOf(ws), null); };
  const monCal = stateOn(T, 'Mon'), monRoll = stateOn(T, null);
  ok(monRoll.muscles.chest.done >= 10, 'weekStart null: Monday counts last week\'s chest sets', monRoll.muscles.chest.done);
  ok(Object.keys(monCal.muscles).every(g => monCal.muscles[g].done === 0), 'weekStart Mon: nothing is done yet on Monday');
  ok(monCal.muscles.chest.deficit === 14, 'weekStart Mon: Monday chest deficit is the whole aim', monCal.muscles.chest.deficit);
  ok(monCal.muscles.chest.daysSince === monRoll.muscles.chest.daysSince, 'weekStart Mon: days since a muscle still looks across the week boundary');
  const wedCal = stateOn(add(T, 2), 'Mon');
  ok(wedCal.range.from === T && wedCal.range.to === add(T, 1), 'weekStart Mon: Wednesday counts Monday and Tuesday only', wedCal.range);
  const plan = (ws, min) => P.planWeek({ sessions: h, catalogue: CAT, today: T, config: cfgOf(ws, min), daysPerWeek: 4 });
  const roll = plan(null), cal = plan('Mon'), cal90 = plan('Mon', 90);
  const chestOf = w => (w.summary.chest || { planned: 0 }).planned;
  // Without decay, a rolling week after a heavy chest week plans clearly less chest; with the
  // age decay (default), the old sessions fade out and the rolling plan comes within 2 sets.
  const flat = P.planWeek({ sessions: h, catalogue: CAT, today: T, config: Object.assign(cfgOf(null), { debtDecay: false }), daysPerWeek: 4 });
  ok(chestOf(cal) >= chestOf(flat) + 3, 'weekStart Mon: plans clearly more chest than an undecayed rolling week', { flat: chestOf(flat), cal: chestOf(cal) });
  ok(chestOf(roll) >= chestOf(cal) - 2, 'rolling with decay: last week\'s chest fades, so chest is planned nearly in full', { roll: chestOf(roll), cal: chestOf(cal) });
  // Within one set of the minimum of 12: bench press was done last Thursday, and version 2 allows
  // one flat barbell press in 7 days and one incline press a session, which caps this fixture.
  ok(chestOf(cal90) >= 11, 'weekStart Mon: with time for it, chest comes within a set of its minimum', chestOf(cal90));
  [roll, cal, cal90].forEach((w, k) => {
    ok(w.days.every(d => !d.train || WD.indexOf(d.weekday) >= 0), `weekStart plan ${k}: weekdays only`);
    // Lift window: no planned lift repeats inside its own earliest-repeat window.
    const last = {};
    h.forEach(s => s.exercises.forEach(x => { last[x.id] = s.date; }));
    let bad = null;
    w.days.filter(d => d.train).forEach(d => d.session.items.forEach(it => {
      const prev = last[it.id];
      const gap = prev ? (Date.parse(d.date) - Date.parse(prev)) / 864e5 : 99;
      if (gap < it.window.earliest) bad = bad || { id: it.id, date: d.date, gap, earliest: it.window.earliest };
      last[it.id] = d.date;
    }));
    ok(!bad, `weekStart plan ${k}: no lift repeats inside its window`, bad);
    let inARow = 0, worst = 0;
    w.days.forEach(d => { inARow = d.train ? inARow + 1 : 0; worst = Math.max(worst, inARow); });
    ok(worst <= 5, `weekStart plan ${k}: no run beyond the five weekdays`, worst);
  });
  // Short day, built directly: every priority and leg muscle trained yesterday (not
  // recovered), every maintenance muscle recovered and already at its floor of 4.
  const t = P.planToday({ sessions: history(T), catalogue: CAT, today: T, config: { weekStart: 'Mon' } });
  const st = JSON.parse(JSON.stringify(t.state));
  Object.keys(st.muscles).forEach(g => {
    const m = st.muscles[g];
    if (m.kind === 'priority' || m.kind === 'legs') { m.daysSince = 0; m.fatigue = 8; }
    else if (m.kind === 'maintenance') { m.daysSince = 4; m.done = m.target.aim; m.deficit = 0; }
  });
  const c3 = P.resolveConfig({ weekStart: 'Mon' });
  const rd = { answer: 'train', modifiers: { rirExtra: 0, setsDelta: 0, avoid: {}, lighter: false } };
  const short = P.generateSession({ index: t.index, state: st, readiness: rd, config: c3, model: t.model });
  const tops = short.items.filter(it => it.reasons.some(r => r.code === 'SHORT_DAY_TOP_UP'));
  ok(tops.length > 0, 'short day: recovered maintenance muscles top it up', short.items.map(i => i.id + ':' + i.reasons[0].code));
  ok(short.items.every(it => st.muscles[it.muscle].kind === 'maintenance'), 'short day: nothing unrecovered is added', short.items.map(i => i.muscle));
  ok(Object.keys(short.muscles).every(g => st.muscles[g].kind !== 'maintenance' || st.muscles[g].done + short.muscles[g] <= st.muscles[g].target.max + 4),
     'short day: top-up stays near the band', short.muscles);
  const lighterShort = P.generateSession({ index: t.index, state: st, readiness: Object.assign({}, rd, { modifiers: Object.assign({}, rd.modifiers, { lighter: true }) }), config: c3, model: t.model });
  ok(!lighterShort.items.some(it => it.reasons.some(r => r.code === 'SHORT_DAY_TOP_UP')), 'short day: a lighter session is never topped up');
}

// ---- Step 1: test openers, rising reps, five consecutive days --------------------------
{
  const mk = (date, id, sets, rir) => ({ date, deload: false, exercises: [{ id, name: id, rir, sets: sets.map(([kg, reps]) => ({ kg, reps })) }] });
  // 40x2 then 30x10,10,9: the first set is a test opener (2 < half of 10) and is not a working set.
  const ix = RAW.buildIndex([mk('2026-02-20', 'bench-press', [[40, 2], [30, 10], [30, 10], [30, 9]], 0)], CAT, T);
  eq(ix.byLift['bench-press'][0].sets.map(s => s.reps), [10, 10, 9], 'a first set under half of set 2 is dropped from the history');
  const st = RAW.liftState(ix, 'bench-press', P.resolveConfig({}));
  ok(st.lastTop && st.lastTop.kg === 30, 'the test opener is never the top set', st.lastTop);
  ok(st.dropoff.applicable && st.dropoff.rawDropoff === 0.1, 'drop-off is measured from the first real set (10 to 9)', st.dropoff);
  // Exactly half is a working set.
  const ix2 = RAW.buildIndex([mk('2026-02-20', 'bench-press', [[30, 5], [30, 10], [30, 9]], 1)], CAT, T);
  eq(ix2.byLift['bench-press'][0].sets.length, 3, 'a first set of exactly half set 2 is kept');
  // Rising reps (11, 12, 13) is a cold first set, not fatigue.
  const ix3 = RAW.buildIndex([mk('2026-02-20', 'bench-press', [[30, 11], [30, 12], [30, 13]], 2)], CAT, T);
  const st3 = RAW.liftState(ix3, 'bench-press', P.resolveConfig({}));
  ok(st3.dropoff.rawDropoff <= 0, 'rising reps do not read as drop-off', st3.dropoff);
  // A last session full of test openers and a real 10, 9, 8 drop of 20 percent: no drop-off signal.
  const hd = history(T, { until: add(T, -3) }).concat([{ date: add(T, -1), deload: false, exercises: A.map(id => ({ id, name: id, rir: 0,
    sets: [{ kg: 80, reps: 2 }, { kg: 30, reps: 10 }, { kg: 30, reps: 9 }, { kg: 30, reps: 8 }] })) }]);
  const rd = ready(hd, T).r;
  ok(!rd.reasons.some(x => x.code === 'REP_DROPOFF'), 'openers do not create a rep drop-off signal', rd.reasons.map(x => x.code));
  // Prescription ignores the opener: 30 kg, not 80 kg.
  const rx = RAW.prescribe(RAW.liftState(RAW.buildIndex(hd, CAT, T), 'bench-press', P.resolveConfig({})), P.resolveConfig({}), 2, 3, false);
  ok(rx.kg != null && rx.kg <= 32.5, 'prescription ignores a test opener', rx);
  // Without the rule a 6 -> 3 drop would fire it: real drop-off still counts.
  const hz = history(T, { until: add(T, -3) }).concat([{ date: add(T, -1), deload: false, exercises: A.map(id => ({ id, name: id, rir: 1,
    sets: [{ kg: 30, reps: 10 }, { kg: 30, reps: 6 }, { kg: 30, reps: 5 }] })) }]);
  ok(ready(hz, T).r.reasons.some(x => x.code === 'REP_DROPOFF'), 'a real 10 to 5 drop-off still pulls back');

  // Five consecutive weekdays: a week planned Monday to Friday, days in a row never reduce it.
  const WD5 = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  const w = P.planWeek({ sessions: history(T, { until: add(T, -2) }), catalogue: CAT, today: T, config: { availableWeekdays: WD5 }, daysPerWeek: 5 });
  eq(w.days.filter(d => d.train).map(d => d.weekday), WD5, 'five days asked, Monday to Friday available: five days planned');
  ok(w.days.filter(d => d.train).every(d => d.readiness.answer !== 'rest'), 'no rest answer inside the five-day run', w.days.map(d => d.train && d.readiness.answer));
  eq(w.warnings, [], 'no reduction warning');
}

// ---- Step 1: calendar names resolve to the lift he has logged ---------------------------
{
  const ex = (id, name, aliases) => ({ id, name, aliases: aliases || [] });
  const CATN = [
    ex('incline-barbell-press', 'Incline Barbell Press'),
    ex('incline-barbell-press-smith-machine', 'Incline Barbell Press (Smith Machine)'),
    ex('squat', 'Squat'),
    ex('smith-machine-squat', 'Smith Machine Squat'),
    ex('dumbbell-lateral-raise', 'Dumbbell Lateral Raise'),
    ex('seated-lateral-raises-dumbbell', 'Seated Lateral Raises (Dumbbell)'),
    ex('standing-lateral-raise-dumbbell', 'Standing Lateral Raise (Dumbbell)'),
    ex('overhead-triceps-extension-cable', 'Overhead Triceps Extension (Cable)'),
    ex('triceps-overhead-extension-single-hand', 'Triceps Overhead Extension (Single Hand)'),
    ex('bench-press', 'Bench press', ['bench']),
    ex('incline-bench-press', 'Incline bench press', ['incline bench', 'incline barbell press'])   // seed alias, not his choice
  ];
  const day = (date, ids) => ({ date, exercises: ids.map(id => ({ id, sets: [{ kg: 20, reps: 10 }] })) });
  const wk = [];
  const log = (id, n, startOff) => { for (let i = 0; i < n; i++) wk.push(day(add('2026-01-01', startOff + i * 3), [id])); };
  log('incline-barbell-press-smith-machine', 5, 0);
  log('smith-machine-squat', 4, 1);
  log('seated-lateral-raises-dumbbell', 6, 2);
  log('standing-lateral-raise-dumbbell', 3, 20);
  log('triceps-overhead-extension-single-hand', 6, 40);
  log('overhead-triceps-extension-cable', 1, 70);
  log('bench-press', 3, 5);
  const H = RAW.liftHistory(wk);
  eq(H['seated-lateral-raises-dumbbell'].sessions, 6, 'liftHistory counts sessions per lift');
  const res = n => RAW.resolveCalendarName(n, CATN, H);
  eq(res('Incline Barbell Press (Smith)').id, 'incline-barbell-press-smith-machine', 'Incline Barbell Press (Smith) -> the Smith lift he logged');
  ok(res('Incline Barbell Press (Smith)').auto && res('Incline Barbell Press (Smith)').hasHistory, 'an automatic redirect is flagged and has history');
  ok(res('Incline Barbell Press').id === 'incline-barbell-press-smith-machine' || res('Incline Barbell Press (Smith)').id === 'incline-barbell-press-smith-machine', 'a seeded alias does not count as an owner link');
  eq(res('Squat (Smith or free bar)').id, 'smith-machine-squat', 'Squat (Smith or free bar) -> Smith Machine Squat');
  eq(res('DB Lateral Raises').id, 'seated-lateral-raises-dumbbell', 'DB Lateral Raises -> the dumbbell raise with the most sessions');
  eq(res('Overhead Triceps Extension').id, 'overhead-triceps-extension-cable', 'a near-exact match that has history is kept, even with 1 session');
  eq(res('Bench').id, 'bench-press', 'a match with history is left alone');
  // Tie on sessions goes to the most recently logged.
  const tie = wk.concat([day('2026-05-01', ['standing-lateral-raise-dumbbell']), day('2026-05-02', ['standing-lateral-raise-dumbbell']), day('2026-05-03', ['standing-lateral-raise-dumbbell'])]);
  eq(RAW.resolveCalendarName('DB Lateral Raises', CATN, RAW.liftHistory(tie)).id, 'standing-lateral-raise-dumbbell', 'a 6-6 tie goes to the lift logged most recently');
  // A lift with no history anywhere stays on its own match and gets the link control.
  const none = RAW.resolveCalendarName('Squat', CATN, {});
  ok(none.id === 'squat' && !none.hasHistory && !none.auto, 'no history anywhere: stays on the catalogue match, hasHistory false');
  ok(!RAW.resolveCalendarName('Cable Crunch Special', CATN, H).matched, 'an unknown name stays unmatched');
  // An owner link always wins over automatic matching.
  const linked = RAW.linkAlias(CATN, 'standing-lateral-raise-dumbbell', 'DB Lateral Raises');
  const lr = RAW.resolveCalendarName('DB Lateral Raises', linked, H);
  ok(lr.id === 'standing-lateral-raise-dumbbell' && lr.linked && !lr.auto, 'a link he made wins over the history rule', lr);
  const linkedEmpty = RAW.linkAlias(CATN, 'incline-barbell-press', 'Incline Barbell Press (Smith)');
  eq(RAW.resolveCalendarName('Incline Barbell Press (Smith)', linkedEmpty, H).id, 'incline-barbell-press', 'a link to a lift with no history still wins');
  eq(RAW.resolveCalendarName('x', CATN, null).matched, false, 'resolveCalendarName tolerates no history');
}

// ---- 14. Version 2: safety rules, lower slot, bone loading, debt, fatigue, phase ------------
// specs/08c-planner-v2.md, build steps 2 and 3, and the lowerFrequency setting (16 Nov 2026).
{
  const CAT2 = CAT.concat([
    { id: 'overhead-press', name: 'Standing overhead barbell press', aliases: [] },
    { id: 'deadlift', name: 'Deadlift', aliases: [] },
    { id: 'smith-rdl', name: 'Smith machine Romanian deadlift', aliases: [], muscles: { hamstrings: 1, glutes: 0.5, lowerBack: 0.3 }, pattern: 'compound' },
    { id: 'smith-machine-squat', name: 'Smith machine squat', aliases: [], muscles: { quads: 1, glutes: 0.5 }, pattern: 'compound' }
  ]);
  const one = (date, id, kg, reps) => ({ date, deload: false, exercises: [{ id, name: id, rir: 2, sets: [{ kg, reps: reps || 8 }, { kg, reps: reps || 8 }] }] });
  const X = add(T, 14);

  // Load-jump fixtures from the handoff: every one warns, so the planner holds the load.
  const cap = (hist, id, kg) => RAW.capLoad(RAW.buildIndex(hist, CAT2, X, {}), id, kg, {});
  const lp = cap([one(add(X, -7), 'leg-press', 160)], 'leg-press', 180);
  ok(lp.held && lp.kg < 180 && lp.check.severity !== 'warn', 'load jump: leg press 160 to 180 in a week is held', lp);
  const ohp = cap([one(add(X, -7), 'overhead-press', 30)], 'overhead-press', 40);
  ok(ohp.held && ohp.kg < 40 && ohp.check.severity !== 'warn', 'load jump: overhead press 30 to 40 is held', ohp);
  const dl1 = cap([one(add(X, -7), 'deadlift', 80)], 'deadlift', 91.5);
  ok(dl1.held && dl1.kg < 91.5, 'load jump: deadlift 80 to 91.5 is held', dl1);
  const dl2 = cap([one(add(X, -14), 'deadlift', 80), one(add(X, -7), 'deadlift', 91.5)], 'deadlift', 101.5);
  ok(dl2.held && dl2.kg < 101.5, 'load jump: deadlift 91.5 to 101.5 is held', dl2);
  const fine = cap([one(add(X, -7), 'leg-press', 160)], 'leg-press', 162.5);
  ok(!fine.held && fine.kg === 162.5, 'load jump: one step up passes untouched', fine);

  // Classification.
  const info = id => RAW.describeLift(CAT2.find(c => c.id === id));
  ok(RAW.isAxialLift(info('smith-machine-squat'), 60) && RAW.isAxialLift(info('romanian-deadlift'), 60), 'bone: squats and free-bar RDL count as loaded');
  ok(!RAW.isAxialLift(info('leg-press'), 200) && !RAW.isAxialLift(info('smith-rdl'), 80), 'bone: leg press and Smith RDL do not count');
  ok(RAW.isAxialLift(info('overhead-press'), 40) && !RAW.isAxialLift(info('overhead-press'), 35), 'bone: standing overhead press counts from 40 kg');

  // The lower slot: one lower compound, first, at most one accessory, quad drill note.
  const LC = ['leg-press', 'romanian-deadlift', 'smith-machine-squat', 'deadlift', 'smith-rdl'];
  const h = history(T);
  const w = RAW.planWeek({ sessions: h, catalogue: CAT2, today: T, config: { priorities: LEGACY_PRIORITIES }, daysPerWeek: 5 });
  const train = w.days.filter(d => d.train);
  train.forEach(d => {
    const its = d.session.items;
    const lc = its.filter(it => LC.indexOf(it.id) >= 0);
    ok(lc.length <= 1, `lower slot: at most one lower compound on ${d.date}`, lc.map(i => i.id));
    if (lc.length) {
      ok(its[0].id === lc[0].id, `lower slot: the lower compound is first on ${d.date}`, its.map(i => i.id));
      ok(its.filter(it => it.block === 'legs').length <= 2, `lower slot: one accessory at most on ${d.date}`);
      ok(d.session.notes.some(n => n.code === 'QUAD_DRILL'), `lower slot: quad drill note on ${d.date}`);
    }
    ok(its.filter(it => it.block !== 'legs').every(it => ['quads', 'hamstrings', 'glutes', 'lowerBack', 'calves'].indexOf(RAW.describeLift(CAT2.find(c => c.id === it.id) || { id: it.id }).primary) < 0),
       `lower slot: no lower lift outside the slot on ${d.date}`);
    ok(its.filter(it => it.movement === 'press-incline').length <= 1, `chest: one incline press at most on ${d.date}`);
    ok(its.every(it => it.id !== 'smith-rdl'), `back: never a Smith machine RDL on ${d.date}`);
    its.filter(it => it.id === 'leg-extension').forEach(it => ok(it.prescription.rirCap >= 2 && it.rules.indexOf('KNEE_EXT_2_SHORT') >= 0, 'knee: leg extension stops 2 short'));
    its.filter(it => it.id === 'leg-press').forEach(it => ok(it.rules.indexOf('FEET_HIGH') >= 0, 'knee: leg press says feet high'));
  });
  const lowerDays = train.filter(d => d.session.items.some(it => LC.indexOf(it.id) >= 0)).map(d => d.date);
  for (let i = 1; i < lowerDays.length; i++) ok((Date.parse(lowerDays[i]) - Date.parse(lowerDays[i - 1])) / 864e5 >= 3, 'twice weekly: lower slots at least 3 days apart', lowerDays);
  // Flat barbell press: once in any 7 days, across history and plan.
  const benchDates = h.filter(s => s.exercises.some(x => x.id === 'bench-press')).map(s => s.date)
    .concat(train.filter(d => d.session.items.some(it => it.id === 'bench-press')).map(d => d.date)).filter(d => d >= add(T, -6)).sort();
  for (let i = 1; i < benchDates.length; i++) if (benchDates[i] >= T) ok((Date.parse(benchDates[i]) - Date.parse(benchDates[i - 1])) / 864e5 >= 7, 'chest: a planned flat barbell press is 7 days after the last', benchDates);

  // lowerFrequency: weekly and fortnightly.
  const lowerIn = (hist, freq) => RAW.planWeek({ sessions: hist, catalogue: CAT2, today: T, config: { priorities: LEGACY_PRIORITIES, lowerFrequency: freq }, daysPerWeek: 5 })
    .days.filter(d => d.train && d.session.items.some(it => LC.indexOf(it.id) >= 0)).length;
  const recentLegs = history(T, { legs: false }).concat([sess(add(T, -5), ['leg-press', 'leg-curl'])]);
  ok(lowerIn(recentLegs, 'twiceWeekly') >= 1, 'twice weekly: legs 5 days ago, a lower slot this week');
  ok(lowerIn(recentLegs, 'weekly') <= 1, 'weekly: at most one lower slot in the week');
  ok(lowerIn(recentLegs, 'fortnightly') === 0, 'fortnightly: legs 5 days ago, no lower slot this week');
  const oldLegs = history(T, { legs: false }).concat([sess(add(T, -15), ['leg-press', 'leg-curl'])]);
  ok(lowerIn(oldLegs, 'fortnightly') === 1, 'fortnightly: legs 15 days ago, exactly one lower slot');
  ok(RAW.targetFor('quads', RAW.resolveConfig({ lowerFrequency: 'fortnightly' })).aim === 1.5, 'fortnightly: the quads floor scales to a quarter');
  ok(!RAW.validateConfig({ lowerFrequency: 'daily' }).ok, 'lowerFrequency: unknown value rejected');
  const as = RAW.appSettings({ lowerFrequency: 'fortnightly', phase: 'cut' });
  ok(as.ok && as.config.lowerFrequency === 'fortnightly' && as.config.phase === 'cut', 'app settings: lower frequency and phase reach the engine', as.errors);
  ok(!RAW.appSettings({ lowerFrequency: 'daily' }).ok && !RAW.appSettings({ phase: 'shred' }).ok, 'app settings: bad lower frequency or phase refused');
  ok(RAW.APP_DEFAULTS.lowerFrequency === 'twiceWeekly' && RAW.APP_DEFAULTS.phase === 'bulk', 'app defaults: twice a week, bulk');

  // Bone loading: when it is due, the slot takes a loaded lift over a familiar leg press.
  const withRdl = history(T, { legs: false }).concat([
    sess(add(T, -40), ['romanian-deadlift', 'leg-curl']), sess(add(T, -33), ['romanian-deadlift', 'leg-curl']),
    sess(add(T, -26), ['romanian-deadlift', 'leg-curl']), sess(add(T, -19), ['leg-press', 'leg-curl']), sess(add(T, -12), ['leg-press', 'leg-curl'])]);
  const bt = RAW.planToday({ sessions: withRdl, catalogue: CAT2, today: T, config: { priorities: LEGACY_PRIORITIES } });
  const slot = bt.session.items.filter(it => LC.indexOf(it.id) >= 0)[0];
  ok(slot && RAW.isAxialLift(RAW.describeLift(CAT2.find(c => c.id === slot.id)), slot.prescription.kg), 'bone: no loaded lift in 7 days, the lower slot is a loaded lift', slot && slot.id);
  ok(slot && slot.rules.indexOf('BONE_WEEK') >= 0, 'bone: the card says why', slot && slot.rules);
  ok(bt.readiness.facts.some(f => f.code === 'BONE_LOADING' && /0 of 2/.test(f.label)), 'bone: the card shows 0 of 2 this week', bt.readiness.facts.map(f => f.label));
  ok(slot && slot.rules.indexOf('RETURN_EASY') >= 0 && slot.prescription.kg < slot.prescription.last.kg, 'long gap: the lower lift comes back a step lighter', slot && slot.prescription);
  // Smith RDL as the only hinge: the free-bar lift is put on the books and may be offered.
  const smithOnly = history(T, { legs: false }).concat([sess(add(T, -20), ['smith-rdl']), sess(add(T, -13), ['smith-rdl']), sess(add(T, -6), ['smith-rdl'])]);
  const so = RAW.planWeek({ sessions: smithOnly, catalogue: CAT2.filter(c => c.id !== 'romanian-deadlift'), today: T, config: { priorities: LEGACY_PRIORITIES }, daysPerWeek: 5 });
  ok(so.days.every(d => !d.train || d.session.items.every(it => it.id !== 'smith-rdl')), 'back: Smith RDL history, still never suggested');

  // Missed Wednesday: the lower slot moves to Thursday.
  const wed = add(T, 2);
  const hm = history(T, { legs: false }).concat([sess(add(T, -6), ['leg-press', 'leg-curl']), sess(T, A), sess(add(T, 1), B)]);
  const mw = RAW.planWeek({ sessions: hm, catalogue: CAT2, today: wed, config: { priorities: LEGACY_PRIORITIES }, trainDays: [1, 2] });
  ok(mw.days[1].train && mw.days[1].session.items.some(it => LC.indexOf(it.id) >= 0), 'missed Wednesday: the lower slot moves to Thursday', mw.days[1].session.items.map(i => i.id));

  // Targets: phase and the arms ceiling.
  ok(RAW.targetFor('chest', RAW.resolveConfig({ priorities: ['chest'], phase: 'cut' })).aim === 10.5, 'phase: a cut lowers the chest aim to 75%');
  ok(RAW.targetFor('chest', RAW.resolveConfig({ priorities: ['chest'], phase: 'maintain' })).aim === 12.6, 'phase: maintain lowers it to 90%');
  ok(!RAW.validateConfig({ phase: 'shred' }).ok, 'phase: unknown value rejected');
  const fa = RAW.targetFor('forearms', RAW.resolveConfig({ priorities: ['forearms'] }));
  ok(fa.max <= 12 && fa.aim <= 12, 'arms: a priority forearm aim stays under the 12-set ceiling', fa);

  // Debt decays with age; fatigue decays with time; whole-body fatigue can pull back.
  const ixA = RAW.buildIndex([sess(add(T, -1), ['bench-press'])], CAT, T, {});
  const ixB = RAW.buildIndex([sess(add(T, -6), ['bench-press'])], CAT, T, {});
  const sA = RAW.weekState(ixA, RAW.resolveConfig({}), null), sB = RAW.weekState(ixB, RAW.resolveConfig({}), null);
  ok(Math.abs(sB.muscles.chest.done - 0.4 * sA.muscles.chest.done) < 0.11, 'debt: a session 6 days ago counts 0.4 of yesterday\'s', [sA.muscles.chest.done, sB.muscles.chest.done]);
  ok(sA.muscles.chest.fatigue > sB.muscles.chest.fatigue && sB.muscles.chest.fatigue > 0, 'fatigue: decays with time', [sA.muscles.chest.fatigue, sB.muscles.chest.fatigue]);
  ok(sA.wholeBody > 0, 'fatigue: whole-body total is reported', sA.wholeBody);
  const heavy = RAW.planToday({ sessions: history(T), catalogue: CAT, today: T, config: { priorities: LEGACY_PRIORITIES, readiness: { wholeBodyHigh: 1 } } });
  ok(heavy.readiness.reasons.some(r => r.code === 'WHOLE_BODY_FATIGUE') && heavy.readiness.answer !== 'train', 'fatigue: over the whole-body line, pull back', heavy.readiness.answer);
  // The template: a lift in the calendar's sessions wins a tie.
  const tp = RAW.planToday({ sessions: history(T), catalogue: CAT, today: T, config: { priorities: LEGACY_PRIORITIES }, template: ['machine-lateral-raise'] });
  const side = tp.session.items.filter(it => it.muscle === 'sideDelts')[0];
  ok(!side || side.reasons.some(r => r.code === 'TEMPLATE') || side.id === 'machine-lateral-raise' || tp.state.lifts['machine-lateral-raise'].daysSince < 3, 'template: a calendar lift is preferred', side && side.id);
}

// ---- 15. Same muscle, different lift (bug report 26 Nov 2026) -----------------------------
// Cable lateral raises on Monday must stop any side-delt lift on Tuesday, however long ago that
// other lift was done: recovery belongs to the muscle, not the lift.
{
  const hh = history(T).filter(s => s.date < add(T, -1)).concat([
    sess(add(T, -60), ['machine-lateral-raise']),
    sess(add(T, -1), ['cable-lateral-raise', 'cable-lateral-raise'].slice(0, 1).concat(['seated-cable-row']))]);
  hh[hh.length - 1].exercises[0].sets.push({ kg: 7, reps: 10 });            // 4 sets of cable laterals
  const tt = P.planToday({ sessions: hh, catalogue: CAT, today: T, config: {} });
  const m = tt.state.muscles.sideDelts;
  ok(m.daysSinceDirect === 1 && m.lastDirect.names.indexOf('Cable lateral raise') >= 0, 'same muscle: yesterday\'s cable laterals are side delts\' last session', m.lastDirect);
  ok(!P.isRecovered(m, P.resolveConfig({})), 'same muscle: side delts are not recovered the next day, even with little fatigue left', { fatigue: m.fatigue });
  ok(tt.session.items.every(it => it.muscle !== 'sideDelts'), 'same muscle: no side-delt lift the day after', tt.session.items.map(i => i.id));
  const tw = P.planToday({ sessions: hh, catalogue: CAT, today: add(T, 1), config: {} });
  const sd = tw.session.items.filter(it => it.muscle === 'sideDelts')[0];
  ok(!sd || /side delts last trained 2 days ago/.test(sd.reasonText), 'same muscle: the reason names the muscle\'s last session', sd && sd.reasonText);
}

// ---- 16. Replay of the real log, 23 Dec 2026 ---------------------------------------------
{
  const cfg = P.resolveConfig({});
  const mk = (reps, verdict) => ({ info: { pattern: 'compound', equipment: 'barbell' }, verdict: verdict, lastRir: 0,
    lastTop: { kg: 60, reps: reps[0], bw: false }, lastSets: reps.map(r => ({ kg: 60, reps: r })) });
  // Range 6-10, cap 2: 7 reps to failure is one short of 6 with 2 left.
  const near = P.prescribe(mk([7, 6], 'progressing'), cfg, 2, 3, false);
  ok(near.kg === 60 && near.reps === 6 && near.rule !== 'LIGHTEN', 'one rep under the range holds the load', near);
  ok(P.prescribe(mk([6, 5], 'progressing'), cfg, 2, 3, false).rule === 'LIGHTEN', 'two reps under still lightens');
  ok(P.prescribe(mk([7, 6], 'regressing'), cfg, 2, 3, false).rule === 'LIGHTEN', 'a regressing lift still lightens');
  ok(P.prescribe(mk([7, 6], 'progressing'), cfg, 3, 3, false).rule === 'LIGHTEN', 'a pull-back day still lightens');

  // Two regressing lifts: an alarm among 4 rated lifts, noise among 19.
  const lifts = (reg, prog) => { const o = {};
    for (let i = 0; i < reg + prog; i++) o['l' + i] = { id: 'l' + i, name: 'L' + i, verdict: i < reg ? 'regressing' : 'progressing', lastRealDate: add(T, -3) };
    return o; };
  const ix = { today: T, sessions: [] };
  const sig = (reg, prog) => RAW.fatigueSignals(ix, { lifts: lifts(reg, prog) }, cfg);
  ok(sig(2, 2).regressingWide === true, 'regressing signal: 2 of 4 lifts counts');
  ok(sig(3, 16).regressingWide === false, 'regressing signal: 3 of 19 lifts does not');
  ok(sig(5, 15).regressingWide === true, 'regressing signal: 5 of 20 lifts counts');
  ok(sig(3, 16).regressing.length === 3, 'regressing signal: the lifts themselves are still listed and avoided');
}

// ---- 17. Trains to failure, legs once a week, lifts he actually picks (23 Dec 2026) --------
{
  const cfgF = P.resolveConfig({});
  const plan = (sessions, o) => P.planToday(Object.assign({ sessions, catalogue: CAT, today: T }, o || {}));
  const zero = history(T, { rir: 0 }), two = history(T, { rir: 2 });
  const styleOf = ss => RAW.failureStyle(RAW.buildIndex(ss, CAT, T), cfgF);

  // Detection.
  ok(styleOf(zero).on && styleOf(zero).share === 1, 'failure: every lift at 0 turns it on', styleOf(zero));
  ok(!styleOf(two).on && !styleOf(history(T, { rir: 1 })).on, 'failure: 1 or 2 in reserve leaves it off');
  ok(!styleOf(zero.slice(0, 2)).on, 'failure: two sessions are not enough to call it');
  ok(!styleOf(zero.map(s => Object.assign({}, s, { exercises: s.exercises.map(x => Object.assign({}, x, { rir: null })) }))).on, 'failure: no RIR recorded, never on');
  ok(!styleOf(zero.map(s => Object.assign({}, s, { deload: true }))).on && !styleOf(zero.map(s => Object.assign({}, s, { planned: true }))).on, 'failure: deload and planned sessions do not count');
  const mixed = share => { let k = 0; return zero.map(s => Object.assign({}, s, { exercises: s.exercises.map(x => Object.assign({}, x, { rir: (k++ % 10) < share * 10 ? 0 : 2 })) })); };
  ok(!styleOf(mixed(0.6)).on, 'failure: 60% at 0 does not turn it on', styleOf(mixed(0.6)));
  ok(styleOf(mixed(0.9)).on, 'failure: 90% at 0 does');
  // Hysteresis: on, then a stretch at 60%, stays on; a stretch at 2 turns it off.
  const later = (ss, n, f) => ss.map((s, i) => i < ss.length - n ? s : Object.assign({}, s, { exercises: s.exercises.map((x, j) => Object.assign({}, x, { rir: f(j) })) }));
  ok(styleOf(later(zero, 7, j => j % 5 < 3 ? 0 : 1)).on, 'failure: a stretch at 60% does not turn it off');
  ok(!styleOf(later(zero, 8, () => 2)).on, 'failure: a stretch with reps left turns it off');

  // Wording and targets for the whole session.
  const pf = plan(zero), pr = plan(two);
  ok(pf.session.failure === true && pr.session.failure === false, 'failure: the session says which style it was written for');
  ok(pf.session.items.length > 0 && pf.session.items.every(it => !/stop \d/.test(it.prescription.text)), 'failure: no "stop N short" anywhere', pf.session.items.map(i => i.prescription.text));
  ok(pf.session.items.filter(it => !it.block).every(it => /to failure$/.test(it.prescription.text) && it.prescription.rirCap === 0 && it.sets <= 3), 'failure: upper lifts read "to failure", at most 3 sets', pf.session.items.map(i => i.prescription.text));
  ok(pf.session.items.every(it => it.notes.every(n => !/^stop /.test(n))), 'failure: the notes never order a stop');
  ok(pr.session.items.every(it => /stop \d short$/.test(it.prescription.text) && !it.prescription.failureStyle), 'reserve: wording unchanged', pr.session.items.map(i => i.prescription.text));

  // The prescription itself. Barbell compound, range 6-10, step 2.5.
  const L = (reps, o) => Object.assign({ info: { id: 'x', name: 'Bench press', primary: 'chest', pattern: 'compound', equipment: 'barbell' }, verdict: 'progressing', lastRir: 0,
    lastTop: { kg: 80, reps: reps[0], bw: false, date: T }, lastSets: reps.map(r => ({ kg: 80, reps: r })) }, o || {});
  const rx = (l, cap) => P.prescribe(l, cfgF, cap || 0, 3, false, true);
  const a = rx(L([7, 6, 5]));
  ok(a.kg === 80 && a.reps === 8 && a.toFailure && a.text === '3 × 8 at 80kg, to failure', 'failure: one more rep than last time', a);
  const b = rx(L([10, 7, 5]));
  ok(b.rule === 'ADD_LOAD' && b.kg === 82.5 && b.reps === 9, 'failure: a true max of 10 adds load though later sets fell, with the reps that max predicts', b);
  ok(P.prescribe(L([10, 7, 5]), cfgF, 2, 3, false).rule !== 'ADD_LOAD', 'reserve: the same sets still do not add load');
  ok(rx(L([5, 4, 3])).rule !== 'LIGHTEN' && rx(L([2, 2])).rule === 'LIGHTEN', 'failure: lighter only when far under the range');
  ok(rx(L([10, 7], { verdict: 'regressing' })).kg === 80, 'failure: a regressing lift does not add load');
  const c = rx(L([6, 6], { lastRir: 2 }));
  ok(c.trueMax === 8 && c.reps === 8, 'failure: reps he left last time count towards the max', c);
  ok(rx(L([7, 6]), 1).text === '3 × 7 at 80kg, ideally 1 left', 'failure: a reserve is a suggestion', rx(L([7, 6]), 1).text);
  ok(/fail at around 6/.test(rx(L([7], { lastTop: null })).text), 'failure: a new lift asks for a load he fails at');
  const bw = rx(L([12], { info: { pattern: 'compound', equipment: 'bodyweight' }, lastTop: { kg: 0, reps: 12, bw: true, date: T }, lastSets: [{ kg: 0, reps: 12, bw: true }] }));
  ok(bw.reps === 13 && /at bw, to failure/.test(bw.text), 'failure: bodyweight goes for one more rep', bw);

  // Safety: leg extension keeps 2 and loaded lower lifts keep a suggestion; pull-back drops a set.
  const swapF = P.swapItem(Object.assign({}, pf.session.items[0], { block: 'legs', pattern: 'isolation' }), 'leg-extension', { state: pf.state, index: pf.index, config: cfgF, model: pf.model, readiness: pf.readiness });
  ok(swapF.prescription.rirCap === 2 && /ideally 2 left/.test(swapF.prescription.text) && swapF.notes.some(n => /knee/.test(n)), 'failure: leg extension still suggests 2 left', swapF.prescription.text);
  const rdl = P.swapItem(Object.assign({}, pf.session.items[0], { block: 'legs', pattern: 'compound' }), 'romanian-deadlift', { state: pf.state, index: pf.index, config: cfgF, model: pf.model, readiness: pf.readiness });
  ok(rdl.prescription.rirCap === 2 && !/failure/.test(rdl.prescription.text), 'failure: a deadlift is never sent to failure', rdl.prescription.text);
  const low = plan(zero, { readinessInput: { feel: 'low', planned: ['bench-press'] } });
  ok(low.readiness.modifiers.setsDelta === -1 && low.session.items.every(it => it.prescription.rirCap >= 1 && it.sets <= 2 && !/stop \d/.test(it.prescription.text)), 'failure: a pull-back day takes a set off and suggests a rep left', low.session.items.map(i => i.prescription.text));
  const lowR = plan(zero, { readinessInput: { feel: 'low' } }).readiness;
  ok(lowR.answer !== 'pull_back' || /One set fewer/.test(lowR.sentence), 'failure: the pull-back sentence says one set fewer', lowR.sentence);
  ok(low.changes.some(x => x.kind === 'cap' && /one set fewer/.test(x.text)), 'failure: the change list says the same', low.changes);
  ok(plan(two, { readinessInput: { feel: 'low' } }).readiness.modifiers.setsDelta === 0, 'reserve: a pull-back day keeps its sets');
  // Reps falling 40% set to set is normal at failure and a signal otherwise.
  const steep = rir => { const h = history(T, { rir }); h.push(sess(add(T, -1), ['bench-press', 'lat-pulldown', 'face-pull'], { rir, reps: [10, 8, 6] })); return RAW.fatigueSignals(RAW.buildIndex(h, CAT, T), RAW.weekState(RAW.buildIndex(h, CAT, T), cfgF, null), cfgF); };
  ok(!steep(0).dropoffHigh && steep(2).dropoffHigh, 'failure: a 40% rep drop is not a fatigue signal, with reps in reserve it is');
  const fat = ss => plan(ss).state.muscles.chest.fatigue;
  ok(fat(zero) > fat(two), 'failure: the same sets leave more fatigue');

  // Legs once a week: offered for two sessions per 7 days once due, no growing debt.
  const upper = [A, B, Cc].map(x => x.slice());
  const legsAgo = (n, trainedDays) => history(add(T, -n), {}).concat([sess(add(T, -n), ['leg-press', 'leg-curl'])],
    trainedDays.map((k, i) => sess(add(T, -k), upper[i % 3]))).sort((x, y) => x.date < y.date ? -1 : 1);
  const leg = (ss, freq) => plan(ss, { config: { lowerFrequency: freq || 'weekly' } });
  const l5 = leg(legsAgo(5, [3])), l8 = leg(legsAgo(8, [5, 3])), l9 = leg(legsAgo(9, [5, 1])), l10 = leg(legsAgo(10, [5, 2, 1])), l14 = leg(legsAgo(14, [12, 9, 5, 3]));
  ok(!l5.session.legBlock && l5.session.lowerOffer.status === 'notDue' && l5.session.lowerOffer.next === add(T, 2), 'weekly legs: 5 days ago, not due', l5.session.lowerOffer);
  ok(l8.session.legBlock && l8.session.lowerOffer.status === 'due', 'weekly legs: 8 days ago and not offered yet, offered today', l8.session.lowerOffer);
  ok(l9.session.legBlock && l9.session.lowerOffer.status === 'due', 'weekly legs: passed over once, still offered next session', l9.session.lowerOffer);
  ok(!l10.session.legBlock && l10.session.lowerOffer.status === 'passed' && l10.session.lowerOffer.next === add(T, 4), 'weekly legs: passed over twice, so no repeat until next week', l10.session.lowerOffer);
  ok(l14.session.legBlock, 'weekly legs: two weeks on, offered again', l14.session.lowerOffer);
  ok(l8.session.items.filter(i => i.block === 'legs' && i.pattern === 'compound').length === 1, 'weekly legs: one lower compound');
  const wk = P.planWeek({ sessions: legsAgo(8, [5, 3]), catalogue: CAT, today: T, daysPerWeek: 5, config: { lowerFrequency: 'weekly' } });
  ok(wk.legBlocks === 1, 'weekly legs: exactly one leg session in the week plan', wk.legBlocks);
  ok([l8, l9, l14].every(p => p.state.muscles.quads.target.aim === 3 && p.state.muscles.quads.deficit <= 3), 'weekly legs: the shortfall never grows past one week');
  const legRow = p => P.daysSinceRows(p.state, P.resolveConfig({ lowerFrequency: 'weekly' })).find(r => r.label === 'Legs');
  ok(legRow(l9).tone === 'ok' && legRow(l9).behind === 0 && legRow(l14).behind === 0, 'weekly legs: up to 14 days reads as on plan', [legRow(l9), legRow(l14)]);
  ok(!l9.readiness.facts.some(f => /of 2 bone/.test(f.label)), 'weekly legs: no daily "0 of 2 bone-loading lifts"');
  ok(leg(legsAgo(9, [5, 1]), 'twiceWeekly').session.legBlock, 'twice weekly: still offered every session until done');

  // Lifts he picks. Same muscle, same history length; he moves from one pulldown to another.
  const H2 = [];
  for (let i = 0; i < 12; i++) H2.push(sess(add(T, -48 + i * 4), [i < 4 ? 'cable-pulldown-v-bar' : 'lat-pulldown', 'bench-press', 'lateral-raise']));
  const ixH = RAW.buildIndex(H2, CAT, T), hb = RAW.habitOf(ixH, cfgF);
  ok(hb['cable-pulldown-v-bar'].passed && !hb['lat-pulldown'].passed, 'habit: a lift skipped again and again is passed over', hb);
  ok(hb['lat-pulldown'].rate > hb['cable-pulldown-v-bar'].rate, 'habit: the lift he picks rates higher');
  const p2 = plan(H2);
  ok(p2.session.items.some(i => i.id === 'lat-pulldown') && !p2.session.items.some(i => i.id === 'cable-pulldown-v-bar'), 'habit: the passed-over lift is no longer suggested', p2.session.items.map(i => i.id));
  const alt = P.alternatives('lat-pulldown', { state: p2.state, index: p2.index, config: cfgF, model: p2.model, readiness: p2.readiness }, 5);
  ok(alt.some(x => x.id === 'cable-pulldown-v-bar' && x.available), 'habit: it is still in the swap list', alt);
  const back = H2.concat([sess(add(T, -4), ['cable-pulldown-v-bar'])]).filter((s, i) => i !== 11);
  ok(!RAW.habitOf(RAW.buildIndex(back, CAT, T), cfgF)['cable-pulldown-v-bar'].passed, 'habit: doing it once brings it back');
  ok(RAW.usualLifts(ixH, cfgF).lats === 1 && RAW.usualLifts(RAW.buildIndex(H2.slice(0, 3), CAT, T), cfgF).lats === undefined, 'habit: usual lifts per muscle, only from enough days');
  // Everything he likes is too recent: never an empty session while a priority muscle is ready.
  const H3 = H2.concat([sess(add(T, -2), ['lateral-raise', 'lat-pulldown', 'bench-press'])]);
  ok(plan(H3).session.items.length > 0, 'habit: retired lifts come back before a session is left empty');
  ok(!RAW.validateConfig({ failure: { onShare: 0.5, offShare: 0.6 } }).ok, 'config: failure thresholds must leave a gap');
  ok(RAW.nudgeRecord(pf.readiness, pf.session).advised.toFailure === true, 'nudge record: keeps the style');
}

console.log(`planner tests: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
