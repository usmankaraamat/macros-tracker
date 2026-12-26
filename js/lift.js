// lift.js -- The Lift view: session parsing, progression trends, and the recomp
// check that reads strength against bodyweight.

// ---- LIFT: sessions, progression, and the recomp check --------------------
// Storage mirrors the day-ledger pattern — one key per day — so a session is edited,
// merged and synced under exactly the same last-write-wins rules the food log uses.
//   ledger_workout_YYYY-MM-DD  {date, split, exercises:[{id,name,sets:[{kg,reps,bw}],rir}]}
//   ledger_exercises           the canonical catalogue + aliases (seeded from core.js)
// An empty session is stored, not deleted: a cleared day is data and must propagate.
const WK_PREFIX = 'ledger_workout_';
function workoutFor(ds){
  try{
    const w = JSON.parse(localStorage.getItem(WK_PREFIX+ds)||'null');
    if (w && Array.isArray(w.exercises)) return ensureWorkoutMeta(w,ds);
  }catch(e){}
  return ensureWorkoutMeta({ date: ds, split: splitForDate(ds), exercises: [] },ds);
}
function allWorkouts(){
  const out = {};
  try{
    for (let i=0;i<localStorage.length;i++){
      const k = localStorage.key(i);
      const m = k && k.match(/^ledger_workout_(\d{4}-\d{2}-\d{2})$/);
      if (!m) continue;
      try{ const w = JSON.parse(localStorage.getItem(k)); if (w && Array.isArray(w.exercises)) out[m[1]] = ensureWorkoutMeta(w,m[1]); }catch(e){}
    }
  }catch(e){}
  return out;
}
function workoutMeta(){ try{ return JSON.parse(localStorage.getItem('ledger_workout_meta')||'{}'); }catch(e){ return {}; } }
function saveWorkoutMeta(m){ try{ localStorage.setItem('ledger_workout_meta', JSON.stringify(m)); }catch(e){} }
function saveWorkout(w){
  w=ensureWorkoutMeta(w,w.date);
  storeRecord(WK_PREFIX+w.date, w);
  const m = workoutMeta(); m[w.date] = new Date().toISOString(); saveWorkoutMeta(m);
  scheduleSync();
}
function exerciseCatalog(){
  try{
    const c = JSON.parse(localStorage.getItem('ledger_exercises')||'null');
    if (Array.isArray(c) && c.length) return c;
  }catch(e){}
  return LedgerCore.SEED_EXERCISES.slice();
}
function catalogStamp(){ return getKey('ledger_exercises_updated'); }
function saveCatalog(list){
  try{ localStorage.setItem('ledger_exercises', JSON.stringify(list)); }catch(e){}
  setKey('ledger_exercises_updated', new Date().toISOString());
  scheduleSync();
}
// Weigh-ins as an ascending series — what bodyweight movements need to know their load.
function weightSeries(){
  const m = weightsMap();
  return Object.keys(m).filter(d=>+m[d]>0).sort().map(d=>({date:d, kg:+m[d]}));
}
// One pass over the stored sessions produces every exercise's history, so a page render
// scans localStorage once rather than once per exercise.
function liftTrends(all, W){
  const byKey = {}, names = {}, lastDate = {}, ids = {}, equips = {};
  Object.keys(all).sort().forEach(d=>{
    const deload = !!all[d].deload;
    (all[d].exercises||[]).forEach(ex=>{
      if (!ex || !ex.id) return;
      // Equipment is part of a lift's identity: the same movement on a Smith machine and a
      // free barbell are different lifts and must not share a trend line. Only an EXPLICIT
      // per-session equipment tag segments — existing data (no tag) stays one line per id.
      const key = ex.equipment ? ex.id + '@' + ex.equipment : ex.id;
      names[key] = ex.name || ex.id; lastDate[key] = d; ids[key] = ex.id;
      if (ex.equipment) equips[key] = ex.equipment;
      (byKey[key] = byKey[key] || []).push({date:d, sets:ex.sets||[], rir:ex.rir, deload:deload});
    });
  });
  return Object.keys(byKey).map(key=>({
    id: ids[key], key, equipment: equips[key]||null, lastDate: lastDate[key],
    t: LedgerCore.exerciseTrend(byKey[key], {name:names[key], weights:W})
  }));
}
const SET_TXT = s => s.bw ? (s.kg>0 ? `bw+${s.kg} × ${s.reps}` : `bw × ${s.reps}`) : `${s.kg}kg × ${s.reps}`;
// The form the repeat chip writes back — units are explicit so a light load can never be
// re-read as a set count on the way in.
const SET_IN = s => `${s.bw?'bw+':''}${s.kg}kgx${s.reps}`;

function liftStatus(msg, bad){
  const el = document.getElementById('liftStatus');
  if (!el) return;
  el.hidden = !msg;
  el.className = 'tactical' + (bad ? ' bad' : '');
  if (msg) announce(msg);
  el.innerHTML = msg || '';
}

// ---- rest timer -----------------------------------------------------------
// A 90-second rest between sets, started fresh on every logged set. It is a nudge,
// never a gate: logging is always allowed, and logging again just restarts the count,
// so an interrupted rest resets rather than stacking. Timing is anchored to a target
// timestamp so a throttled tab still reads the true remaining time on the next tick.
// Rest defaults are set by exercise class: a compound needs 2–3 min, an isolation ~90s.
// Short rest on compounds is exactly what drives the within-set rep drop-off, so the timer
// stops being a flat 90 and reads the movement it just followed. Per-exercise overrides live
// on the catalogue record (restSec); the class default is the fallback.
const REST_COMPOUND = 150, REST_ISOLATION = 90, REST_DEFAULT = 90;
// The target time AND the total are mirrored to localStorage, so a rest survives the app being
// evicted in the background: on relaunch, resumeRestTimer reads them and shows the true
// remaining time rather than a fresh (reset) count. The countdown itself is JS, so it can only
// redraw when the app is alive — it cannot chime while the OS has the app killed; it catches up
// the moment you return.
const REST_KEY = 'ledger_rest_end', REST_TOTAL_KEY = 'ledger_rest_total';
let restEnd = 0, restTotal = REST_DEFAULT, restInt = null, restDone = false;
function fmtRest(sec){ const m = Math.floor(sec/60); return m + ':' + String(sec % 60).padStart(2,'0'); }
// The rest a set of just-logged exercises earns: the longest of their per-exercise rests, so a
// session mixing a compound and an isolation rests for the compound.
function restSecondsFor(exercises){
  const cat = exerciseCatalog();
  const byId = {}; cat.forEach(c=>{ if (c && c.id) byId[c.id] = c; });
  let secs = 0;
  (exercises||[]).forEach(x=>{
    const rec = byId[x.id] || x;
    const meta = LedgerCore.exerciseMeta(rec);
    const s = +rec.restSec > 0 ? +rec.restSec
            : meta.pattern === 'compound' ? REST_COMPOUND
            : meta.pattern === 'isolation' ? REST_ISOLATION : REST_DEFAULT;
    if (s > secs) secs = s;
  });
  return secs > 0 ? secs : REST_DEFAULT;
}
// Keep the screen on while a rest is running: the phone is on the bench, not in a hand.
let restWake = null;
async function holdScreen(on){
  try{
    if (on && !restWake && navigator.wakeLock) restWake = await navigator.wakeLock.request('screen');
    else if (!on && restWake){ const l = restWake; restWake = null; await l.release(); }
  }catch(e){ restWake = null; }               // refused on low battery; the timer still works
}
function startRestTimer(seconds){
  holdScreen(true);
  restTotal = +seconds > 0 ? +seconds : REST_DEFAULT;
  restEnd = Date.now() + restTotal*1000;
  restDone = false;
  try{ localStorage.setItem(REST_KEY, String(restEnd)); localStorage.setItem(REST_TOTAL_KEY, String(restTotal)); }catch(e){}
  const el = document.getElementById('restTimer');
  if (el){ el.hidden = false; el.className = 'rest-timer'; }
  if (!restInt) restInt = setInterval(tickRestTimer, 200);
  tickRestTimer();
}
function stopRestTimer(){
  if (restInt){ clearInterval(restInt); restInt = null; }
  restEnd = 0; restDone = false; holdScreen(false);
  try{ localStorage.removeItem(REST_KEY); localStorage.removeItem(REST_TOTAL_KEY); }catch(e){}
  const el = document.getElementById('restTimer');
  if (el){ el.hidden = true; el.className = 'rest-timer'; }
}
// On launch, pick up a rest that was still running when the app was last backgrounded or
// killed. A stored end in the future resumes the live countdown; a past one is stale and
// simply cleared, so a long-finished rest never reappears.
function resumeRestTimer(){
  let end = 0, total = 0;
  try{ end = +localStorage.getItem(REST_KEY) || 0; total = +localStorage.getItem(REST_TOTAL_KEY) || 0; }catch(e){}
  if (end > Date.now()){
    restEnd = end; restTotal = total > 0 ? total : REST_DEFAULT; restDone = false;
    const el = document.getElementById('restTimer');
    if (el){ el.hidden = false; el.className = 'rest-timer'; }
    if (!restInt) restInt = setInterval(tickRestTimer, 200);
    tickRestTimer();
  } else if (end){
    try{ localStorage.removeItem(REST_KEY); }catch(e){}
  }
}
function tickRestTimer(){
  const el = document.getElementById('restTimer');
  if (!el){ if (restInt){ clearInterval(restInt); restInt = null; } return; }
  const fill = document.getElementById('restTimerFill');
  const time = document.getElementById('restTimerTime');
  const label = document.getElementById('restTimerLabel');
  const remMs = restEnd - Date.now();
  if (remMs <= 0){
    if (fill) fill.style.width = '0%';
    if (time) time.textContent = '0:00';
    if (label) label.textContent = 'Rest complete — next set';
    el.className = 'rest-timer done';
    if (!restDone){ restDone = true; holdScreen(false); restChime(); haptic(60); announce('Rest complete'); }
    try{ localStorage.removeItem(REST_KEY); }catch(e){}   // the rest is over; nothing left to resume
    if (restInt){ clearInterval(restInt); restInt = null; }   // hold the "done" state until the next log or Skip
    return;
  }
  const remSec = Math.ceil(remMs/1000);
  if (fill) fill.style.width = Math.max(0, Math.min(100, remMs/(restTotal*1000)*100)) + '%';
  if (time) time.textContent = fmtRest(remSec);
  if (label) label.textContent = 'Rest · ' + fmtRest(restTotal);
}
// A short two-note chime when the rest is up. Best-effort — silently a no-op where the
// Web Audio API is unavailable or blocked.
function restChime(){
  try{
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const now = ctx.currentTime;
    [784, 1046].forEach((f,i)=>{
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      o.connect(g); g.connect(ctx.destination);
      const t = now + i*0.18;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.14, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      o.start(t); o.stop(t + 0.18);
    });
    setTimeout(()=>{ try{ ctx.close(); }catch(e){} }, 900);
  }catch(e){}
}
function addRestSeconds(sec){
  const addMs = (+sec || 30) * 1000;
  const now = Date.now();
  if (restEnd <= now || restDone){
    restEnd = now + addMs;
    restTotal = Math.max(30, +sec || 30);
    restDone = false;
    holdScreen(true);
  } else {
    restEnd += addMs;
    restTotal += (+sec || 30);
  }
  try{ localStorage.setItem(REST_KEY, String(restEnd)); localStorage.setItem(REST_TOTAL_KEY, String(restTotal)); }catch(e){}
  const el = document.getElementById('restTimer');
  if (el){ el.hidden = false; el.className = 'rest-timer'; }
  if (!restInt) restInt = setInterval(tickRestTimer, 200);
  tickRestTimer();
  haptic();
}
(function bindRestSkip(){
  const skip = document.getElementById('restTimerSkip');
  if (skip) skip.onclick = stopRestTimer;
  const plus = document.getElementById('restTimerPlus');
  if (plus) plus.onclick = ()=> addRestSeconds(30);
  resumeRestTimer();   // restore a rest that outlived a background eviction
})();

