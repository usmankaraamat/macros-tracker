// state.js -- Protocol defaults, live targets, the built-in food DB, API-key
// storage, and the logical-day machinery (view/active date, close day).

// ---- CONSTANTS (protocol) ----
// PROTOCOL holds the authoritative defaults; live targets are user-overridable
// via Settings and persisted separately, so the protocol itself never mutates.
const PROTOCOL = { floor:1700, ceil:1900, p:120, penK:10, penP:10 };
// FLOOR/CEIL are the EFFECTIVE corridor the whole app reads. FLOOR_M/CEIL_M are the manual
// base the user set in Settings — kept separate so the adaptive goal can drive FLOOR/CEIL
// each day without ever overwriting (or persisting over) the hand-entered numbers.
let FLOOR = PROTOCOL.floor, CEIL = PROTOCOL.ceil;
let FLOOR_M = PROTOCOL.floor, CEIL_M = PROTOCOL.ceil;
// Goal drives the corridor off the adaptive TDEE. mode 'off' = manual corridor; otherwise
// corridor = TDEE + offset ± band. Presets set offset; 'custom' uses the stored offset.
let GOAL = { mode:'off', offset:0, band:100 };
const GOAL_OFFSET = { cut:-500, maintain:0, bulk:300 };   // 'custom' uses GOAL.offset
const GOAL_LABEL  = { cut:'lose weight', maintain:'maintain weight', bulk:'gain slowly', custom:'custom goal' };
function goalOffset(){ return GOAL.mode==='custom' ? (+GOAL.offset||0) : (GOAL_OFFSET[GOAL.mode]||0); }
// Suggested protein by goal (g per kg bodyweight): bulk leans lower, cut higher to spare muscle.
const GOAL_PROTEIN_PER_KG = { cut:2.2, maintain:1.8, bulk:1.6, custom:1.8, off:1.8 };
// Meal plan for bracketed intake pacing: the pace marker ramps around each meal time and
// sits flat between. Budgets are relative — they're scaled to the corridor centre — so the
// numbers just set the shape and timing. Empty = plain linear pacing. Synced with targets.
let MEAL_PLAN = [
  { t:'07:30', kcal:800, name:'Breakfast' },
  { t:'11:00', kcal:200, name:'Brunch' },
  { t:'14:00', kcal:800, name:'Lunch' },
  { t:'16:30', kcal:300, name:'Supper' },
  { t:'21:00', kcal:500, name:'Dinner' }
];
// Training schedule. split is Mon-first (index 0=Mon … 6=Sun); '' or 'Rest' = rest day.
// start/end are the workout window (editable in Settings). cycle drives the corridor to a
// bigger surplus on training days and a smaller one on rest days. autoLift opens the app
// on the Lift tab during that window instead of Today. Synced with targets.
let TRAIN = {
  split: ['Pull','Push','Legs','Upper · pull','Upper · push','Rest','Rest'],
  start:'18:00', end:'20:00', cycle:false, trainOffset:400, restOffset:0, autoLift:true
};
// Is the workout window open right now? Same PKT-shifted clock as the rest of the app, so
// "18:00" means the same 18:00 the coach line and the ledger day already use.
function tzOffsetMin(){ return -(new Date().getTimezoneOffset()); }
function inWorkoutWindow(){
  const now = new Date(Date.now() + tzOffsetMin()*60000);
  const wd = (now.getUTCDay()+6)%7;                       // Mon-first, matching TRAIN.split
  return LedgerCore.liftWindowOpen(TRAIN, wd, now.getUTCHours()*60 + now.getUTCMinutes());
}
const WEEKDAYS = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
function weekdayMon(ds){ const p=ds.split('-').map(Number); return (new Date(Date.UTC(p[0],p[1]-1,p[2])).getUTCDay()+6)%7; }
function splitForDate(ds){ return TRAIN.split[weekdayMon(ds)] || 'Rest'; }
function isTrainingDay(ds){ const s=splitForDate(ds); return !!s && s.trim().toLowerCase()!=='rest'; }
// Session planner settings (planner.js), stored raw as targets.planner so they sync with the
// rest of the bundle. null = the app defaults. A stored value that no longer validates (an
// older device, a hand-edited backup) falls back to the defaults rather than breaking Lift.
let PLANNER_SETTINGS = null;
function plannerSettings(){
  const r = LedgerPlanner.appSettings(PLANNER_SETTINGS);
  return r.ok ? r : Object.assign(LedgerPlanner.appSettings(null), { fallback: true, storedErrors: r.errors });
}
// Is this a day he trains on, for the morning greeting? The old weekly split wins when it names
// any training day; when it is all "Rest" (unused), the planner's weekdays decide instead.
function greetingTrainingDay(ds){
  if (TRAIN.split.some(s => LedgerCore.isTrainingSplit(s))) return isTrainingDay(ds);
  return plannerSettings().settings.availableWeekdays.indexOf(WEEKDAYS[weekdayMon(ds)]) >= 0;
}
// Today's corridor offset: cycled by day type when enabled, else the flat goal offset.
function effectiveOffset(date){
  const ds = date || VIEW_DATE || ACTIVE_DATE;
  if (TRAIN.cycle && GOAL.mode!=='off') return isTrainingDay(ds) ? (+TRAIN.trainOffset||0) : (+TRAIN.restOffset||0);
  return goalOffset();
}
// Protein floor, like the caps, can be a fixed gram value or a % of the calorie
// floor (at 4 kcal/g). P_TARGET is the resolved grams used everywhere downstream.
let P_CFG = {mode:'g', val:PROTOCOL.p};
let P_TARGET = PROTOCOL.p;
function computePTarget(){ P_TARGET = LedgerCore.resolvePTarget(P_CFG, FLOOR); }
// Optional caps: {mode:'g'|'pct', val}; val 0 = off. 'pct' = % of the calorie
// floor (the day is engineered to land there), converted at 4 kcal/g carb, 9 fat.
let C_CAP = {mode:'g', val:0}, F_CAP = {mode:'g', val:0};
function capGrams(cap, kcalPerG){ return LedgerCore.capGrams(cap, kcalPerG, FLOOR); }
// Maintenance calorie band (kcal/day) for the fat-change estimate. 0 = unset. Rides
// with the targets bundle so it persists and syncs across devices like the other goals.
let MAINT = {min:0, max:0};
// Body profile for the Mifflin-St Jeor BMR → TDEE. Also synced via the targets bundle.
let PROFILE = {sex:'male', age:0, height:0, activity:'moderate'};
// Weigh-ins before this date are ignored by the TDEE calibration. Switching between a
// deficit and a surplus moves 1-2kg of glycogen and water in the first week or two, and
// energy balance reads that as fat: a real +0.6 kg/wk of mostly water makes maintenance
// look ~600 kcal lower than it is, which then drags the adaptive corridor down with it.
// No estimator can spot that from the numbers alone, because the transition is a fact
// about your diet, not about the series. So it is declared, not inferred. '' = use all.
let TREND_START = '';
// Where the user is trying to end up. A map of {weight: kg, waist: cm, arm: cm, ...} —
// bodyweight plus any tape site — and an optional date they want to be there by. Only the
// targets actually set are ever projected, so an empty map costs nothing.
let GOAL_TARGETS = {};
let GOAL_TARGET_DATE = '';
// The meal engineer's three preferred foods. Each record carries its nutrient base
// so a USDA food remains available after a reload and while offline.
let TERN_DEFAULTS = [];
// Pin toggles (synced inside ledger_targets so every device shows the same layout).
// Default `calories` to true so the compact 1-line summary (no arc dial) is the default everywhere.
let PINS = { header:false, calories:true };
const ACTIVITY_MULT = {sedentary:1.2, light:1.375, moderate:1.55, active:1.725, athlete:1.9};
let INFLATE = 1 + PROTOCOL.penK/100, DEDUCT = 1 - PROTOCOL.penP/100;  // unweighed adjustments