// ---- live "last time" preview ---------------------------------------------
// While an exercise name is being typed, its last session is shown below the logger —
// the top set above all, so the next top set can be judged against it. Rebuilt from the
// same trend pass the page already computes; cached so a keystroke does not rescan storage.
let liftPreviewData = null;
function setLiftPreviewData(all, W, rows){
  const byId = {};
  (rows||[]).forEach(r=>{ byId[r.id] = r; });
  liftPreviewData = { all, W, byId };
}
// The exercise name on the line the cursor sits in — reusing the logger's own grammar so
// "bench", "bench 60", and "bench 60kg 8" all resolve to the same name while it is typed.
function currentLiftName(){
  const inp = document.getElementById('liftInput');
  if (!inp) return '';
  const val = inp.value || '';
  const pos = inp.selectionStart != null ? inp.selectionStart : val.length;
  const start = val.lastIndexOf('\n', pos - 1) + 1;
  let end = val.indexOf('\n', pos);
  if (end < 0) end = val.length;
  const p = LedgerCore.parseWorkoutLine(val.slice(start, end));
  return p ? (p.name || '').trim() : '';
}
function renderLiftPreview(){
  const el = document.getElementById('liftPreview');
  if (!el) return;
  const name = currentLiftName();
  if (name.length < 2){ el.hidden = true; el.innerHTML = ''; return; }
  if (!liftPreviewData){
    const all = allWorkouts(), W = weightSeries();
    setLiftPreviewData(all, W, liftTrends(all, W));
  }
  const data = liftPreviewData;
  const m = LedgerCore.matchExercise(name, exerciseCatalog());
  const id = m ? m.exercise.id : LedgerCore.exerciseId(name);
  // The most recent PRIOR session with this lift — "last time", so today's own entry
  // (which is what is being typed) is never what we compare against.
  const dates = Object.keys(data.all).filter(d=>d < VIEW_DATE).sort();
  let last = null;
  for (let i=dates.length-1; i>=0 && !last; i--){
    const ex = (data.all[dates[i]].exercises||[]).filter(e=>e.id === id)[0];
    if (ex && (ex.sets||[]).length) last = { date: dates[i], ex };
  }
  if (!last){ el.hidden = true; el.innerHTML = ''; return; }   // nothing logged before → nothing to gauge against
  const bwKg = LedgerCore.weightAt(data.W, last.date);
  // Top set = the heaviest effective load; that is the number the next top set aims to beat.
  // Falls back to most reps for a bodyweight lift with no weigh-in to resolve a load.
  let top = null, topLoad = -1, topReps = -1;
  const topSet = (last.ex.sets||[]).filter(s => s && !s.warmup);
  (topSet.length ? topSet : (last.ex.sets||[])).forEach(s=>{
    const load = LedgerCore.setLoad(s, bwKg);
    if (load != null){ if (load > topLoad){ topLoad = load; top = s; } }
    else if (topLoad < 0 && (+s.reps||0) > topReps){ topReps = +s.reps||0; top = s; }
  });
  const mtr = LedgerCore.sessionMetrics(last.ex.sets, { bodyweightKg: bwKg, rir: last.ex.rir });
  const row = data.byId[id], t = row && row.t;
  const verdict = t && t.verdict && t.verdict !== 'thin'
    ? `<span class="verdict v-${t.verdict}">${VERDICT_LABEL[t.verdict]||t.verdict}</span>` : '';
  const trendLine = t && t.verdict !== 'thin' && t.last != null
    ? `<div class="lift-sub">${t.cls==='volume'?'capacity':'e1RM'} ${t.last.toFixed(1)}${t.cls==='volume'?'':' kg'} · ${pctTxt(t.pctPerMonth)}</div>`
    : '';
  const rir = last.ex.rir != null ? ` · ${last.ex.rir} RIR` : '';
  el.hidden = false;
  el.innerHTML = `
    <div class="lift-ex-head">
      <span class="lift-pv-tag">Last time · ${last.date}</span>${verdict}
    </div>
    <div class="lift-pv-top">Top set <b>${top ? SET_TXT(top) : '—'}</b></div>
    <div class="lift-sets">${(last.ex.sets||[]).map(SET_TXT).join('  ·  ')}</div>
    <div class="lift-sub">${mtr.sets} set${mtr.sets===1?'':'s'} · ${Math.round(mtr.volume).toLocaleString()} kg volume`
      + (mtr.bestE1RM ? ` · best e1RM ${mtr.bestE1RM.toFixed(1)} kg` : '') + rir + `</div>
    ${trendLine}`;
}

// ---- logging: parse → confirm → commit ----
let liftPending = null;
document.getElementById('liftBtn').onclick = ()=>{
  const txt = document.getElementById('liftInput').value.trim();
  if (!txt){ liftStatus('Type your sets — one exercise per line, commas between sets.'); return; }
  liftPending = LedgerCore.parseWorkout(txt, exerciseCatalog());
  const clean = liftPending.exercises.length > 0
    && !liftPending.errors.length
    && !(liftPending.partial || []).length
    && !(liftPending.unresolved || []).length
    && liftPending.exercises.every(x => !liftJumpNotice(x) && !liftSetCountNotice(x));
  if (clean){
    liftCommit(true);
    return;
  }
  // Start the rest the moment a set reads cleanly — this is when you've finished lifting,
  // even though the sets aren't committed until "Add to session". Commit restarts it, so
  // whichever button you press, the rest is running.
  if (liftPending.exercises.length) startRestTimer(restSecondsFor(liftPending.exercises));
  renderLiftPending();
};
document.getElementById('liftInput').addEventListener('keydown', e=>{
  if (e.key==='Enter' && (e.ctrlKey||e.metaKey)) document.getElementById('liftBtn').click();
});
// Keep the "last time" preview tracking the line under the cursor as it is typed or moved.
['input','click','keyup'].forEach(ev=>
  document.getElementById('liftInput').addEventListener(ev, renderLiftPreview));
// The non-blocking load-jump guardrail, shown inline at review time. Compares the proposed
// top set against this lift's recent history and, if it is a big weekly jump, says so — it
// informs, it never gates. Returns an HTML string ('' when there is nothing to flag).
function liftJumpNotice(x){
  const all = allWorkouts(), W = weightSeries();
  const bwKg = LedgerCore.weightAt(W, VIEW_DATE);
  const proposed = (x.sets||[]).reduce((m,s)=>{ const l = LedgerCore.setLoad(s, bwKg); return l!=null && l>m ? l : m; }, 0);
  if (!(proposed > 0)) return '';
  const history = Object.keys(all).filter(d=>d < VIEW_DATE).map(d=>{
    const e = (all[d].exercises||[]).filter(e=>e.id===x.id)[0];
    return e ? { date: d, sets: e.sets, bodyweightKg: LedgerCore.weightAt(W, d) } : null;
  }).filter(Boolean);
  const meta = LedgerCore.exerciseMeta(exerciseCatalog().filter(c=>c.id===x.id)[0] || x);
  const chk = LedgerCore.loadJumpCheck(proposed, history, {
    asOf: VIEW_DATE, bodyweightKg: bwKg, equipment: meta.equipment, pattern: meta.pattern });
  if (chk.severity === 'none') return '';
  return `<div class="lift-jump ${chk.severity}">⚠ ${Math.round(proposed)} kg — ${escapeHtml(chk.message)}</div>`;
}
// The same kind of inline note for a set count far past this lift's usual — the shape a
// misread line takes ("8×13, 6x12, 6x11" once became thirteen sets).
function liftSetCountNotice(x){
  const all = allWorkouts();
  const history = Object.keys(all).filter(d=>d < VIEW_DATE).sort()
    .map(d=>(all[d].exercises||[]).filter(e=>e.id===x.id)[0]).filter(Boolean);
  const chk = LedgerCore.setCountCheck(x.sets, history);
  return chk.flag ? `<div class="lift-jump warn">⚠ ${escapeHtml(chk.message)}</div>` : '';
}
// Within-exercise rep drop-off at a fixed load — high drop-off usually means rest was too
// short. Only shown for straight sets at one load; a mixed-load exercise says nothing here.
const FATIGUE_LABEL = { ok:'', elevated:'elevated', high:'high' };
function fatigueLine(ex){
  const f = LedgerCore.fatigueIndex(ex.sets, { rir: ex.rir });
  if (!f.applicable || f.flag === 'ok') return '';
  // At failure, reps falling 30-40% from set to set is ordinary, so only a collapse is worth a word.
  if (usuallyToFailure() && f.rawDropoff < 0.5) return '';
  const pct = Math.round(f.rawDropoff * 100);
  const tone = f.flag === 'high' ? 'bad' : 'warn';
  const why = f.flag === 'high' ? ' — typically 10–20%. Often means rest is too short.' : '';
  return `<div class="lift-sub lift-fatigue ${tone}">Rep drop-off ${pct}% (${FATIGUE_LABEL[f.flag]})${why}</div>`;
}
function renderLiftPending(){
  const el = document.getElementById('liftPending'), aiBtn = document.getElementById('liftAiBtn');
  if (!el) return;
  if (!liftPending){ el.innerHTML=''; aiBtn.hidden = true; liftStatus(''); return; }
  const ex = liftPending.exercises, errs = liftPending.errors;
  // The AI is offered only for what the grammar could not read — never as the first resort.
  aiBtn.hidden = !(errs.length && hasAI());
  if (!ex.length){
    el.innerHTML = '';
    liftStatus(errs.length
      ? `Couldn't read: ${errs.map(e=>escapeHtml(e.line)+' <span class="ink-dim">('+e.reason+')</span>').join(' · ')}`
      : 'Nothing to log.', true);
    return;
  }
  liftStatus(errs.length
    ? `${errs.length} line${errs.length>1?'s':''} unread: ${errs.map(e=>escapeHtml(e.line)).join(' · ')}`
    : 'Check the sets below, then add them.');
  const part = (liftPending.partial || []).map(t =>
    `<div class="lift-jump warn">⚠ Some numbers in “${escapeHtml(t)}” were skipped. Cancel, then put a comma between sets, like 60kg 8, 8, 6.</div>`).join('');
  el.innerHTML = part + ex.map((x,i)=>`
    <div class="lift-ex">
      <div class="lift-ex-head">
        <span class="lift-ex-name">${escapeHtml(x.name)}</span>
        ${x.matched ? '' : '<span class="lift-tag">new exercise</span>'}
        ${x.viaAI ? '<span class="lift-tag">read by AI — check it</span>' : ''}
      </div>
      <div class="lift-sets">${x.sets.map(SET_TXT).join('  ·  ')}</div>
      ${liftJumpNotice(x)}
      ${liftSetCountNotice(x)}
      <div class="lift-rir"><label for="plr${i}" title="How many more reps you had in you on your hardest set. Guess it — only the change over time is ever read, so a consistent personal bias cancels out.">Reps left in the tank on your hardest set</label>
        <input type="number" id="plr${i}" data-pr="${i}" min="0" max="10" step="1"
               value="${x.rir==null?'':x.rir}" placeholder="–"></div>
    </div>`).join('') +
    `<div class="footer-actions" style="grid-template-columns:1fr 1fr;margin-top:6px">
       <button type="button" class="ghost" id="liftCancel">Cancel</button>
       <button type="button" id="liftConfirm">Add to session</button></div>`;
  el.querySelectorAll('input[data-pr]').forEach(inp=>{
    inp.onchange = ()=>{
      const v = inp.value.trim();
      liftPending.exercises[+inp.dataset.pr].rir = v==='' ? null : Math.max(0, Math.min(10, +v||0));
    };
  });
  document.getElementById('liftConfirm').onclick = ()=> liftCommit(false);
  document.getElementById('liftCancel').onclick = ()=>{ liftPending=null; renderLiftPending(); };
}
function liftCommit(fromAuto){
  if (!liftPending || !liftPending.exercises.length) return;
  const done = liftPending.exercises, n = done.length;
  const targetDate = VIEW_DATE;
  const prevSnapshot = JSON.parse(JSON.stringify(workoutFor(targetDate)));
  const added = addToSession(done);
  liftPending = null;
  document.getElementById('liftInput').value = '';
  haptic(); startRestTimer(restSecondsFor(done)); render();
  const msg = `Logged ${n} ${n === 1 ? 'exercise' : 'exercises'}` +
    (added ? ` · ${added} new in the catalogue` : '');
  if (fromAuto){
    toast(msg, { undo: ()=>{
      if (VIEW_DATE !== targetDate) return;
      const cur = workoutFor(targetDate), at = new Date().toISOString();
      const prevSetIds = new Set();
      (prevSnapshot.exercises || []).forEach(ex => (ex.sets || []).forEach(s => { if (s && s._id) prevSetIds.add(s._id); }));
      const prevExIds = new Set((prevSnapshot.exercises || []).map(ex => ex && ex._id).filter(Boolean));
      prevSnapshot._tombstones = Object.assign({}, cur._tombstones || {}, prevSnapshot._tombstones || {});
      (cur.exercises || []).forEach(ex => {
        if (ex && ex._id && !prevExIds.has(ex._id)) prevSnapshot._tombstones[ex._id] = at;
        (ex && ex.sets || []).forEach(s => { if (s && s._id && !prevSetIds.has(s._id)) prevSnapshot._tombstones[s._id] = at; });
      });
      prevSnapshot.updatedAt = at;
      saveWorkout(prevSnapshot); stopRestTimer(); render();
    } });
  } else {
    toast(msg);
  }
}
// Append sets to the day on screen. list = [{id, name, sets, rir}]; returns how many lifts were new.
function addToSession(list){
  const w = workoutFor(VIEW_DATE);
  w.date = VIEW_DATE; w.split = splitForDate(VIEW_DATE);
  const now=new Date().toISOString();
  if(!w.startedAt)w.startedAt=now;
  w.endedAt=now; w.updatedAt=now;
  let cat = exerciseCatalog(), added = 0;
  list.forEach(x=>{
    // A lift the catalogue has never seen joins it on first use — that is what keeps
    // every later spelling of it landing on the same trend line.
    if (!cat.some(c=>c.id===x.id)){ cat = cat.concat([{id:x.id, name:x.name, aliases:[]}]); added++; }
    const freshSets=x.sets.map(s=>Object.assign({},s,{_id:newRecordId('set'),loggedAt:now,updatedAt:now}));
    const cur = w.exercises.filter(e=>e.id===x.id)[0];
    if (cur){ cur.sets = (cur.sets||[]).concat(freshSets); cur.updatedAt=now; if (x.rir !== undefined && x.rir !== null) cur.rir = x.rir; }
    else w.exercises.push({_id:`exercise_${hashId(`${VIEW_DATE}|${x.id}|${x.equipment||''}`)}`,id:x.id,name:x.name,sets:freshSets,
      rir:x.rir==null?null:x.rir,loggedAt:now,updatedAt:now});
  });
  if (added) saveCatalog(cat);
  saveWorkout(w);
  return added;
}