function loadTargets(){
  try {
    const t = JSON.parse(localStorage.getItem('ledger_targets')||'null');
    if (t){ FLOOR=+t.floor||FLOOR; CEIL=+t.ceil||CEIL; FLOOR_M=FLOOR; CEIL_M=CEIL;
            if (t.pCfg) P_CFG={mode:t.pCfg.mode==='pct'?'pct':'g', val:+t.pCfg.val||PROTOCOL.p};
            else if (+t.p) P_CFG={mode:'g', val:+t.p};              // legacy grams-only
            if (t.cCap) C_CAP={mode:t.cCap.mode==='pct'?'pct':'g', val:+t.cCap.val||0};
            else if (+t.cMax) C_CAP={mode:'g', val:+t.cMax};        // legacy grams-only
            if (t.fCap) F_CAP={mode:t.fCap.mode==='pct'?'pct':'g', val:+t.fCap.val||0};
            else if (+t.fMax) F_CAP={mode:'g', val:+t.fMax};
            if (t.maint) MAINT={min:+t.maint.min||0, max:+t.maint.max||0};
            if (t.profile) PROFILE={sex:t.profile.sex==='female'?'female':'male', age:+t.profile.age||0,
                                    height:+t.profile.height||0, activity:ACTIVITY_MULT[t.profile.activity]?t.profile.activity:'moderate'};
            if (typeof t.trendStart === 'string') TREND_START = t.trendStart;
            if (t.goalTargets && typeof t.goalTargets === 'object') GOAL_TARGETS = t.goalTargets;
            if (typeof t.goalTargetDate === 'string') GOAL_TARGET_DATE = t.goalTargetDate;
            if (Array.isArray(t.ternDefaults)) TERN_DEFAULTS = t.ternDefaults.slice(0,3)
              .filter(x=>x&&typeof x.name==='string'&&x.base&&typeof x.base==='object')
              .map(x=>({name:x.name,base:x.base,source:String(x.source||'DB')}));
            if (t.goal) GOAL={mode:GOAL_LABEL[t.goal.mode]?t.goal.mode:'off', offset:+t.goal.offset||0, band:+t.goal.band>0?+t.goal.band:100};
            if (Array.isArray(t.mealPlan)) MEAL_PLAN = t.mealPlan.map(m=>({t:String(m.t||''), kcal:+m.kcal||0, name:String(m.name||'meal')}));
            if (t.train){ const tn=t.train;
              TRAIN = { split: Array.isArray(tn.split)&&tn.split.length===7 ? tn.split.map(s=>String(s||'Rest')) : TRAIN.split,
                        start:String(tn.start||'18:00'), end:String(tn.end||'20:00'),
                        cycle:!!tn.cycle, trainOffset:+tn.trainOffset||0, restOffset:+tn.restOffset||0,
                        // Absent in blobs written before auto-switch existed — default it ON
                        // rather than silently shipping the feature disabled.
                        autoLift: tn.autoLift !== false }; }
            PLANNER_SETTINGS = (t.planner && typeof t.planner === 'object') ? t.planner : null;
            if (t.pins && typeof t.pins === 'object'){
              PINS = { header: !!t.pins.header, calories: t.pins.calories !== false };
            } else {
              // Upgrading from v130 where pins were device-local only: keep calories pinned by
              // default (v130 auto-wrote 'false' on first load) and migrate header pin as-is.
              let h = false;
              try { h = localStorage.getItem('eatify.pin.header') === 'true'; } catch(e){}
              PINS = { header: h, calories: true };
            }
    } else {
      let h = false;
      try { h = localStorage.getItem('eatify.pin.header') === 'true'; } catch(e){}
      PINS = { header: h, calories: true };
    }
    const pn = JSON.parse(localStorage.getItem('ledger_pen')||'null');
    // pn.oilK / pn.oilF may still be present from before the oil tax was dropped; ignored.
    if (pn){ INFLATE = 1 + (+pn.k||0)/100; DEDUCT = 1 - (+pn.p||0)/100; }
  } catch(e){}
}
function saveTargets(){
  try { localStorage.setItem('ledger_targets', JSON.stringify({floor:FLOOR_M,ceil:CEIL_M,pCfg:P_CFG,cCap:C_CAP,fCap:F_CAP,maint:MAINT,profile:PROFILE,trendStart:TREND_START,goalTargets:GOAL_TARGETS,goalTargetDate:GOAL_TARGET_DATE,goal:GOAL,mealPlan:MEAL_PLAN,train:TRAIN,planner:PLANNER_SETTINGS,ternDefaults:TERN_DEFAULTS,pins:PINS})); } catch(e){}
  stampTargets(); scheduleSync();              // a genuine local edit — wins LWW until someone edits later
}
function savePens(){
  try { localStorage.setItem('ledger_pen', JSON.stringify({
    k: Math.round((INFLATE-1)*100), p: Math.round((1-DEDUCT)*100) })); } catch(e){}
  stampTargets(); scheduleSync();
}
function refreshTargetLabels(){
  const set=(id,v)=>{const el=document.getElementById(id); if(el) el.textContent=v;};
  set('solverTitle', Math.round(FLOOR));
}

// Which tab is on screen. render() only rebuilds this one — the old render()
// rebuilt all four on every keystroke, heatmap and ternary plot included.
let ACTIVE_TAB = 'today';

// ---- FOOD DB (per 100g): kcal, protein, fat, carb, calcium_mg, phosphorus_mg ----
// Values reconciled against USDA SR; egg/milk set verified vs the Jul 1 log.
const DB = {
  "Egg white, boiled":   {kcal:52,  p:10.9, f:0.17, c:0.73, ca:7,   ph:15},
  "Egg yolk, boiled":    {kcal:322, p:15.9, f:26.5, c:3.6,  ca:129, ph:390},
  "Skimmed milk":        {kcal:35,  p:3.4,  f:0.1,  c:5.0,  ca:122, ph:101},
  "Chicken breast, boiled":{kcal:165,p:31.0,f:3.6,  c:0,    ca:15,  ph:228},
  "White rice, boiled":  {kcal:130, p:2.7,  f:0.3,  c:28.2, ca:10,  ph:43},
  "Whole egg, boiled":   {kcal:155, p:12.6, f:10.6, c:1.1,  ca:50,  ph:172},
  "Potatoes, air-fried": {kcal:93,  p:2.5,  f:0.1,  c:21.0, ca:10,  ph:50},
};
// Solver reference foods
const RICE = DB["White rice, boiled"], CHK = DB["Chicken breast, boiled"];