// ---- one set at a time, without typing ---------------------------------------
// The card's own logger: the load and reps are already filled in (this lift's last set today,
// else the plan, else last session), so a set is usually one tap. Logging keeps it open for the
// next set and starts the rest (skipped for warm-ups). Only one card has it open.
let liftQuick = null;                          // {id, name, kg, reps, bw, rir, warmup, step}
function liftSetsBefore(id){
  const all = allWorkouts();
  return Object.keys(all).filter(d => d < VIEW_DATE).sort().reverse()
    .map(d => (all[d].exercises||[]).filter(e => e.id === id)[0]).filter(e => e && (e.sets||[]).length).slice(0, 10);
}
// Does this lifter take sets to failure? The planner works it out from the logged history.
function usuallyToFailure(){
  const c = coachPlanFor(VIEW_DATE);
  return !!(c && c.ctx && c.ctx.state.failure && c.ctx.state.failure.on);
}
function openLiftQuick(id, name, rx){
  const today = (workoutFor(VIEW_DATE).exercises||[]).filter(e => e.id === id)[0];
  const work = ss => (ss||[]).filter(s => !s.warmup), before = liftSetsBefore(id);
  const seed = work(today && today.sets).pop()
    || (rx && (rx.kg != null || rx.bw) ? { kg: rx.kg || 0, reps: rx.reps, bw: rx.bw } : null)
    || work(before[0] && before[0].sets)[0] || { kg: '', reps: 10 };
  liftQuick = { id, name, kg: seed.kg, reps: seed.reps || 10, bw: !!seed.bw,
    rir: today && today.rir != null ? Math.min(3, Math.max(0, +today.rir)) : (usuallyToFailure() ? 0 : null),
    warmup: false,
    step: LedgerCore.loadStep([].concat(...before.map(e => work(e.sets).map(s => s.kg)))) };
}
function liftQuickHTML(n){
  const q = liftQuick, step = (key, d, label) => `<button type="button" class="ghost" data-qstep="${key}:${d}" aria-label="${label}">${d < 0 ? '−' : '+'}</button>`;
  const rirOpts = [[0,'0'],[1,'1'],[2,'2'],[3,'3+'],[null,'–']];
  return `<div class="qs">
    <div class="qs-field">${step('kg', -q.step, `${q.step} kg less`)}<label><input type="number" id="qsKg" inputmode="decimal" min="0" step="any" value="${q.kg}"><span>${q.bw ? 'kg added' : 'kg'}</span></label>${step('kg', q.step, `${q.step} kg more`)}</div>
    <div class="qs-field">${step('reps', -1, 'One rep less')}<label><input type="number" id="qsReps" inputmode="numeric" min="1" step="1" value="${q.reps}"><span>reps</span></label>${step('reps', 1, 'One rep more')}</div>
    <div class="qs-opts">
      <div class="qs-rir" role="group" aria-label="Reps in reserve">
        <span class="qs-rir-lbl">RIR</span>
        ${rirOpts.map(([v, lbl]) => `<button type="button" class="chip${q.rir === v ? ' on' : ''}" data-qrir="${v === null ? '' : v}" aria-pressed="${q.rir === v}">${lbl}</button>`).join('')}
      </div>
      <label class="chk qs-wu"><input type="checkbox" id="qsWarmup"${q.warmup ? ' checked' : ''}> Warm-up</label>
    </div>
    <div class="qs-go"><button type="button" class="ghost" id="qsClose">Done</button><button type="button" id="qsLog">${q.warmup ? 'Log warm-up' : `Log set ${n}`}</button></div>
  </div>`;
}
function bindLiftQuick(el){
  if (!liftQuick || !document.getElementById('qsLog')) return;
  const kg = document.getElementById('qsKg'), reps = document.getElementById('qsReps');
  kg.oninput = ()=>{ liftQuick.kg = kg.value; };
  reps.oninput = ()=>{ liftQuick.reps = reps.value; };
  [kg, reps].forEach(i => {
    i.onfocus = ()=> i.select();
    i.addEventListener('keydown', ev => { if (ev.key === 'Enter'){ ev.preventDefault(); logQuickSet(); } });
  });
  const wu = document.getElementById('qsWarmup');
  if (wu) wu.onchange = ()=>{ liftQuick.warmup = wu.checked; render(); };
  el.querySelectorAll('[data-qrir]').forEach(b => {
    b.onclick = ()=>{
      const raw = b.dataset.qrir;
      liftQuick.rir = raw === '' ? null : +raw;
      el.querySelectorAll('[data-qrir]').forEach(x => {
        const on = x === b;
        x.classList.toggle('on', on);
        x.setAttribute('aria-pressed', String(on));
      });
      haptic();
    };
  });
  document.getElementById('qsClose').onclick = ()=>{ liftQuick = null; render(); };
  document.getElementById('qsLog').onclick = logQuickSet;
  el.querySelectorAll('[data-qstep]').forEach(b => { b.onclick = ()=>{
    const [key, d] = b.dataset.qstep.split(':'), min = key === 'reps' ? 1 : 0;
    liftQuick[key] = Math.max(min, Math.round(((+liftQuick[key] || 0) + +d) * 100) / 100);
    (key === 'kg' ? kg : reps).value = liftQuick[key]; haptic();
  }; });
}
function logQuickSet(){
  const q = liftQuick, kg = +q.kg || 0, reps = Math.round(+q.reps || 0);
  if (!(reps > 0)){ document.getElementById('qsReps').focus(); return; }
  if (!q.bw && !(kg > 0)){ document.getElementById('qsKg').focus(); toast('Add the weight first.', { tone:'warn' }); return; }
  const isWu = !!q.warmup;
  const date = VIEW_DATE;
  const set = Object.assign(q.bw ? { kg, reps, bw: true } : { kg, reps }, isWu ? { warmup: true } : {});
  const had = (workoutFor(date).exercises||[]).filter(e => e.id === q.id)[0], hadRir = had ? had.rir : null;
  addToSession([{ id: q.id, name: q.name, sets: [set], rir: isWu ? undefined : q.rir }]);
  if (isWu) liftQuick.warmup = false;
  ['qsKg','qsReps'].forEach(k => { const el = document.getElementById(k); if (el) delete el.dataset.draft; });
  haptic();
  if (!isWu) startRestTimer(restSecondsFor([{ id: q.id, name: q.name }]));
  render();
  toast(`${q.name}: ${SET_TXT(set)}${isWu ? ' (warm-up)' : ''}`, { undo: ()=>{
    if (date !== VIEW_DATE) return;
    const w = workoutFor(date), at = new Date().toISOString(), i = (w.exercises||[]).findIndex(e => e.id === q.id);
    if (i < 0) return;
    const ex = w.exercises[i], gone = ex.sets.pop();
    w._tombstones = w._tombstones || {}; w._tombstones[gone._id] = at;
    if (!ex.sets.length){ w._tombstones[ex._id] = at; w.exercises.splice(i, 1); } else { ex.rir = hadRir; ex.updatedAt = at; }
    saveWorkout(w); if (!isWu) stopRestTimer(); render();
  } });
}
// Fallback only: hand the AI the lines the grammar rejected and nothing else. It returns
// sets, never analysis — every number it emits is shown for confirmation before it lands.
document.getElementById('liftAiBtn').onclick = async ()=>{
  const lines = ((liftPending && liftPending.errors) || []).map(e=>e.line).filter(Boolean);
  if (!lines.length) return;
  const btn = document.getElementById('liftAiBtn');
  btn.disabled = true;
  liftStatus('<span class="spin"></span>Reading those lines…');
  try {
    const prompt =
`You convert gym set logs into structured JSON for a training tracker.
Transcribe only what is written. Never invent an exercise, a weight or a rep count that is not stated, and never total or average anything.
Return JSON: {"exercises":[{"name":<the exercise exactly as the user wrote it>,"rir":<reps in reserve if stated, else null>,"sets":[{"kg":<load in kilograms; 0 for a bodyweight movement with no added load>,"reps":<number>,"bw":<true only for a bodyweight movement such as a pull-up, dip or push-up>}]}]}
Expand shorthand: with a weight stated, "3x12" means three sets of twelve reps. Convert pounds to kilograms. One entry per exercise. Output JSON only, no prose.
Lines:
"""${lines.join('\n')}"""`;
    const txt = await aiComplete(prompt);
    let parsed;
    try { parsed = JSON.parse(txt); } catch(e){ parsed = LedgerCore.repairJson(txt); }
    const list = (parsed && (Array.isArray(parsed) ? parsed : parsed.exercises)) || [];
    const cat = exerciseCatalog();
    const got = list.map(e=>{
      const nm = String((e && e.name) || '').trim();
      const sets = ((e && e.sets) || []).map(s=>({
        kg: Math.max(0, +s.kg||0), reps: Math.round(+s.reps||0), bw: !!s.bw
      })).filter(s => s.reps>0 && (s.bw || s.kg>0));
      if (!nm || !sets.length) return null;
      const m = LedgerCore.matchExercise(nm, cat);
      return { raw: nm, name: m ? m.exercise.name : nm.charAt(0).toUpperCase()+nm.slice(1),
               id: m ? m.exercise.id : LedgerCore.exerciseId(nm), matched: !!m,
               sets: sets.map(s => s.bw ? {kg:s.kg, reps:s.reps, bw:true} : {kg:s.kg, reps:s.reps}),
               rir: (e.rir==null || e.rir==='') ? null : Math.max(0, Math.min(10, +e.rir||0)),
               bw: sets.some(s=>s.bw), viaAI: true };
    }).filter(Boolean);
    if (!got.length) throw new Error('the AI could not read those lines either');
    liftPending = { exercises: liftPending.exercises.concat(got), unresolved: [], errors: [] };
    renderLiftPending();
    liftStatus(`Read by ${escapeHtml(AI_VIA)} — check the numbers before adding.`);
  } catch(err){
    liftStatus('AI read failed: '+escapeHtml(err.message), true);
  } finally { btn.disabled = false; }
};