// Resolved-nutrient registry: name -> per-100g base. Seeded with the built-in DB,
// extended at runtime by USDA lookups and AI parses. Keeps the deterministic core
// (DB) intact while allowing arbitrary foods.
const foodBase = Object.assign({}, DB);
const foodSource = {};                       // name -> 'USDA' | 'AI est' (DB entries omitted = built-in)
function getBase(name){ return foodBase[name] || DB[name]; }

let ledger = [];
let pending = [];                            // AI-parsed items awaiting review
let _prevLedgerLen = 0;                      // for flashing newly-added ledger rows

// ---- KEYS (localStorage; never exported) ----
const LS = { usda:'ledger_usda_key', gem:'ledger_gemini_key', model:'ledger_gemini_model',
             or:'ledger_openrouter_key',
             supaUrl:'ledger_supa_url', supaKey:'ledger_supa_key' };
// Hosted AI and USDA calls go through quota-controlled Edge Functions. Optional
// personal provider keys remain device-local fallbacks and never sync. The built-in
// Supabase publishable key is public by design; auth plus RLS scopes account data.
const SUPA_DEFAULT_URL = 'https://rekcgerktrykotwzppkz.supabase.co';
const SUPA_DEFAULT_KEY = 'sb_publishable_adWOcEpQyprhtOBpjSLS7A_sYW58wkX';
function getKey(k){ try { return localStorage.getItem(k) || ''; } catch(e){ return ''; } }
function setKey(k,v){ try { v ? localStorage.setItem(k,v) : localStorage.removeItem(k); } catch(e){} }
function usdaKey(){ return getKey(LS.usda); }
function hasPersonalUSDA(){ return !!usdaKey(); }
function hasUSDA(){ return true; }
function hasGemini(){ return !!getKey(LS.gem); }
function hasOR(){ return !!getKey(LS.or); }
function hasPersonalAI(){ return hasGemini() || hasOR(); }
function hasAI(){ return true; }
function geminiModel(){ return getKey(LS.model) || 'gemini-3.5-flash-lite'; }

// Calendar date in the device's local timezone so the day rolls over at local midnight.
function dateStr(){ return new Date(Date.now() + tzOffsetMin() * 60000).toISOString().slice(0,10); }
// The LOGICAL ledger day is decoupled from the wall clock so eating that runs past
// midnight still lands on the day it belongs to. It only advances when the user closes
// the day — never automatically at 00:00. Defaults to today's calendar date on first run.
let ACTIVE_DATE = (()=>{ try{ return localStorage.getItem('ledger_active_date') || dateStr(); }catch(e){ return dateStr(); } })();
// VIEW_DATE is the day currently on screen and being edited. Normally it tracks
// ACTIVE_DATE (the live day); clicking a heatmap/history day retargets it so past
// days can be viewed and backfilled. Not persisted — a reload returns to the live day.
let VIEW_DATE = ACTIVE_DATE;
// UTC-based so it stays consistent with dateStr() (which is toISOString/UTC). Parsing
// "YYYY-MM-DDT00:00:00" as LOCAL time would shift the UTC date in +offset zones and,
// combined with +1 day, could return the SAME date — leaving the day unable to advance.
function nextDay(ds){ const [y,m,d]=ds.split('-').map(Number); const dt=new Date(Date.UTC(y,m-1,d)); dt.setUTCDate(dt.getUTCDate()+1); return dt.toISOString().slice(0,10); }
// Write one day's record. A full store used to fail silently here: the entry showed on screen,
// then was gone after a reload. The failure still never throws, but it now raises a banner.
function storeRecord(key, value){
  try{ localStorage.setItem(key, JSON.stringify(value)); showStorageBanner(false); return true; }
  catch(e){ showStorageBanner(true); return false; }
}
function storageUsed(){
  let n = 0;
  try{ for (let i=0; i<localStorage.length; i++){ const k = localStorage.key(i); n += k.length + (localStorage.getItem(k)||'').length; } }catch(e){}
  return n;
}
let _storageWarn = false;                      // set once at boot: measuring means reading every key
function showStorageBanner(failed){
  const ban = document.getElementById('storageBanner');
  if (!ban) return;
  ban.hidden = !failed && !_storageWarn;
  if (!ban.hidden) document.getElementById('storageBannerText').textContent = failed
    ? 'Storage on this device is full. Your last change is NOT saved here. Export a backup in Settings.'
    : 'Storage on this device is over 80% full. Export a backup in Settings.';
}
function checkStorage(){ _storageWarn = LedgerCore.storageLevel(storageUsed()).warn; showStorageBanner(false); }
// Persistence: no-op-safe. In a real host these use localStorage; in-sandbox they may throw.
// Keyed on VIEW_DATE so edits land on whichever day is on screen (usually the live day).
function save(){
  ledger = ensureLedgerDay(ledger, VIEW_DATE);
  storeRecord('ledger_'+VIEW_DATE, ledger);
  if (typeof _rememberedMap !== 'undefined') _rememberedMap = null;
  stampSyncMeta(VIEW_DATE); scheduleSync();    // mark this day edited now; sync (if configured) follows
  if (typeof noteProductUse === 'function') noteProductUse();
  if (typeof offerEatifyInstall === 'function') offerEatifyInstall();
}
function load(){ ledger=[]; try{ const r=localStorage.getItem('ledger_'+VIEW_DATE); if(r)ledger=ensureLedgerDay(JSON.parse(r),VIEW_DATE);}catch(e){} }