// ---- rendering ----
// The index of the logged exercise currently being edited in place, or null. Editing lets
// you fix a wrong name or a mis-typed set without deleting the whole exercise and re-logging
// it — the friction of "one bad set means start over" that the delete-only card forced.
let liftEditIdx = null;
// One exercise as a text line the parser round-trips: "Name  60kgx8, 60kgx7". rir is edited
// in its own field, so it is deliberately left off the sets line here.
function exerciseEditLine(ex){ return (ex.sets||[]).map(SET_IN).join(', '); }
// ---- the exercise cards ------------------------------------------------------
// One card per exercise: planned ones first (from the calendar, when there is a plan for the
// day), then anything else logged today. A card is the name and its target on one line, a
// "last: …" line in the mono face, and a row of set chips: logged sets filled (tap one to toggle
// it as a warm-up), the rest of the planned sets dashed. Everything a logged exercise used to
// show — volume, e1RM, fatigue readout, RIR, edit, remove — is still here: the fatigue warning
// stays in view, the rest sits behind the card's own Details disclosure.
function planSetCount(target){
  const m = /^\s*(\d{1,2})\s*[x×*]/i.exec(String(target||''));
  return m ? Math.min(12, +m[1]) : 0;
}
function liftPlanDay(){
  const c = liftPlanCache();
  return (c && !c.unavailable) ? (c.sessions||[]).filter(s => s.date === VIEW_DATE) : [];
}
function renderLiftSession(all, W){
  const w = all[VIEW_DATE] || workoutFor(VIEW_DATE);
  document.getElementById('liftDate').textContent = VIEW_DATE===ACTIVE_DATE ? 'today' : prettyDate(VIEW_DATE);
  document.getElementById('liftSplit').textContent = usesSplit() ? ' · ' + splitForDate(VIEW_DATE) : '';
  const el = document.getElementById('liftSession');
  const exs = w.exercises || [];
  const planned = [];
  // The planner's session (coach.js) replaces the calendar rows when it is today's list: by
  // default when the calendar has nothing for the day, or after "Use this plan".
  const coach = typeof coachPlanFor === 'function' && typeof LedgerPlanner !== 'undefined' ? coachPlanFor(VIEW_DATE) : null;
  const coachOn = coachListActive(coach);
  if (coachOn) coachPlannedRows(coach).forEach(r => planned.push(r));
  else liftPlanDay().forEach((s, si) => (s.exercises||[]).forEach((x, xi) => {
    const n = planLiftName(x.name);
    const full = String(x.name||''), bare = full.replace(/\s*[—(].*$/, '').trim() || full.trim();
    planned.push({ si, xi, x, id: n.id, log: n.log, bare, matched: n.matched, hasHistory: n.hasHistory, note: full.slice(bare.length).replace(/^[\s—-]+/, '') });
  }));
  if (!exs.length && !planned.length && !liftQuick){
    el.innerHTML = '<div class="empty">Nothing logged for this day.</div>';
    liftEditIdx = null;
    return;
  }
  if (liftEditIdx != null && liftEditIdx >= exs.length) liftEditIdx = null;
  const bwKg = LedgerCore.weightAt(W, VIEW_DATE);

  // Pair each planned exercise with the logged one of the same catalogue id; what is left over
  // is logged-but-unplanned and follows after the plan.
  const used = new Set(), cards = [];
  planned.forEach(p => {
    const i = exs.findIndex((e, ix) => e && e.id === p.id && !used.has(ix));
    if (i >= 0) used.add(i);
    cards.push({ p, i });
  });
  exs.forEach((e, i) => { if (!used.has(i)) cards.push({ p: null, i }); });
  // A lift picked from the search box has no card yet: it gets one at the top.
  const cardId = c => c.p ? c.p.id : exs[c.i].id;
  if (liftQuick && !cards.some(c => cardId(c) === liftQuick.id)) cards.unshift({ p: null, i: -1 });

  const kindTag = p => (p.gen && p.gen.block === 'legs' ? '<span class="tag mine">leg block</span>' : '')
    + `<span class="tag">${p.x.kind === '--' ? 'drill' : p.x.kind === 'C' ? 'comp' : 'iso'}</span>`;
  const card = ({ p, i }) => {
    const ex = i >= 0 ? exs[i] : null;
    if (ex && i === liftEditIdx) return renderLiftExEditor(ex, i);
    const sets = ex ? (ex.sets||[]) : [];
    const working = sets.filter(s => !s.warmup).length;
    const m = ex ? LedgerCore.sessionMetrics(ex.sets, {bodyweightKg: bwKg, rir: ex.rir}) : null;
    const name = p ? p.bare : ex ? ex.name : liftQuick.name, id = p ? p.id : ex ? ex.id : liftQuick.id;
    const quick = liftQuick && liftQuick.id === id;
    const right = p ? (p.x.target || '') : !ex ? '' : (m.bestE1RM ? `${m.bestE1RM.toFixed(1)} e1RM` : `${sets.length} set${sets.length===1?'':'s'}`);
    const last = (p && p.x.kind === '--') ? '' : planLastTop(id);
    const todo = p ? Math.max(0, Math.min(12, (p.sets != null ? p.sets : planSetCount(p.x.target)) - working)) : 0;
    const chips = sets.map((s,si)=>
      `<button type="button" class="set-chip done${s.warmup?' warm':''}" data-set="${i}.${si}" title="Tap to edit, toggle warm-up, or delete">${SET_TXT(s)}${s.warmup?' <span class="wu">wu</span>':''}</button>`
    ).join('') + (quick || (p && p.x.kind === '--') ? '' : Array.from({length: Math.max(1, todo)}, (_, k)=>
      `<button type="button" class="set-chip plan" data-quick="${escapeAttr(id)}">${todo ? `set ${working + k + 1}` : '+ set'}</button>`).join(''));
    const head = `<div class="xc-h"><b class="xc-n">${escapeHtml(name)}${p ? kindTag(p) : ''}</b><i class="xc-t">${escapeHtml(right)}</i></div>`
      + (p && p.note ? `<div class="xc-note">${escapeHtml(p.note)}</div>` : '')
      + (p && p.gen ? `<div class="xc-note">${escapeHtml(p.gen.reasonText)}</div>` : '')
      + (p && p.gen && p.gen.notes && p.gen.notes.length ? `<div class="xc-cue">${p.gen.notes.map(escapeHtml).join(' · ')}</div>` : '')
      + (last ? `<div class="xc-last">${escapeHtml(last)}</div>` : '');
    // Tapping a planned card opens its set logger; a drill has no load, so it goes to the text box.
    const top = p ? `<button type="button" class="xc-add" data-plan="${p.si}:${p.xi}" title="Log ${escapeAttr(p.log)}">${head}</button>` : head;
    const warmN = sets.filter(s => s.warmup).length;
    const more = ex ? `<details class="xc-more">
        <summary>Details · reps in reserve · edit</summary>
        <div class="lift-sub">${m.sets} set${m.sets===1?'':'s'} · ${Math.round(m.volume).toLocaleString()} kg volume`
          + (m.bestE1RM ? ` · best e1RM ${m.bestE1RM.toFixed(1)} kg` : '')
          + (warmN ? ` · ${warmN} warm-up${warmN===1?'':'s'} excluded` : '')
          + (m.incomplete ? ` · <span style="color:var(--brass)">log a weight to score this</span>` : '') + `</div>
        <div class="lift-rir"><label for="slr${i}" title="How many more reps you had in you on your hardest set. Guess it — only the change over time is ever read, so a consistent personal bias cancels out.">Reps left in the tank on your hardest set</label>
          <input type="number" id="slr${i}" data-lr="${i}" min="0" max="10" step="1"
                 value="${ex.rir==null?'':ex.rir}" placeholder="–"></div>
        <div class="lift-ex-btns">
          <button type="button" class="lift-edit" data-le="${i}" aria-label="Edit ${escapeAttr(ex.name)}" title="Edit">${uiIcon('edit', 17)}</button>
          <button type="button" class="lift-del" data-lx="${i}" aria-label="Remove ${escapeAttr(ex.name)} from this session" title="Remove">${uiIcon('trash', 17)}</button>
        </div>
      </details>` : '';
    const done = p && todo === 0 && working > 0;
    const swap = p && p.gen && !working ? coachSwapHTML(coach, p.gen, p.xi) : '';
    // A calendar row whose lift has no logged sessions (no match, or a match he never logged):
    // offer the top three lifts to link it to (planner.js linkCandidates). The choice becomes an
    // alias, which always wins over automatic matching, so the row ticks off.
    const link = p && !p.gen && !p.hasHistory && p.x.kind !== '--' ? liftLinkHTML(p) : '';
    return `<article class="xc${p ? ' xc-planned' : ''}${p && p.gen ? ' xc-gen' : ''}${done ? ' xc-done' : ''}">${top}
      ${chips ? `<div class="xc-sets">${chips}</div>` : ''}${quick ? liftQuickHTML(working + 1) : ''}${ex ? fatigueLine(ex) : ''}${swap}${link}${more}</article>`;
  };
  // The generated session says how long it should take and what did not fit.
  const genHead = coachOn ? `<div class="tactical lift-session-read">Planned session · about ${coach.session.minutes} min`
    + (coach.session.legBlock ? ' · leg block first' : '')
    + (coach.session.dropped.length ? ` · dropped for time: ${coach.session.dropped.map(d => escapeHtml(d.name)).join(', ')}` : '')
    + (coach.session.lowerOffer && coach.session.lowerOffer.status === 'passed' && coach.session.lowerOffer.daysSince != null
      ? ` · Legs: ${coach.session.lowerOffer.daysSince} days ago. Add them any day you like.` : '')
    + ((coach.session.notes||[]).length ? ` · ${coach.session.notes.map(n => escapeHtml(n.text)).join(' · ')}` : '') + '</div>' : '';
  el.innerHTML = genHead + cards.map(card).join('');
  if (coachOn) bindCoachSwaps(el, coach);
  el.querySelectorAll('[data-link]').forEach(b=>{
    b.onclick = ()=>{
      const cat = LedgerPlanner.linkAlias(exerciseCatalog(), b.dataset.link, b.dataset.cal);
      if (!cat) return;
      saveCatalog(cat); haptic(); render();
      toast(`“${b.dataset.bare}” now logs as ${b.dataset.name}`);
    };
  });

  if (exs.length){
    const perf=LedgerCore.sessionPerformance(w,Object.keys(all).map(d=>all[d]),{weights:W});
    const timing=w.startedAt?`${new Date(w.startedAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}`
      +(w.endedAt&&w.endedAt!==w.startedAt?`–${new Date(w.endedAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}`:''):'';
    const duration=w.startedAt&&w.endedAt?Math.max(0,Math.round((Date.parse(w.endedAt)-Date.parse(w.startedAt))/60000)):0;
    const meta=document.createElement('div');meta.className='tactical lift-session-read';
    meta.innerHTML=(timing?`Session ${escapeHtml(timing)}${duration?` · ${duration} min`:''}`:'Session time starts with the first logged sets')
      +(perf.status==='ok'?` · <b>${perf.scorePct>=0?'+':''}${perf.scorePct.toFixed(1)}% vs expected</b> across ${perf.n} comparable lift${perf.n===1?'':'s'} <span class="lift-conf ${CONF_CLS[perf.confidence]||'low'}">${perf.confidence}</span>`:' · expected-vs-actual appears after repeated lifts');
    el.appendChild(meta);
  }
  el.querySelectorAll('[data-le]').forEach(s=>{
    s.onclick = ()=>{ liftEditIdx = +s.dataset.le; renderLiftSession(allWorkouts(), weightSeries()); };
  });
  el.querySelectorAll('[data-lx]').forEach(s=>{
    s.onclick = ()=>{
      const i = +s.dataset.lx, cur = workoutFor(VIEW_DATE);
      const ex = cur.exercises[i];
      if (!ex) return;
      if (liftEditIdx === i) liftEditIdx = null;
      else if (liftEditIdx != null && i < liftEditIdx) liftEditIdx--;
      const at=new Date().toISOString();cur._tombstones=cur._tombstones||{};
      cur._tombstones[ex._id]=at;(ex.sets||[]).forEach(x=>cur._tombstones[x._id]=at);
      cur.exercises.splice(i,1); saveWorkout(cur); render();
      toast(`Removed ${ex.name}`, { undo: ()=>{
        const back = workoutFor(VIEW_DATE);
        delete back._tombstones[ex._id];(ex.sets||[]).forEach(x=>delete back._tombstones[x._id]);
        back.exercises.splice(i, 0, ex); saveWorkout(back); render();
      } });
    };
  });
  // Tap a set to edit weight/reps, toggle warm-up, or delete it.
  el.querySelectorAll('[data-set]').forEach(btn=>{
    btn.onclick = ()=>{
      const [i,si] = btn.dataset.set.split('.').map(Number);
      openSetActionSheet(i, si);
    };
  });
  el.querySelectorAll('input[data-lr]').forEach(inp=>{
    inp.onchange = ()=>{
      const i = +inp.dataset.lr, cur = workoutFor(VIEW_DATE), v = inp.value.trim();
      if (!cur.exercises[i]) return;
      cur.exercises[i].rir = v==='' ? null : Math.max(0, Math.min(10, +v||0));
      cur.exercises[i].updatedAt=new Date().toISOString();
      saveWorkout(cur); render();
    };
  });
  el.querySelectorAll('[data-plan]').forEach(b=>{
    b.onclick = ()=>{
      const [si, xi] = b.dataset.plan.split(':').map(Number);
      const p = planned.filter(q => q.si === si && q.xi === xi)[0];   // si -1 = a generated row
      if (!p) return;
      if (p.x.kind === '--'){ insertLiftName(p.log); return; }
      if (liftQuick && liftQuick.id === p.id) liftQuick = null; else openLiftQuick(p.id, p.log, p.gen && p.gen.prescription);
      render();
    };
  });
  el.querySelectorAll('[data-quick]').forEach(b=>{
    b.onclick = ()=>{
      const p = planned.filter(q => q.id === b.dataset.quick)[0], ex = exs.filter(e => e.id === b.dataset.quick)[0];
      openLiftQuick(b.dataset.quick, ex ? ex.name : p.log, p && p.gen && p.gen.prescription);
      render();
    };
  });
  bindLiftQuick(el);
  // Deload marker: a deliberate light day should not read as regression, so it can be excluded
  // from every lift's trend fit while still being kept as the session you actually did.
  if (exs.length){
    const foot = document.createElement('label');
    foot.className = 'lift-deload';
    foot.innerHTML = `<input type="checkbox" id="liftDeload"${w.deload?' checked':''}> `
      + `Deload day <span class="ink-dim">— logged, but excluded from progression trends</span>`;
    el.appendChild(foot);
    const dcb = document.getElementById('liftDeload');
    if (dcb) dcb.onchange = ()=>{
      const cur = workoutFor(VIEW_DATE);
      if (dcb.checked) cur.deload = true; else delete cur.deload;
      saveWorkout(cur); render();
      toast(dcb.checked ? 'Marked as a deload — kept out of trends' : 'Deload flag cleared');
    };
  }
  bindLiftEditor(w);
}
// The inline editor a logged exercise turns into. Name and sets are free text so a rename
// ("Cable Overhead Extensions" → "Triceps Overhead Extensions") re-matches the catalogue and
// keeps the trend line intact; the sets reuse the same grammar as the main logger.
function renderLiftExEditor(ex, i){
  return `<div class="lift-ex lift-ex-editing">
    <div class="lift-ex-head"><span class="lift-ex-name">Editing</span></div>
    <label for="leName${i}" class="lift-edit-lbl">Exercise</label>
    <input type="text" id="leName${i}" class="lift-edit-in" value="${escapeAttr(ex.name)}">
    <label for="leSets${i}" class="lift-edit-lbl">Sets <span class="ink-dim">— e.g. 60kgx8, 60kgx7 · bwx12 · bw+10kgx8</span></label>
    <input type="text" id="leSets${i}" class="lift-edit-in" value="${escapeAttr(exerciseEditLine(ex))}">
    <label for="leRir${i}" class="lift-edit-lbl">Reps left in the tank on your hardest set</label>
    <input type="number" id="leRir${i}" class="lift-edit-in" min="0" max="10" step="1" value="${ex.rir==null?'':ex.rir}" placeholder="–">
    <div class="tactical bad" id="leMsg${i}" hidden></div>
    <div class="footer-actions" style="grid-template-columns:1fr 1fr;margin-top:8px">
      <button type="button" class="ghost" data-lecancel="${i}">Cancel</button>
      <button type="button" data-lesave="${i}">Save</button>
    </div>
  </div>`;
}
function bindLiftEditor(w){
  const el = document.getElementById('liftSession');
  const cancel = el.querySelector('[data-lecancel]');
  if (cancel) cancel.onclick = ()=>{ liftEditIdx = null; renderLiftSession(allWorkouts(), weightSeries()); };
  const save = el.querySelector('[data-lesave]');
  if (!save) return;
  save.onclick = ()=>{
    const i = +save.dataset.lesave;
    const nameV = (document.getElementById('leName'+i).value||'').trim();
    const setsV = (document.getElementById('leSets'+i).value||'').trim();
    const rirRaw = (document.getElementById('leRir'+i).value||'').trim();
    const msg = document.getElementById('leMsg'+i);
    const fail = t => { msg.hidden = false; msg.textContent = t; };
    if (!nameV) return fail('Give the exercise a name.');
    if (!setsV) return fail('Enter at least one set, or remove the exercise.');
    // Reuse the logger's grammar: one line of "name sets" parses to the same shape we store.
    const parsed = LedgerCore.parseWorkout(nameV + ' ' + setsV, exerciseCatalog());
    const p = parsed.exercises[0];
    if (!p || !p.sets.length) return fail('Could not read those sets. Try "60kgx8, 60kgx7".');
    const cur = workoutFor(VIEW_DATE);
    if (!cur.exercises[i]){ liftEditIdx = null; render(); return; }
    const rir = rirRaw==='' ? (p.rir==null ? null : p.rir) : Math.max(0, Math.min(10, +rirRaw||0));
    // A rename onto an exercise the catalogue hasn't seen joins it, same as first-time logging.
    let cat = exerciseCatalog();
    if (!cat.some(c=>c.id===p.id)) saveCatalog(cat.concat([{id:p.id, name:p.name, aliases:[]}]));
    const old=cur.exercises[i],now=new Date().toISOString();cur._tombstones=cur._tombstones||{};
    (old.sets||[]).forEach(s=>cur._tombstones[s._id]=now);
    const exObj = {_id:old._id,id:p.id,name:p.name,rir,loggedAt:old.loggedAt,updatedAt:now,
      sets:p.sets.map((s,idx)=>{
        const prev = (old.sets||[])[idx];
        const warmup = !!(prev && prev.warmup && +prev.kg === +s.kg && +prev.reps === +s.reps);
        return Object.assign({},s,warmup?{warmup:true}:{},{_id:newRecordId('set'),loggedAt:now,updatedAt:now});
      })};
    if (old.equipment) exObj.equipment = old.equipment;
    cur.exercises[i] = exObj;
    saveWorkout(cur); liftEditIdx = null; haptic(); render();
    toast(`Updated ${p.name}`);
  };
}
// A dropdown of exercises the user has ACTUALLY LOGGED — never the seed catalogue, which
// buried the handful they use under fifty they don't. This split's exercises come first (so a
// Push day offers push work, not whatever was trained most recently), the rest follow. Keyed
// by id so a name whose spelling drifted collapses to one entry; the latest session wins the
// display name, and most-recently-trained sorts to the top of each group. Choosing one drops
// the canonical name into the logger, ready for the sets.
// ---- find an exercise -------------------------------------------------------
// A search box at the top of the logger. Exercises you have logged come first (today's split,
// then most recent), then the rest of the catalogue. Each typed word must start a word in the
// name, an alias or a muscle, so "squ" finds Squat and "rdl" finds Romanian deadlift.
let liftFindList = [];
function liftFindCandidates(all){
  const todaySplit = splitForDate(VIEW_DATE);
  const seen = {};
  Object.keys(all).sort().forEach(d=>{
    const w = all[d];
    (w.exercises||[]).forEach(ex=>{
      if (!ex || !ex.id || !ex.name) return;
      const e = seen[ex.id] || (seen[ex.id] = { id:ex.id, name:ex.name, last:d, inSplit:false });
      e.name = ex.name; e.last = d;
      if ((w.split||'') === todaySplit) e.inSplit = true;
    });
  });
  const cat = exerciseCatalog();
  const byId = {}; cat.forEach(c=>{ byId[c.id] = c; });
  const logged = Object.values(seen)
    .sort((a,b)=> (b.inSplit - a.inSplit) || (a.last < b.last ? 1 : a.last > b.last ? -1 : 0))
    .map(e=> ({ id:e.id, name:e.name, rec: byId[e.id] || { name:e.name, aliases:[] }, logged:true }));
  const rest = cat.filter(c=>!seen[c.id]).sort((a,b)=> a.name<b.name?-1:1)
    .map(c=> ({ id:c.id, name:c.name, rec:c, logged:false }));
  return logged.concat(rest);
}
function insertLiftName(name){
  const inp = document.getElementById('liftInput');
  const base = (inp.value||'').replace(/\s+$/,'');
  inp.value = (base ? base + '\n' : '') + name + ' ';   // each pick on its own line, ready for sets
  inp.focus();
  inp.setSelectionRange(inp.value.length, inp.value.length);
  renderLiftPreview();   // programmatic value change fires no input event
}
function renderLiftFind(){
  const inp = document.getElementById('liftFind'), out = document.getElementById('liftFindResults');
  if (!inp || !out) return;
  const q = inp.value.trim();
  if (!q){ out.hidden = true; out.innerHTML = ''; return; }
  // The logger's own abbreviations apply here too: "rdl" → romanian deadlift, "ohp", "db"…
  const qx = q.toLowerCase().split(/\s+/).map(w => LedgerCore.LIFT_ABBR[w] || w).join(' ');
  // Name or alias matches first; muscle-only matches ("lat" → rows, which train the lats) after.
  const words = qx.split(/\s+/).filter(Boolean);
  const named = x => {
    const tokens = [x.name, x.rec.name].concat(x.rec.aliases||[]).join(' ').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return words.every(w => tokens.some(t => t.startsWith(w)));
  };
  const hits = liftFindList.filter(x => named(x))
    .concat(liftFindList.filter(x => !named(x) && catalogMatches(x.rec, qx))).slice(0, 6);
  out.hidden = false;
  out.innerHTML = hits.length
    ? hits.map((x,i)=>`<button type="button" class="lift-find-row" data-find="${i}">
        <span class="lift-find-name">${escapeHtml(x.name)}</span>
        <span class="lift-find-last">${x.logged ? escapeHtml(planLastTop(x.id)) : 'not logged yet'}</span></button>`).join('')
    : `<div class="lift-sub" style="margin:4px 0 8px">No match for “${escapeHtml(q)}”. Type it in the box below and it is added when you log it.</div>`;
  out.querySelectorAll('[data-find]').forEach(b=>{
    b.onclick = ()=>{ pickLiftFind(hits[+b.dataset.find]); };
  });
  out._hits = hits;
}
function pickLiftFind(x){
  if (!x) return;
  const inp = document.getElementById('liftFind');
  inp.value = ''; inp.blur(); renderLiftFind();
  openLiftQuick(x.id, x.name); render();
  const qs = document.querySelector('#liftSession .qs');
  if (qs) qs.closest('.xc').scrollIntoView({ block:'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}
function renderLiftPicker(all){
  liftFindList = liftFindCandidates(all);
  const inp = document.getElementById('liftFind');
  if (inp && !inp.oninput){
    inp.oninput = renderLiftFind;
    inp.onkeydown = ev => {
      if (ev.key === 'Enter'){ ev.preventDefault(); const h = document.getElementById('liftFindResults')._hits; if (h && h.length) pickLiftFind(h[0]); }
      if (ev.key === 'Escape'){ inp.value = ''; renderLiftFind(); }
    };
  }
  renderLiftFind();
}
// The weekly split is optional: with every day left on "Rest" the planner decides, and calling a
// training day "Rest" would be wrong.
function usesSplit(){ return TRAIN.split.some(s => LedgerCore.isTrainingSplit(s)); }
function openSetActionSheet(exIdx, setIdx){
  const targetDate = VIEW_DATE;
  const cur = workoutFor(targetDate);
  const ex = cur.exercises[exIdx];
  const s = ex && ex.sets && ex.sets[setIdx];
  if (!ex || !s) return;
  openSheet((sheet, close)=>{
    sheetHead(sheet, `${ex.name} · Set ${setIdx + 1}`);
    const row = document.createElement('div');
    row.className = 'targets-grid';
    row.innerHTML = `<div><label for="saKg">${s.bw ? 'Added kg' : 'Weight (kg)'}</label><input type="number" id="saKg" min="0" step="any" inputmode="decimal" value="${s.kg}"></div>`
      + `<div><label for="saReps">Reps</label><input type="number" id="saReps" min="1" step="1" inputmode="numeric" value="${s.reps}"></div>`;
    sheet.appendChild(row);
    const wuLab = document.createElement('label');
    wuLab.className = 'chk weigh-chk';
    const wuCb = document.createElement('input');
    wuCb.type = 'checkbox';
    wuCb.checked = !!s.warmup;
    wuLab.appendChild(wuCb);
    wuLab.appendChild(document.createTextNode(' Warm-up set'));
    sheet.appendChild(wuLab);

    const kgEl = row.querySelector('#saKg'), repsEl = row.querySelector('#saReps');
    const saveSet = ()=>{
      const kg = +kgEl.value || 0;
      const reps = Math.round(+repsEl.value || 0);
      if (!(reps > 0)){ repsEl.focus(); return; }
      if (!s.bw && !(kg > 0)){ kgEl.focus(); toast('Weight must be above 0.', { tone:'warn' }); return; }
      const w = workoutFor(targetDate);
      const tEx = w.exercises[exIdx], tS = tEx && tEx.sets && tEx.sets[setIdx];
      if (!tS){ close(null); return; }
      tS.kg = kg; tS.reps = reps;
      if (wuCb.checked) tS.warmup = true; else delete tS.warmup;
      tS.updatedAt = new Date().toISOString();
      tEx.updatedAt = tS.updatedAt;
      saveWorkout(w); haptic(); close('saved'); render();
      toast(`Updated set ${setIdx + 1}: ${SET_TXT(tS)}`);
    };
    [kgEl, repsEl].forEach(inp => inp.addEventListener('keydown', ev => { if (ev.key === 'Enter'){ ev.preventDefault(); saveSet(); } }));

    const actions = document.createElement('div');
    actions.className = 'footer-actions sa-actions';
    const delBtn = document.createElement('button');
    delBtn.type = 'button'; delBtn.className = 'danger'; delBtn.textContent = 'Delete set';
    delBtn.onclick = ()=>{
      const w = workoutFor(targetDate);
      const tEx = w.exercises[exIdx];
      const gone = tEx && tEx.sets && tEx.sets[setIdx];
      if (!gone){ close(null); return; }
      const at = new Date().toISOString();
      const exCopy = JSON.parse(JSON.stringify(tEx));
      w._tombstones = w._tombstones || {};
      w._tombstones[gone._id] = at;
      tEx.sets.splice(setIdx, 1);
      const removedEx = tEx.sets.length === 0;
      if (removedEx){ w._tombstones[tEx._id] = at; w.exercises.splice(exIdx, 1); }
      else { tEx.updatedAt = at; }
      saveWorkout(w); close('deleted'); render();
      toast(`Removed set ${setIdx + 1} from ${exCopy.name}`, { undo: ()=>{
        if (VIEW_DATE !== targetDate) return;
        const back = workoutFor(targetDate);
        delete back._tombstones[gone._id];
        if (removedEx){
          delete back._tombstones[exCopy._id];
          back.exercises.splice(Math.min(exIdx, back.exercises.length), 0, exCopy);
        } else if (back.exercises[exIdx]){
          back.exercises[exIdx].sets.splice(Math.min(setIdx, back.exercises[exIdx].sets.length), 0, gone);
        }
        saveWorkout(back); render();
      } });
    };
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button'; cancelBtn.className = 'ghost'; cancelBtn.textContent = 'Cancel';
    cancelBtn.onclick = ()=> close(null);
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button'; saveBtn.textContent = 'Save';
    saveBtn.onclick = saveSet;
    actions.append(delBtn, cancelBtn, saveBtn);
    sheet.appendChild(actions);
    return repsEl;
  });
}

function renderLiftChips(all){
  const el = document.getElementById('liftChips'); if (!el) return;
  if (!usesSplit()){ el.hidden = true; el.innerHTML = ''; return; }
  const sp = splitForDate(VIEW_DATE);
  const past = Object.keys(all).filter(x => x < VIEW_DATE && (all[x].exercises||[]).length).sort();
  // Only the last session of TODAY'S split — repeating a different split (offering "Repeat
  // Pull" on a push day) is never what you want, so with no same-split history the chip stays
  // hidden rather than suggesting the wrong day's work.
  const d = past.filter(x => (all[x].split||'') === sp).pop();
  if (!d){ el.hidden = true; el.innerHTML=''; return; }
  el.hidden = false;
  el.innerHTML = `<button type="button" class="chip" id="liftRepeat">${uiIcon('repeat', 14)} Repeat ${usesSplit() ? escapeHtml(all[d].split || sp) : 'last session'} <small>${prettyDate(d)}</small></button>`;
  document.getElementById('liftRepeat').onclick = ()=>{
    // Pre-fill last time's loads so logging is mostly confirming numbers, not typing them.
    document.getElementById('liftInput').value = (all[d].exercises||[]).map(ex=>
      `${ex.name} ${(ex.sets||[]).map(SET_IN).join(', ')}` + (ex.rir!=null ? ` rir ${ex.rir}` : '')
    ).join('\n');
    document.getElementById('liftInput').focus();
    renderLiftPreview();   // programmatic value change fires no input event
  };
}
const VERDICT_LABEL = { progressing:'progressing', stalled:'stalled', grinding:'grinding',
                        'effort-drift':'effort drift', regressing:'regressing', thin:'building data' };
const CONF_LABEL = { high:'high confidence', medium:'medium confidence', low:'low confidence · provisional' };
const CONF_CLS   = { high:'high', medium:'med', low:'low' };
function pctTxt(p){ return (p>0?'+':'') + p.toFixed(1) + '%/month'; }
function renderLiftTrends(rows){
  const wrap = document.getElementById('liftTrends'); if (!wrap) return;
  if (!rows.length){ wrap.innerHTML = '<div class="empty">Log a few sessions and the trends appear here.</div>'; return; }
  // Most recently trained first; strength lifts win a tie, since they carry the verdict.
  rows = rows.slice().sort((a,b)=>
    (a.lastDate < b.lastDate ? 1 : a.lastDate > b.lastDate ? -1 : 0) ||
    (a.t.cls === b.t.cls ? 0 : a.t.cls === 'strength' ? -1 : 1));
  wrap.innerHTML = rows.map(r=>{
    const t = r.t;
    // Which metric this lift is judged on, and why. e1RM is only meaningful at low effective
    // reps; past the cap the app tracks work capacity instead — a genuine strength-endurance
    // signal, not a lesser one, so it gets the same trend, margin and confidence treatment.
    const capNote = t.setsTotal && t.setsCapped
      ? ` · ${t.setsCapped} of ${t.setsTotal} sets past ${LedgerCore.LIFT_REP_CAP} effective reps`
      : '';
    const metricNote = t.cls === 'volume'
      ? `strength-endurance — judged on work capacity (load × effective reps), since the reps run past the e1RM cap${capNote}`
      : `judged on e1RM${capNote}`;
    let main, meta = '', sub = '';
    if (t.verdict === 'thin'){
      const need = Math.max(1, t.sessionsNeeded);
      main = `${t.sessions} session${t.sessions===1?'':'s'} logged · ${need} more before the first read`;
      sub = metricNote;
    } else {
      const label = t.cls === 'volume' ? 'capacity' : 'e1RM';
      const unit = t.cls === 'volume' ? '' : ' kg';
      const moe = t.pctSE != null ? ` <span class="ink-dim">±${t.pctSE.toFixed(1)}</span>` : '';
      main = `${label} ${t.last.toFixed(1)}${unit} · ${pctTxt(t.pctPerMonth)}${moe}`;
      // The margin of error and the earned confidence tier, always in view, right under the
      // headline number — so a three-session read reads as the provisional thing it is.
      meta = `${t.n} sessions over ${t.spanDays} days · `
        + `<span class="lift-conf ${CONF_CLS[t.confidence]||''}">${CONF_LABEL[t.confidence]||t.confidence}</span>`;
      if (t.verdict === 'grinding')
        sub = t.volPctPerMonth > 0
          ? `Volume is up ${pctTxt(t.volPctPerMonth)} for the same top set — more work, same output.`
          : `Effort is climbing for the same top set — more work, same output.`;
      if (t.verdict === 'effort-drift')
        sub = `You are stopping ${Math.abs(t.rirPerMonth).toFixed(1)} reps further from failure than a month ago — the flat trend may be the reporting, not your strength.`;
      if (t.verdict === 'stalled')
        sub = `Output, volume and effort all flat. This is the real thing.`;
      // Honest hedge: when the move is smaller than its own error bar, or the read is still
      // provisional, say the direction isn't settled — it firms up as more sessions land.
      if ((t.verdict === 'progressing' || t.verdict === 'regressing') && t.separable === false)
        sub = (sub ? sub + ' ' : '') + `The change is within its ±${(t.pctSE||0).toFixed(1)} margin, so the direction isn't certain yet — it firms up with more sessions.`;
      else if (t.confidence === 'low')
        sub = (sub ? sub + ' ' : '') + `An early read from ${t.n} sessions; it sharpens as you log more.`;
      // Half your sets past the cap means the strength line is fit on the other half — worth
      // knowing before trusting a slope drawn through it.
      if (t.setsTotal && t.setsCapped / t.setsTotal >= 0.5)
        sub = (sub ? sub + ' ' : '') + metricNote.charAt(0).toUpperCase() + metricNote.slice(1) + '.';
    }
    const lm = t.latest;
    const lastLine = lm && lm.sets
      ? `last: ${Math.round(lm.topLoad)} kg top set · ${lm.sets} set${lm.sets===1?'':'s'} · ${Math.round(lm.volume).toLocaleString()} kg`
      : '';
    return `<div class="lift-ex">
      <div class="lift-ex-head">
        <span class="lift-ex-name">${escapeHtml(t.name)}</span>
        <span class="verdict v-${t.verdict}">${VERDICT_LABEL[t.verdict]||t.verdict}</span>
      </div>
      <div class="lift-sub">${main}</div>
      ${meta ? `<div class="lift-sub">${meta}</div>` : ''}
      ${lastLine ? `<div class="lift-sub">${lastLine}</div>` : ''}
      ${sub ? `<div class="lift-sub" style="color:var(--graphite)">${sub}</div>` : ''}
    </div>`;
  }).join('');
}
// Options for the catalogue's muscle/pattern tagging. A single primary muscle is enough to
// pull a lift into the per-muscle volume view; compounds credit their assistors from the seed.
const MUSCLE_OPTS = ['', 'chest','frontDelts','sideDelts','rearDelts','triceps','biceps','forearms',
  'lats','upperBack','traps','lowerBack','quads','hamstrings','glutes','calves','abs'];
// The full muscle map for a lift, primary first, assistors dimmed — so the seed lifts' built-in
// secondary muscles (bench also works front delts and triceps) are visible, not hidden behind a
// single primary dropdown. `src` labels where the map comes from: an explicit hand/AI tag, or the
// built-in seed default.
function muscleMapHTML(meta){
  if (!meta.muscles) return '';
  const ks = Object.keys(meta.muscles).sort((a,b)=>meta.muscles[b]-meta.muscles[a]);
  const parts = ks.map((g,i)=>{
    const nm = escapeHtml(LedgerCore.MUSCLE_LABEL[g]||g), w = meta.muscles[g];
    return i===0 ? `<b>${nm}</b>` : `+${nm} <span class="ink-dim">${w}</span>`;
  }).join(' · ');
  const src = meta.explicit ? 'tagged' : (meta.fromSeed ? 'seed' : '');
  return `<div class="cat-muscles">${parts}${src?` <span class="cat-src">${src}</span>`:''}</div>`;
}
// Every word typed must START a word in the exercise's name, aliases or muscle labels, so
// "curl bi" finds Bicep Curl and "rear" finds rear-delt work but not "forearms".
function catalogMatches(c, q){
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const meta = LedgerCore.exerciseMeta(c);
  const tokens = [c.name].concat(c.aliases||[], Object.keys(meta.muscles||{}).map(g => LedgerCore.MUSCLE_LABEL[g]||g),
    meta.pattern||'').join(' ').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return words.every(w => tokens.some(t => t.startsWith(w)));
}
function renderLiftCatalog(){
  const el = document.getElementById('liftCatalog'); if (!el) return;
  const search = document.getElementById('liftCatSearch');
  if (search && !search.oninput) search.oninput = renderLiftCatalog;   // table rebuilds; the box keeps focus
  const q = search ? search.value.trim() : '';
  const all = exerciseCatalog();
  const cat = all.filter(c => catalogMatches(c, q)).sort((a,b)=> a.name<b.name?-1:1);
  if (q && !cat.length){
    el.innerHTML = `<div class="tactical" style="margin-top:0">No exercise matches “${escapeHtml(q)}”. Log it once and it joins the catalogue.</div>`;
    updateCatAiBtn();
    return;
  }
  const muscleSel = (c, meta)=>{
    const cur = meta.muscles ? Object.keys(meta.muscles).sort((a,b)=>meta.muscles[b]-meta.muscles[a])[0] : '';
    const tagged = meta.tagged ? '' : ' untagged';
    return `<select class="cat-tag${tagged}" data-mus="${escapeAttr(c.id)}">`
      + MUSCLE_OPTS.map(m=>`<option value="${m}"${m===cur?' selected':''}>${m?escapeHtml(LedgerCore.MUSCLE_LABEL[m]||m):(meta.tagged?'(seed)':'— untagged —')}</option>`).join('')
      + `</select>`;
  };
  const patSel = (c, meta)=>`<select class="cat-tag" data-pat="${escapeAttr(c.id)}">`
      + ['','compound','isolation'].map(v=>`<option value="${v}"${v===(meta.pattern||'')?' selected':''}>${v||'—'}</option>`).join('') + `</select>`;
  el.innerHTML = (q ? `<div class="lift-sub" style="margin:0 0 6px">${cat.length} of ${all.length} exercises</div>` : '')
    + `<table><thead><tr><th>Exercise</th><th>Muscle</th><th>Type</th><th></th></tr></thead><tbody>`
    + cat.map(c=>{
      const meta = LedgerCore.exerciseMeta(c);
      return `<tr><td>${escapeHtml(c.name)}`
        + ((c.aliases||[]).length?`<br><span class="ink-dim" style="font-size:var(--fs-1)">${escapeHtml(c.aliases.join(', '))}</span>`:'')
        + muscleMapHTML(meta)
        + `</td><td>${muscleSel(c, meta)}</td><td>${patSel(c, meta)}</td>`
        + `<td><button type="button" class="lift-del" data-cd="${escapeAttr(c.id)}" aria-label="Remove ${escapeAttr(c.name)} from the catalogue" title="Remove">${uiIcon('trash', 16)}</button></td></tr>`;
    }).join('')
    + `</tbody></table>`;
  // Tagging writes a primary-muscle override (weight 1.0) onto the catalogue record. The seed
  // still supplies assistors for known compounds; an explicit tag wins where it is set.
  const patch = (id, fn)=>{
    const list = exerciseCatalog().slice();
    const i = list.findIndex(c=>c.id===id); if (i<0) return;
    list[i] = Object.assign({}, list[i]); fn(list[i]);
    saveCatalog(list); render();
  };
  el.querySelectorAll('[data-mus]').forEach(sel=>{
    sel.onchange = ()=> patch(sel.dataset.mus, c=>{
      if (!sel.value){ delete c.muscles; return; }
      // Promote the chosen group to primary (1.0) but KEEP the existing assistors — a seed
      // compound's built-in secondary muscles must survive a primary tweak, not be flattened
      // to one muscle. (A truly untagged lift has none, so this still writes just the primary.)
      const cur = LedgerCore.exerciseMeta(c).muscles || {};
      const oldPrimary = Object.keys(cur).sort((a,b)=>cur[b]-cur[a])[0];
      const rest = Object.keys(cur).filter(g=>g!==sel.value).map(g=>({
        group:g, weight:(g === oldPrimary && cur[g] >= 1) ? 0.5 : cur[g]
      }));
      c.muscles = [{group: sel.value, weight: 1}].concat(rest);
    });
  });
  el.querySelectorAll('[data-pat]').forEach(sel=>{
    sel.onchange = ()=> patch(sel.dataset.pat, c=>{ if (sel.value) c.pattern = sel.value; else delete c.pattern; });
  });
  el.querySelectorAll('[data-cd]').forEach(s=>{
    s.onclick = ()=>{
      const before = exerciseCatalog();
      const gone = before.filter(c=>c.id === s.dataset.cd)[0];
      saveCatalog(before.filter(c=>c.id !== s.dataset.cd));
      renderLiftCatalog();
      toast(`Removed ${gone ? gone.name : 'exercise'} — logged sessions keep their data`,
        { tone:'warn', undo: ()=>{ saveCatalog(before); renderLiftCatalog(); } });
    };
  });
  updateCatAiBtn();
  if (typeof renderCatAiReview === 'function') renderCatAiReview();
}
// Which catalogue lifts still have no muscle tag at all — the auto pass targets these.
function untaggedExercises(){ return exerciseCatalog().filter(c=>!LedgerCore.exerciseMeta(c).tagged); }
// Two AI affordances. The first offers to tag anything still UNTAGGED, and surfaces on its own
// the moment a newly-logged lift needs it. The second re-tags EVERY exercise — the seed lifts
// included — so their assistor muscles get written onto the record as an explicit map the user
// can see, review and feed to the per-muscle trends, instead of relying on the built-in default
// (or, for a lift a user hand-tagged to a single primary, restoring the assistors that lost).
function updateCatAiBtn(){
  const ai = hasAI();
  const un = untaggedExercises().length, all = exerciseCatalog().length;
  const btn = document.getElementById('catAiBtn');
  if (btn){
    btn.hidden = !(un && ai);
    btn.textContent = `✨ Categorise ${un} untagged exercise${un===1?'':'s'} with AI`;
  }
  const allBtn = document.getElementById('catAiAllBtn');
  if (allBtn){
    // Hide the "all" button while the untagged one is doing the same job on an all-untagged
    // catalogue; otherwise offer it whenever there is anything to enrich.
    allBtn.hidden = !(all && ai) || (un === all);
    allBtn.textContent = `✨ Re-tag all ${all} exercises with AI — adds assistor muscles`;
  }
}
// Hand a set of exercises to the AI, constrained to the app's own muscle vocabulary, and stage
// the result for review. The AI only RESOLVES names to muscles/pattern — the volume math
// downstream is the app's; every tag is shown for confirmation before it applies, and
// cleanCategory drops anything off the allowed group list. `targets` decides the scope, so the
// same path serves the untagged-only pass and the re-tag-everything pass.
async function runCatAi(targets, btn){
  if (!targets || !targets.length) return;
  const restore = btn ? btn.textContent : '';
  if (btn){ btn.disabled = true; btn.textContent = 'Categorising…'; }
  try {
    const groups = LedgerCore.MUSCLE_GROUPS.join(', ');
    const prompt =
`You tag gym exercises with the muscles they train, for a training tracker.
For each exercise name, return the muscle groups it works and whether it is a compound (multi-joint) or an isolation (single-joint) movement.
Use ONLY these muscle group keys, spelled exactly: ${groups}.
Give each muscle a weight from 0.1 to 1.0 — the primary mover about 1.0, assistors lower. A compound usually lists 2–4 muscles (name the assistors, e.g. a bench press also works the front delts and triceps); an isolation usually 1. Do not invent groups outside the list.
Return JSON only, no prose: {"exercises":[{"name":<exactly as given>,"pattern":"compound"|"isolation","muscles":[{"group":<key>,"weight":<0.1-1>}]}]}
Exercises:
"""${targets.map(t=>t.name).join('\n')}"""`;
    const txt = await aiComplete(prompt);
    let parsed; try { parsed = JSON.parse(txt); } catch(e){ parsed = LedgerCore.repairJson(txt); }
    const list = (parsed && (Array.isArray(parsed) ? parsed : parsed.exercises)) || [];
    // Match each reply back to a target by normalised name, then validate through the guard.
    const byNorm = {}; targets.forEach(t=>{ byNorm[LedgerCore.normalizeName(t.name)] = t; });
    catAiProposed = [];
    list.forEach(item=>{
      const t = item && byNorm[LedgerCore.normalizeName(item.name||'')];
      if (!t) return;
      const clean = LedgerCore.cleanCategory(item);
      if (!clean) return;
      // Carry the current map so the review can show what actually changes (a re-tag of a seed
      // lift the user may want to eyeball before it overrides the built-in default).
      const prev = LedgerCore.exerciseMeta(t).muscles;
      catAiProposed.push({ id: t.id, name: t.name, muscles: clean.muscles, pattern: clean.pattern, prev: prev });
    });
    if (!catAiProposed.length) throw new Error('the AI returned nothing usable');
    renderCatAiReview();
  } catch(err){
    toast('AI categorise failed: ' + err.message, { tone:'warn' });
  } finally { if (btn){ btn.disabled = false; btn.textContent = restore; } updateCatAiBtn(); }
}
document.getElementById('catAiBtn').onclick = ()=> runCatAi(untaggedExercises(), document.getElementById('catAiBtn'));
document.getElementById('catAiAllBtn').onclick = ()=> runCatAi(exerciseCatalog(), document.getElementById('catAiAllBtn'));
// The staged AI categorisation, awaiting review. Applied only on the user's confirm.
let catAiProposed = null;
function renderCatAiReview(){
  const el = document.getElementById('catAiReview'); if (!el) return;
  if (!catAiProposed || !catAiProposed.length){ el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  const fmtArr = ms => ms.map(m=>`${escapeHtml(LedgerCore.MUSCLE_LABEL[m.group]||m.group)} ${m.weight}`).join(', ');
  const fmtMap = mp => Object.keys(mp).sort((a,b)=>mp[b]-mp[a])
    .map(g=>`${escapeHtml(LedgerCore.MUSCLE_LABEL[g]||g)} ${mp[g]}`).join(', ');
  const line = p => {
    const now = fmtArr(p.muscles);
    // Show the prior map when a re-tag actually changes it, so an override of a seed/hand tag
    // is a deliberate, visible choice rather than a silent replacement.
    const wasStr = p.prev ? fmtMap(p.prev) : '';
    const changed = wasStr && wasStr !== now;
    return `${escapeHtml(p.name)} <span class="ink-dim">→ ${p.pattern} · ${now}</span>`
      + (changed ? `<br><span class="cat-was">was: ${wasStr}</span>` : '');
  };
  el.innerHTML = `<div class="cat-review">
    <div class="cat-review-head">AI proposed tags — review before applying</div>
    ${catAiProposed.map(p=>`<div class="cat-review-row">${line(p)}</div>`).join('')}
    <div class="footer-actions" style="grid-template-columns:1fr 1fr;margin-top:10px">
      <button type="button" class="ghost" id="catAiCancel">Cancel</button>
      <button type="button" id="catAiApply">Apply ${catAiProposed.length} tag${catAiProposed.length===1?'':'s'}</button>
    </div></div>`;
  document.getElementById('catAiCancel').onclick = ()=>{ catAiProposed = null; renderCatAiReview(); };
  document.getElementById('catAiApply').onclick = ()=>{
    const list = exerciseCatalog().slice(), byId = {}; list.forEach((c,i)=>byId[c.id]=i);
    let n = 0;
    catAiProposed.forEach(p=>{
      const i = byId[p.id]; if (i==null) return;
      list[i] = Object.assign({}, list[i], { muscles: p.muscles, pattern: p.pattern }); n++;
    });
    saveCatalog(list); catAiProposed = null; haptic(); render();
    toast(`Categorised ${n} exercise${n===1?'':'s'} — tweak any in the table`);
  };
}
let _liftHistShowAll = false;
function renderLiftHistory(all, W){
  const el = document.getElementById('liftHistory'); if (!el) return;
  const allDates = Object.keys(all).filter(d=>(all[d].exercises||[]).length).sort().reverse();
  if (!allDates.length){ el.innerHTML = '<div class="empty">No sessions logged yet.</div>'; return; }
  const limit = _liftHistShowAll ? 60 : 10;
  const dates = allDates.slice(0, limit);
  const rows = dates.map(d=>{
    const w = all[d], bwKg = LedgerCore.weightAt(W, d);
    const vol = (w.exercises||[]).reduce((s,ex)=>
      s + LedgerCore.sessionMetrics(ex.sets, {bodyweightKg:bwKg, rir:ex.rir}).volume, 0);
    // Each exercise on its own line with the actual sets — kg × reps, same format as the live
    // session — so a past day reads back what you did, not just how many sets you did.
    const lines = (w.exercises||[]).map(ex=>{
      const sets = (ex.sets||[]).map(SET_TXT).join('  ·  ') || '—';
      const rir = ex.rir!=null ? ` <span class="ink-dim">· ${ex.rir} RIR</span>` : '';
      return `<div class="lift-sub"><span class="lift-hist-name">${escapeHtml(ex.name)}</span> `
           + `<span class="ink-dim">${sets}</span>${rir}</div>`;
    }).join('');
    return `<div class="lift-ex"><div class="lift-ex-head">
        <span class="lift-ex-name">${d}${w.split?` · ${escapeHtml(w.split)}`:''}</span>
        <span class="ink-dim" style="font-size:var(--fs-1)">${Math.round(vol).toLocaleString()} kg</span></div>
      ${lines}</div>`;
  }).join('');
  const more = allDates.length > 10
    ? `<button type="button" class="ghost sm" id="liftHistMore" style="margin-top:8px">${_liftHistShowAll ? 'Show last 10 sessions' : `Show all ${Math.min(60, allDates.length)} sessions`}</button>` : '';
  el.innerHTML = rows + more;
  const btn = document.getElementById('liftHistMore');
  if (btn) btn.onclick = ()=>{ _liftHistShowAll = !_liftHistShowAll; renderLiftHistory(all, W); };
}
// The reading no lifting app can produce, because it does not know what you ate.
const RECOMP_COPY = {
  building:  ['good', 'Building',
    w=>`Bodyweight up <b>${w.kg} kg/week</b> and strength up <b>${w.s}</b> across ${w.n} tracked lift${w.n===1?'':'s'}. The surplus is buying strength — leave it alone.`],
  spinning:  ['warn', 'Spinning',
    w=>`Bodyweight up <b>${w.kg} kg/week</b> but strength flat at <b>${w.s}</b> across ${w.n} lift${w.n===1?'':'s'}. A surplus that is not buying strength is buying fat — trim the offset, or fix the training before adding more calories.`],
  retaining: ['good', 'Retaining',
    w=>`Down <b>${w.kg} kg/week</b> with strength held at <b>${w.s}</b>. That is a cut working as intended.`],
  shedding:  ['bad', 'Shedding',
    w=>`Down <b>${w.kg} kg/week</b> and losing strength with it (<b>${w.s}</b>). Too steep, or protein is short — ease the deficit.`],
  recomping: ['good', 'Recomping',
    w=>`Bodyweight steady while strength climbs <b>${w.s}</b> across ${w.n} lift${w.n===1?'':'s'}.`],
  holding:   ['', 'Holding',
    w=>`Bodyweight steady and strength steady at <b>${w.s}</b>. Nothing is moving in either direction.`]
};
function renderRecomp(rows, W){
  const el = document.getElementById('recompCard'); if (!el) return;
  // Weight over the last six weeks — the same horizon the lift trends use, so the two
  // halves of the comparison are talking about the same stretch of time.
  const wFiltered = (typeof TREND_START === 'string' && TREND_START) ? W.filter(e => e.date >= TREND_START) : W;
  const wUse = wFiltered.length >= 2 ? wFiltered : W;
  const last = wUse.length ? wUse[wUse.length-1].date : null;
  const recent = last ? wUse.filter(e => (Date.parse(last)-Date.parse(e.date))/86400000 <= 42) : [];
  const wt = LedgerCore.weightTrend(recent.length>=2 ? recent : wUse);
  // The waist is the third axis: weight and strength alone can't separate a lean gain from
  // a fat gain. Only Logs supplies it, so it may be absent — liftVsWeight ignores a null.
  const waistTr = (typeof waistTrendRecent === 'function') ? waistTrendRecent() : null;
  const r = LedgerCore.liftVsWeight(rows.map(x=>x.t), wt, waistTr);
  if (r.status === 'thin'){
    const need = [];
    if (!wt) need.push('two weigh-ins on different days');
    if (!r.n) need.push(`a strength lift with ${LedgerCore.LIFT_MIN_SESSIONS}+ sessions`);
    el.innerHTML = `<div class="empty">Needs ${need.join(' and ') || 'more history'} before this can be answered.</div>`;
    return;
  }
  const [tone, head, body] = RECOMP_COPY[r.status];
  const w = { kg: Math.abs(r.kgPerWeek).toFixed(2), s: pctTxt(r.strengthPctPerMonth), n: r.n };
  const counts = [];
  if (r.progressing) counts.push(`${r.progressing} progressing`);
  if (r.stalled) counts.push(`${r.stalled} stalled`);
  if (r.regressing) counts.push(`${r.regressing} regressing`);
  el.innerHTML = `<div class="recomp ${tone}">
    <div class="recomp-head">${head}</div>
    <div class="recomp-body">${body(w)}${counts.length?` <span class="ink-dim">(${counts.join(' · ')})</span>`:''}</div>
    ${waistLine(r)}
  </div>`;
}
// The waist reading, when Logs has one. Names what the weight change is actually made of —
// the confirmation (or the contradiction) the scale and the barbell can't give on their own.
const LEAN_COPY = {
  'fat-gain':    ['bad',  cm=>`Waist widening <b>${cm} cm/week</b> — the gain is running to fat. Trim the surplus.`],
  'lean-gain':   ['good', cm=>`Waist steady while you gain — the weight is going to muscle, not the belly. Textbook lean bulk.`],
  'lean-hold':   ['warn', cm=>`Waist steady but strength flat — you're adding size without much fat, yet not much muscle either. Push the training.`],
  'fat-loss':    ['good', cm=>`Waist shrinking <b>${cm} cm/week</b> — the loss is coming off as fat, which is exactly right.`],
  'muscle-risk': ['warn', cm=>`Losing weight but the waist isn't moving — that can mean muscle, not fat, is going. Hold protein high and don't over-cut.`],
  'recomp':      ['good', cm=>`Weight steady but the waist is shrinking <b>${cm} cm/week</b> — fat off, size on. A recomposition in progress.`],
  'skinny-fat':  ['warn', cm=>`Weight steady but the waist is growing — fat replacing what should be muscle. Lift heavier, keep protein up.`],
  'stable':      ['',     cm=>`Waist holding steady — body composition isn't drifting either way.`]
};
function waistLine(r){
  if (!r.leanVerdict || !LEAN_COPY[r.leanVerdict]) return '';
  const [tone, txt] = LEAN_COPY[r.leanVerdict];
  const cm = Math.abs(r.waistCmPerWeek).toFixed(2);
  return `<div class="recomp-waist ${tone}"><span class="rw-tag">Waist axis</span> ${txt(cm)}</div>`;
}
// ---- planned session from the calendar ----------------------------------------
// The lift-plan Edge Function reads the owner's Google Calendar and returns the next
// eight days of lift sessions. Kept on this device only (eatify_ prefix: the sync only
// carries ledger_ keys), so the plan still shows at the gym with no signal. Refetched
// when older than 30 minutes; an account the function does not serve is asked again
// after 12 hours, so other users of the app never see an empty card.
const LIFT_PLAN_KEY = 'eatify_liftplan';
// 404 = this account is not the plan's owner: ask again in 12 h. Anything else (503 while
// the secrets are still being set up) is retried after 5 minutes, so finishing the setup
// shows the card without waiting half a day.
const LIFT_PLAN_FRESH_MS = 30 * 60000, LIFT_PLAN_RETRY_MS = 12 * 3600000, LIFT_PLAN_SETUP_RETRY_MS = 5 * 60000;
let liftPlanLoading = false;
function liftPlanCache(){ try { return JSON.parse(localStorage.getItem(LIFT_PLAN_KEY)||'null'); } catch(e){ return null; } }
function saveLiftPlanCache(v){ try { localStorage.setItem(LIFT_PLAN_KEY, JSON.stringify(v)); } catch(e){} }
async function refreshLiftPlan(force){
  if (liftPlanLoading || !hostedAccountConfigured()) return;
  const c = liftPlanCache();
  const age = c ? Date.now() - Date.parse(c.checkedAt || 0) : Infinity;
  const wait = c && c.unavailable ? (c.status === 404 ? LIFT_PLAN_RETRY_MS : LIFT_PLAN_SETUP_RETRY_MS) : 0;
  if (!force && c && (c.unavailable ? age < wait : (age < LIFT_PLAN_FRESH_MS && c.from === ACTIVE_DATE))) return;
  liftPlanLoading = true; renderLiftPlan();
  try {
    const d = await hostedCall('lift-plan', { days: 8 });
    saveLiftPlanCache({ checkedAt: new Date().toISOString(), from: d.from, sessions: d.sessions||[], skipped: d.skipped||[] });
  } catch(e){
    if (e.status === 404 || e.status === 503) saveLiftPlanCache({ checkedAt: new Date().toISOString(), unavailable: true, status: e.status });
    else if (c && !c.unavailable) saveLiftPlanCache(Object.assign({}, c, { error: e.message }));
  } finally {
    liftPlanLoading = false;
    renderLiftPlan();
    if (typeof renderCoach === 'function') renderCoach();
    if (typeof renderCoachWeek === 'function') renderCoachWeek();
    if (liftEditIdx == null) renderLiftSession(allWorkouts(), weightSeries());
  }
}
// "Barbell RDL — FIRST, free bar" → "Barbell RDL": the calendar's coaching notes are not
// part of the lift's name, and leaving them in would start a new trend line.
// A calendar name resolves to a catalogue lift he has logged when one scores well, and an
// owner's "link to…" always wins (planner.js resolveCalendarName). The history map is rebuilt
// on each Lift render (renderLift clears it).
let liftHistoryCache = null;
function planLiftName(name){
  const bare = String(name||'').replace(/\s*[—(].*$/, '').trim() || String(name||'').trim();
  if (typeof LedgerPlanner === 'undefined'){
    const m = LedgerCore.matchExercise(bare, exerciseCatalog());
    return { log: m ? m.exercise.name : bare, id: m ? m.exercise.id : LedgerCore.exerciseId(bare), matched: !!m, hasHistory: false };
  }
  if (!liftHistoryCache) liftHistoryCache = LedgerPlanner.liftHistory(allWorkouts());
  const r = LedgerPlanner.resolveCalendarName(name, exerciseCatalog(), liftHistoryCache);
  return { log: r.log, id: r.id, matched: r.matched, hasHistory: r.hasHistory };
}
function liftLinkHTML(p){
  if (typeof LedgerPlanner === 'undefined') return '';
  const c = LedgerPlanner.linkCandidates(p.x.name || p.bare, exerciseCatalog(), { limit: 4 }).filter(x => x.id !== p.id).slice(0, 3);
  if (!c.length) return '';
  return `<details class="xc-swap"><summary>link to…</summary><div class="xc-swap-opts">${c.map(x =>
    `<button type="button" class="sm ghost" data-link="${escapeAttr(x.id)}" data-cal="${escapeAttr(p.x.name || p.bare)}" data-bare="${escapeAttr(p.bare)}" data-name="${escapeAttr(x.name)}">${escapeHtml(x.name)}</button>`).join('')}</div></details>`;
}
function planLastTop(id){
  const all = (liftPreviewData && liftPreviewData.all) || allWorkouts();
  const dates = Object.keys(all).filter(d => d < VIEW_DATE).sort();
  for (let i = dates.length - 1; i >= 0; i--){
    const ex = (all[dates[i]].exercises||[]).filter(e => e.id === id)[0];
    if (ex && (ex.sets||[]).length){
      const bwKg = LedgerCore.weightAt((liftPreviewData && liftPreviewData.W) || weightSeries(), dates[i]);
      const workSets = ex.sets.filter(s => s && !s.warmup);
      const show = workSets.length ? workSets : ex.sets;
      let top = show[0], topLoad = -1;
      show.forEach(s => { const l = LedgerCore.setLoad(s, bwKg); if (l != null && l > topLoad){ topLoad = l; top = s; } });
      return `last ${dates[i].slice(5)}: ${show.map(SET_TXT).join(', ')}` + (show.length > 1 ? ` · top ${SET_TXT(top)}` : '');
    }
  }
  return 'no previous log';
}
// The strip above the cards: which session the calendar planned, its notes, and when it was last
// read. The planned exercises themselves are cards (renderLiftSession), so that what was planned
// and what was logged sit together.
function renderLiftPlan(){
  const el = document.getElementById('liftPlanPanel');
  if (!el) return;
  const c = liftPlanCache();
  if (!c || c.unavailable){ el.hidden = true; el.innerHTML = ''; return; }
  const day = liftPlanDay();
  const next = (c.sessions||[]).filter(s => s.date > VIEW_DATE)[0];
  const when = c.checkedAt ? new Date(c.checkedAt).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}) : '';
  const foot = `<div class="lift-plan-foot"><span>From your calendar · ${liftPlanLoading ? 'updating…' : 'checked ' + escapeHtml(when)}${c.error ? ' · offline, showing the last copy' : ''}</span>
    <button type="button" class="sm ghost" id="liftPlanRefresh" ${liftPlanLoading ? 'disabled' : ''} title="Read the calendar again" aria-label="Read the calendar again">${uiIcon('repeat', 14)}</button></div>`;
  el.hidden = false;
  if (!day.length){
    // Outside the fetched window there is nothing to say; an empty day is still worth one line.
    const inWindow = c.from && VIEW_DATE >= c.from && VIEW_DATE <= addDaysIso(c.from, 7);
    el.innerHTML = `<span class="panel-title">Planned</span>
      <div class="lift-sub">${inWindow ? 'No lift on your calendar for this day.' : 'This day is outside the plan window.'}${next ? ` Next: <b>${escapeHtml(next.title)}</b> on ${escapeHtml(next.date)}.` : ''}</div>${foot}`;
  } else {
    el.innerHTML = day.map(s => `
      <span class="panel-title">Planned · ${escapeHtml(s.title)}${s.time ? ` <small>${escapeHtml(s.time)}</small>` : ''}</span>
      ${s.notes ? `<details class="lift-plan-notes"><summary>Notes</summary><div>${escapeHtml(s.notes)}</div></details>` : ''}`).join('') + foot;
  }
  const r = document.getElementById('liftPlanRefresh');
  if (r) r.onclick = () => refreshLiftPlan(true);
}
function addDaysIso(iso, n){ const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

// ---- the three Lift views ------------------------------------------------------
// Log today / History / Catalogue. The choice is a variable, not something render() rebuilds:
// the three views are static containers and a re-render (after logging a set, say) only refills
// them, so the view you are on is never changed underneath you. It is not persisted across
// reloads; Lift opens on Log today.
let liftSubTab = 'log';
const LIFT_VIEWS = { log:['liftTabLog','liftViewLog'], history:['liftTabHistory','liftViewHistory'], catalogue:['liftTabCatalogue','liftViewCatalogue'] };
function applyLiftSubTab(){
  Object.keys(LIFT_VIEWS).forEach(k=>{
    const tab = document.getElementById(LIFT_VIEWS[k][0]), view = document.getElementById(LIFT_VIEWS[k][1]);
    if (!tab || !view) return;
    const on = k === liftSubTab;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    view.hidden = !on;
  });
}
function setLiftSubTab(name, focusTab){
  if (!LIFT_VIEWS[name]) return;
  liftSubTab = name;
  applyLiftSubTab();
  if (focusTab){ const t = document.getElementById(LIFT_VIEWS[name][0]); if (t) t.focus(); }
}
(function bindLiftTabs(){
  const list = document.querySelector('.lift-tabs');
  if (!list) return;
  list.addEventListener('click', ev=>{
    const b = ev.target.closest('[data-lifttab]');
    if (b) setLiftSubTab(b.dataset.lifttab);
  });
  // Arrow keys move between tabs, as a tablist is expected to.
  list.addEventListener('keydown', ev=>{
    const keys = Object.keys(LIFT_VIEWS), at = keys.indexOf(liftSubTab);
    let to = null;
    if (ev.key === 'ArrowRight') to = keys[(at + 1) % keys.length];
    else if (ev.key === 'ArrowLeft') to = keys[(at + keys.length - 1) % keys.length];
    else if (ev.key === 'Home') to = keys[0];
    else if (ev.key === 'End') to = keys[keys.length - 1];
    if (to){ ev.preventDefault(); setLiftSubTab(to, true); }
  });
})();

function renderLift(){
  if (!document.getElementById('liftSession')) return;
  const all = allWorkouts(), W = weightSeries();
  const rows = liftTrends(all, W);
  setLiftPreviewData(all, W, rows);
  applyLiftSubTab();
  renderLiftPlan(); refreshLiftPlan();
  coachPlan = null; liftHistoryCache = null; renderCoach(); renderCoachWeek();   // the planner's strip and week list (coach.js)
  renderLiftChips(all); renderLiftPicker(all); renderLiftSession(all, W); renderLiftPending();
  renderLiftPreview();
  renderLiftTrends(rows); renderLiftCatalog(); renderLiftHistory(all, W);
}
// The recomp card lives on Trends but is computed from lift data, so Trends
// asks for it directly rather than depending on the Lift tab having rendered.
function renderRecompFromLifts(){
  const W = weightSeries();
  renderRecomp(liftTrends(allWorkouts(), W), W);
}