// Retarget the screen to a different day (day arrows, heatmap, history) or back
// to the live day. Never past the live day — there is nothing to log in the future.
function viewDay(ds, keepTab){
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ds) || ds === VIEW_DATE) return;
  if (ds > ACTIVE_DATE) return;
  if (typeof dismissToast === 'function') dismissToast();
  VIEW_DATE = ds;
  load(); updateDayLabel();
  if (keepTab) render();
  else showTab('today');   // editing usually happens on the Today view (also renders)
}

// Close the running day and open the next one — strictly locked so ACTIVE_DATE can never
// jump past the local wall-clock date. Closing a past open day advances at most to today.
async function closeDay(){
  if (VIEW_DATE !== ACTIVE_DATE) return;     // only the live day can be closed (button is hidden anyway)
  const chk = LedgerCore.canCloseDay(ACTIVE_DATE, dateStr());
  if (!chk.allowed){
    toast(chk.reason === 'ahead'
      ? 'Active day is ahead of today — use Fix dates to move it back.'
      : 'Today is locked until midnight so you cannot jump into a future date.');
    return;
  }
  const t = totals();
  const open = ACTIVE_DATE;
  const nd = chk.nextDate;
  const ok = await confirmSheet({
    title: `Close ${open}?`,
    body: `${ledger.length} ${ledger.length === 1 ? 'item' : 'items'}, ${Math.round(t.kcal)} kcal logged. ` +
          `${nd} starts fresh and this day moves to history.`,
    confirmLabel: 'Close day'
  });
  if (!ok) return;
  save();                                    // seal the day being closed
  const digest = dayDigest(open, t);         // verdict computed BEFORE the ledger swaps out
  ACTIVE_DATE = VIEW_DATE = nd;
  try{ localStorage.setItem('ledger_active_date', ACTIVE_DATE); }catch(e){}
  load();                                    // load anything already stored for the new day (usually empty)
  updateDayLabel(); render();
  showDigest(digest);
}
// The end-of-day verdict: where the closed day landed, and the running streak.
// Closing the day is the ritual moment — reward it with a reading, not silence.
function dayDigest(date, t){
  const b = (typeof dayBounds === 'function') ? dayBounds()(date) : { floor: FLOOR, ceil: CEIL };
  const fl = b.floor, cl = b.ceil, pt = LedgerCore.resolvePTarget(P_CFG, fl);
  const kcalV = t.kcal > cl ? `ceiling breach +${Math.round(t.kcal-cl)}`
              : t.kcal >= fl ? 'landed in corridor'
              : `${Math.round(fl-t.kcal)} kcal below floor`;
  const pShort = Math.max(0, pt - t.p);
  const pV = pShort <= 0.5 ? `protein ${t.p.toFixed(0)}g ✓` : `protein ${t.p.toFixed(0)}g — ${pShort.toFixed(0)}g short`;
  // Streak of ok days ending at the closed day (allDays already has it saved).
  const byDate = {}; allDays(true).forEach(d=>{ byDate[d.date] = totalsOf(d.ledger); });
  byDate[date] = t;
  let streak = 0;
  for (let d = date; byDate[d]; d = prevDayStr(d)){
    if (dayOk(byDate[d], d)) streak++; else break;
  }
  const ok = t.kcal >= fl && t.kcal <= cl && pShort <= 0.5;
  return { date, ok, kcal: Math.round(t.kcal), kcalV, pV, streak };
}
function prevDayStr(ds){ const [y,m,d]=ds.split('-').map(Number); const dt=new Date(Date.UTC(y,m-1,d)); dt.setUTCDate(dt.getUTCDate()-1); return dt.toISOString().slice(0,10); }
function showDigest(g){
  const el = document.getElementById('digestCard');
  el.hidden = false;
  el.className = 'read-item ' + (g.ok ? 'good' : 'warn');
  el.querySelector('.dg-main').innerHTML =
    `<b>${g.date} closed</b> — ${g.kcal} kcal, ${escapeHtml(g.kcalV)} · ${escapeHtml(g.pV)}` +
    (g.streak > 1 ? ` · <b>${g.streak}-day streak</b>` : g.ok ? ' · streak starts here' : '');
}
document.getElementById('digestClose').onclick = ()=>{ document.getElementById('digestCard').hidden = true; };

// ---- the day label, which is also the day control --------------------------
// Shows the day on screen. When the live day trails the wall clock it is still
// "open" from an earlier calendar date — flagged, so the state isn't a surprise.
// Viewing a PAST day raises a banner so edits don't silently land in history.
const DAY_FMT = { weekday:'short', day:'2-digit', month:'short', timeZone:'UTC' };
function prettyDate(iso){
  try {
    return new Date(iso + 'T12:00:00Z').toLocaleDateString(undefined, DAY_FMT);
  } catch(e){ return iso; }
}
function updateDayLabel(){
  const wall = dateStr();
  const el = document.getElementById('dayLabel');
  const past = VIEW_DATE !== ACTIVE_DATE;
  const ahead = ACTIVE_DATE > wall;
  const openEarly = !past && ACTIVE_DATE < wall;
  const chk = LedgerCore.canCloseDay(ACTIVE_DATE, wall);
  el.textContent = (VIEW_DATE === wall ? 'Today' : prettyDate(VIEW_DATE)) + (openEarly ? ' · open' : ahead && !past ? ' · ahead' : '');
  el.classList.toggle('day-open', openEarly || (ahead && !past));
  el.title = VIEW_DATE + ' — tap to jump to a date';

  // You can always step back; stepping forward stops at the live day.
  document.getElementById('dayNext').disabled = VIEW_DATE >= ACTIVE_DATE;
  const jump = document.getElementById('dayJump');
  if (jump){ jump.max = ACTIVE_DATE; jump.value = VIEW_DATE; }

  const ban = document.getElementById('pastBanner');
  ban.hidden = !past;
  if (past) document.getElementById('pastBannerDate').textContent = prettyDate(VIEW_DATE);

  const ab = document.getElementById('aheadBanner');
  if (ab){
    ab.hidden = !ahead;
    const at = document.getElementById('aheadBannerText');
    if (at && ahead) at.textContent = `Active day (${prettyDate(ACTIVE_DATE)}) is ahead of today (${prettyDate(wall)}).`;
  }

  const ob = document.getElementById('openDayBanner');
  if (ob){
    const showOpen = openEarly && chk.allowed;
    ob.hidden = !showOpen;
    if (showOpen){
      const nextLabel = chk.nextDate === wall ? 'Today' : prettyDate(chk.nextDate);
      document.getElementById('openDayBannerText').innerHTML =
        `<b>${escapeHtml(prettyDate(ACTIVE_DATE))}</b> is still open — close it when you're ready to start ${escapeHtml(nextLabel)}.`;
      const obBtn = document.getElementById('closeDayBannerBtn');
      if (obBtn) obBtn.textContent = `Close & start ${nextLabel}`;
    }
  }

  // Only the live day can be closed, and never past today's wall-clock date.
  const todayOnly = document.getElementById('todayOnly');
  if (todayOnly) todayOnly.hidden = past;
  const btn = document.getElementById('closeDayBtn');
  if (btn){
    btn.hidden = past;
    btn.disabled = !chk.allowed;
    btn.textContent = chk.allowed
      ? `Close ${prettyDate(ACTIVE_DATE)} and start ${chk.nextDate === wall ? 'Today' : prettyDate(chk.nextDate)}`
      : chk.reason === 'ahead' ? 'Close day (locked — ahead of today)' : 'Close day (unlocks at midnight)';
  }
  const hint = document.getElementById('closeDayHint');
  if (hint){
    hint.hidden = past || chk.allowed;
    hint.textContent = chk.reason === 'ahead'
      ? 'Use “Fix dates” above or Settings → Backup & reset → Repair / shift dates to move entries back.'
      : 'Locked while on today so you cannot accidentally jump into a future date.';
  }
}
