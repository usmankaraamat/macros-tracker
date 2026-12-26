// logs.js -- The Logs view: the day's manual entries in one place — weigh-in, body
// measurements (with the U.S. Navy body-fat estimate they feed), and the supplement
// dose strip. Everything here writes to VIEW_DATE, the same day the rest of the app edits,
// and syncs per-day like the food ledger.

// ---- BODY MEASUREMENTS -----------------------------------------------------
// Stored as {date: {key: cm}} with per-date stamps, so a set taken on the phone and a
// correction made on the PC merge date-by-date through mergeSyncStates exactly like the
// weigh-ins and the ledger days. Only the fields you actually filled are stored.
function measureMap(){ try{ const m=JSON.parse(localStorage.getItem('ledger_measures')||'{}'); return m&&typeof m==='object'?m:{}; }catch(e){ return {}; } }
function measureMeta(){ try{ return JSON.parse(localStorage.getItem('ledger_measures_meta')||'{}'); }catch(e){ return {}; } }
function saveMeasures(map, meta){
  try{ localStorage.setItem('ledger_measures', JSON.stringify(map));
       localStorage.setItem('ledger_measures_meta', JSON.stringify(meta)); }catch(e){}
}

// The fields, in display order. `navy` marks the ones the body-fat estimate reads:
// true = both sexes, 'female' = only used in the women's formula (the hip). The rest are
// tracked for their own trend. `how` is shown once in the "How to measure" panel — the
// whole point of writing it down is that the same landmark is used every single time.
const MEASURE_FIELDS = [
  { key:'waist',   label:'Waist (navel)', navy:true,
    how:'Around the narrowest point, level with your navel. Stand relaxed, arms at your sides, tape horizontal all the way round. Measure after a normal breath out — never suck in or push the belly out.' },
  { key:'neck',    label:'Neck', navy:true,
    how:'Just below the Adam’s apple (larynx), with the tape sloping very slightly downward toward the front. Keep your shoulders down and don’t flare the neck out.' },
  { key:'hip',     label:'Hips', navy:'female',
    how:'Around the widest part of your buttocks, feet together, tape level to the floor. Required for the women’s body-fat estimate; optional for men, but a good progress marker.' },
  { key:'chest',   label:'Chest',
    how:'Around the fullest part, level with the nipples, arms relaxed at your sides. Measure after a normal exhale.' },
  { key:'shoulder',label:'Shoulders',
    how:'Around the widest part of your shoulders and deltoids, arms hanging relaxed.' },
  { key:'arm',     label:'Upper arm',
    how:'Around the largest part of the upper arm. Pick flexed or relaxed and always use the same one, on the same arm, every time.' },
  { key:'forearm', label:'Forearm',
    how:'Around the widest part below the elbow, arm relaxed and hanging at your side.' },
  { key:'thigh',   label:'Thigh',
    how:'Around the largest part of the upper thigh, just below the buttock crease. Weight even on both feet, same leg each time.' },
  { key:'calf',    label:'Calf',
    how:'Around the widest part of the calf, standing with your weight spread evenly.' }
];
const MEASURE_LABEL = {}; MEASURE_FIELDS.forEach(f=> MEASURE_LABEL[f.key] = f.label);

// The measures for a given day, or null. Empty objects are treated as "no data".
function measuresOn(date){ const m = measureMap()[date]; return m && Object.keys(m).length ? m : null; }
// Most recent day with any measures at or before `date` — the body-fat readout falls back
// to your last set when today's is blank, because a tape is not a daily ritual like a scale.
function latestMeasuresUpTo(date){
  const map = measureMap();
  const days = Object.keys(map).filter(d=> d<=date && map[d] && Object.keys(map[d]).length).sort();
  return days.length ? { date: days[days.length-1], m: map[days[days.length-1]] } : null;
}
// Body fat for one measurement set, using the current profile (height/sex don't change day
// to day, so reading them live is correct). Null unless the set has what the formula needs.
function bfFor(m){
  if (!m) return null;
  return LedgerCore.navyBodyFat(PROFILE.sex, +PROFILE.height, +m.waist, +m.neck, +m.hip);
}
// Body-fat % over time, one point per day that carries the needed tape marks — the series
// the trend and the recomp cross-check read.
function bfSeries(){
  const map = measureMap();
  return Object.keys(map).sort().map(d=>{
    const bf = bfFor(map[d]);
    return bf!=null ? { date:d, v:bf } : null;
  }).filter(Boolean);
}
// Waist over time (cm), the third axis for the recomp verdict.
function waistSeries(){
  const map = measureMap();
  return Object.keys(map).sort().map(d=> (+((map[d]||{}).waist)>0 ? { date:d, v:+map[d].waist } : null)).filter(Boolean);
}
// Waist trend over the last six weeks — the same horizon the lift trends and the weight
// trend use in the recomp card, so all three axes describe the same stretch of time.
function waistTrendRecent(){
  const s = waistSeries();
  if (s.length < 2) return null;
  const last = s[s.length-1].date;
  const recent = s.filter(e => (Date.parse(last)-Date.parse(e.date))/86400000 <= 42);
  return LedgerCore.measureTrend(recent.length>=2 ? recent : s);
}

// ---- rendering -------------------------------------------------------------
function renderMeasureForm(){
  const wrap = document.getElementById('measureForm'); if (!wrap) return;
  const cur = measureMap()[VIEW_DATE] || {};
  const prev = latestMeasuresUpTo(prevDayStr(VIEW_DATE));
  const sex = PROFILE.sex;
  wrap.innerHTML = MEASURE_FIELDS.map(f=>{
    const need = f.navy === true || (f.navy === 'female' && sex === 'female');
    const tag = need ? ' <span class="measure-req" title="feeds the body-fat estimate">◈</span>' : '';
    const samples=cur._samples&&cur._samples[f.key];
    const v = samples&&samples.length ? samples.join(', ') : (cur[f.key] != null ? cur[f.key] : '');
    const ph = prev && prev.m && +prev.m[f.key] > 0 ? `last ${(+prev.m[f.key]).toFixed(1)} cm` : 'cm or 3 readings';
    return `<div><label for="m_${f.key}">${escapeHtml(f.label)}${tag}</label>`
      + `<input type="text" id="m_${f.key}" data-mkey="${f.key}" inputmode="decimal" placeholder="${escapeAttr(ph)}" value="${escapeAttr(v)}"></div>`;
  }).join('');
  const mInputs = Array.from(wrap.querySelectorAll('[data-mkey]'));
  mInputs.forEach((inp, idx)=>{
    inp.addEventListener('keydown', ev=>{
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      if (idx < mInputs.length - 1) mInputs[idx + 1].focus();
      else document.getElementById('mSaveBtn').click();
    });
  });
  const cadence=document.getElementById('measureCadence');
  if(cadence){
    const mm = measureMap();
    const prior=Object.keys(mm).filter(d=>d<VIEW_DATE && mm[d] && Object.keys(mm[d]).length).sort().pop();
    if(!prior)cadence.textContent='Measure weekly in the same conditions. Enter 2-3 readings separated by commas; the median is stored.';
    else { const days=Math.round((Date.parse(VIEW_DATE)-Date.parse(prior))/86400000);
      cadence.textContent=days<6?`Last set was ${days} day${days===1?'':'s'} ago. Weekly is enough; extra readings today mainly add tape-placement noise.`
        :`Last set was ${days} days ago. This is a useful time for the next weekly set; comma-separated repeats are reduced to their median.`; }
  }
}
function parseMeasureSamples(raw){
  return String(raw||'').split(/[,;/]+/).map(s=>parseFloat(s.trim())).filter(v=>v>0);
}
function renderMeasureHowto(){
  const el = document.getElementById('measureHowtoBody'); if (!el) return;
  el.innerHTML = MEASURE_FIELDS.map(f=>
    `<div class="howto-item"><div class="howto-name">${escapeHtml(f.label)}</div><div class="howto-txt">${escapeHtml(f.how)}</div></div>`).join('');
}
function renderBodyFat(){
  const el = document.getElementById('bfReadout'); if (!el) return;
  const trendEl = document.getElementById('bfTrend');
  const latest = latestMeasuresUpTo(VIEW_DATE);
  const bf = latest ? bfFor(latest.m) : null;
  if (bf == null){
    // Say precisely what is missing rather than a generic prompt.
    const need = [];
    if (!(+PROFILE.height > 0)) need.push('your height in Settings');
    const m = latest ? latest.m : {};
    if (!(+((m||{}).waist) > 0)) need.push('a waist measurement');
    if (!(+((m||{}).neck) > 0)) need.push('a neck measurement');
    if (PROFILE.sex === 'female' && !(+((m||{}).hip) > 0)) need.push('a hip measurement');
    el.className = '';
    el.innerHTML = `<div class="empty">Add ${need.length ? need.join(', ') : 'a waist and neck measurement'} to estimate body fat.</div>`;
    if (trendEl) trendEl.hidden = true;
    return;
  }
  const ws = typeof weightSeries === 'function' ? weightSeries() : [];
  const kg = (ws.length ? LedgerCore.weightAt(ws, VIEW_DATE) : null) || latestWeight();
  const comp = kg > 0 ? LedgerCore.bodyComposition(kg, bf) : null;
  const stale = latest.date !== VIEW_DATE;
  el.className = 'bf-readout';
  el.innerHTML =
    `<div class="bf-big">${bf.toFixed(1)}<span class="bf-unit">% body fat</span></div>`
    + (comp ? `<div class="bf-split"><span><b>${comp.leanKg}</b> kg lean</span><span><b>${comp.fatKg}</b> kg fat</span><span class="sr-sub">at ${kg} kg</span></div>` : '')
    + `<div class="sr-sub" style="margin-top:6px">Navy tape estimate${stale ? ` · from your last set on ${fmtDMY(latest.date)}` : ''}. Trend matters more than the exact figure — it reads a few points high or low against a DEXA.</div>`;

  // Trend of the body-fat series itself, when there is enough to fit one.
  if (trendEl){
    const s = bfSeries();
    if (s.length >= 2){
      const last = s[s.length-1].date;
      const recent = s.filter(e => (Date.parse(last)-Date.parse(e.date))/86400000 <= 60);
      const fit = recent.length>=2 ? recent : s;
      const tr = LedgerCore.measureTrend(fit);
      // Same guard as everywhere else: a body-fat slope fitted across a few days is tape
      // placement noise multiplied by thirty, not a monthly change.
      if (tr && !tr.reliable){
        trendEl.hidden = false; trendEl.className = 'tactical';
        trendEl.innerHTML = `<b>Body fat trend not ready</b> — ${tr.n} reading${tr.n===1?'':'s'} over ${tr.spanDays} day${tr.spanDays===1?'':'s'}. `
          + `A monthly rate needs about ${LedgerCore.MEASURE_MIN_SPAN} days of baseline.`;
      } else if (tr){
        const pm = tr.perMonth;
        const dir = Math.abs(pm) < 0.2 ? 'holding steady'
                  : pm < 0 ? `down ${Math.abs(pm).toFixed(1)} pts/month` : `up ${pm.toFixed(1)} pts/month`;
        const cls = Math.abs(pm) < 0.2 ? 'tactical' : (pm < 0 ? 'tactical good' : 'tactical bad');
        trendEl.hidden = false; trendEl.className = cls;
        trendEl.innerHTML = `<b>Body fat ${dir}</b> over the last ${fit.length} logged set${fit.length>1?'s':''} (${fit[0].v.toFixed(1)}% → ${fit[fit.length-1].v.toFixed(1)}%).`;
      } else trendEl.hidden = true;
    } else trendEl.hidden = true;
  }
}
function renderMeasureLog(){
  const wrap = document.getElementById('measureLog'); if (!wrap) return;
  const map = measureMap();
  const dates = Object.keys(map).filter(d=> map[d] && Object.keys(map[d]).length).sort().reverse();
  if (!dates.length){ wrap.innerHTML = '<div class="empty">No measurements logged yet.</div>'; return; }
  // Only show columns that have at least one value, so the table stays narrow for someone
  // who only ever logs a waist.
  const cols = MEASURE_FIELDS.filter(f=> dates.some(d=> +((map[d]||{})[f.key]) > 0));
  const head = `<tr><th>Date</th>${cols.map(f=>`<th>${escapeHtml(f.label.replace(/\s*\(.*\)/,''))}</th>`).join('')}<th>BF%</th></tr>`;
  const rows = dates.slice(0, 30).map(d=>{
    const m = map[d];
    const cells = cols.map(f=> `<td>${+m[f.key]>0 ? (+m[f.key]).toFixed(1) : '—'}</td>`).join('');
    const bf = bfFor(m);
    return `<tr><td>${fmtDMY(d)}</td>${cells}<td>${bf!=null ? bf.toFixed(1) : '—'}</td></tr>`;
  }).join('');
  wrap.innerHTML = `<div style="overflow-x:auto"><table class="measure-table"><thead>${head}</thead><tbody>${rows}</tbody></table></div>`;
}
function renderLogsDate(){
  const note = document.getElementById('logsDateNote'); if (!note) return;
  const set = id => { const el = document.getElementById(id); if (el) el.textContent = VIEW_DATE===ACTIVE_DATE ? 'today' : prettyDate(VIEW_DATE); };
  set('wDate'); set('mDate');
  const pastBan = document.getElementById('pastBanner');
  note.hidden = VIEW_DATE === ACTIVE_DATE || (pastBan && !pastBan.hidden);
  note.innerHTML = note.hidden ? '' : `Logging to <b>${prettyDate(VIEW_DATE)}</b> — use the date arrows in the header to return to today.`;
}
// The weigh-in card answers its own question: where this week sits against last week, with the
// last month drawn under it, so logging a weight doesn't need a second trip to Trends.
function syncWeighBtnLabel(s){
  const btn = document.getElementById('wSaveBtn'), inp = document.getElementById('wIn');
  if (!btn || !inp) return;
  const hasTyped = inp.value.trim() !== '';
  if (s && s.today) btn.textContent = 'Update weight';
  else if (!hasTyped && s && s.last && s.last.kg > 0) btn.textContent = `Log ${s.last.kg} kg (same)`;
  else btn.textContent = 'Log weight';
  btn.classList.toggle('ghost', !!(s && s.today));
}
let _lastWeighSummary = null;
function renderWeighIn(){
  const s = _lastWeighSummary = LedgerCore.weighInSummary(weightSeries(), VIEW_DATE), el = document.getElementById('wRead');
  document.getElementById('wIn').placeholder = s && s.last ? s.last.kg : '';
  syncWeighBtnLabel(s);
  if (!s){ el.innerHTML = '<div class="empty">Your trend starts with the first weigh-in.</div>'; return; }
  const lines = [];
  if (s.change != null) lines.push(`<b>${s.avg.toFixed(1)} kg</b> average this week, ${Math.abs(s.change) < 0.05 ? 'level with last week'
    : `${s.change > 0 ? 'up' : 'down'} ${Math.abs(s.change).toFixed(1)} on last week`}.`);
  else if (s.n >= 2) lines.push(`<b>${s.avg.toFixed(1)} kg</b> average over ${s.n} weigh-ins this week.`);
  else if (s.n) lines.push('One more weigh-in this week gives you an average.');
  if (s.last) lines.push(`Last time: ${s.last.kg} kg, ${prettyDate(s.last.date)}.`);
  el.innerHTML = weighSpark(s.recent) + `<p class="wi-read">${lines.join(' ')}</p>`;
}
function weighSpark(pts){
  if (pts.length < 3) return '';
  const W = 320, H = 64, t0 = Date.parse(pts[0].date), span = Math.max(1, Date.parse(pts[pts.length-1].date) - t0);
  const lo = Math.min(...pts.map(p=>p.kg)), hi = Math.max(...pts.map(p=>p.kg)), r = Math.max(0.6, hi - lo);
  const xy = pts.map(p=> [6 + (W-12)*(Date.parse(p.date)-t0)/span, 8 + (H-16)*(1-(p.kg-(lo+hi)/2+r/2)/r)].map(v=>v.toFixed(1)));
  const end = xy[xy.length-1];
  return `<svg class="wi-spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="Last 30 days, ${lo} to ${hi} kg"><polyline points="${xy.map(p=>p.join(',')).join(' ')}"/>`
    + xy.map(p=>`<circle cx="${p[0]}" cy="${p[1]}" r="2"/>`).join('') + `<circle class="end" cx="${end[0]}" cy="${end[1]}" r="4.5"/></svg>`;
}
function stepWeight(d){
  const inp = document.getElementById('wIn'), from = parseFloat(inp.value) || +inp.placeholder;
  if (!(from > 0)){ inp.focus(); return; }
  inp.value = (Math.round((from + d) * 10) / 10).toFixed(1); inp.dataset.draft = '1'; haptic();
}
document.getElementById('wMinus').onclick = ()=> stepWeight(-0.1);
document.getElementById('wPlus').onclick = ()=> stepWeight(0.1);
document.getElementById('wIn').addEventListener('input', ()=> syncWeighBtnLabel(_lastWeighSummary));
function renderLogsTab(){
  renderLogsDate();
  const wIn = document.getElementById('wIn');
  if (wIn){
    const wv = weightsMap()[VIEW_DATE];
    wIn.value = (+wv > 0) ? wv : '';
  }
  renderWeighIn();
  renderSupps();          // the daily dose strip, moved here from Plan
  // Auto-open the Supplements disclosure whenever doses are still due today.
  const suppEl = document.getElementById('suppToday');
  const suppDet = suppEl && suppEl.closest('details.panel');
  if (suppDet && typeof supps === 'function'){
    const hasDue = supps().some(s=>{
      const cells = LedgerCore.supplementWindow(s, suppTakenMap(s.id), VIEW_DATE, 14);
      const cell = cells[cells.length - 1];
      return cell && cell.due && !cell.taken;
    });
    if (hasDue) suppDet.open = true;
  }
  renderMeasureForm();
  renderBodyFat();
  renderMeasureLog();
}

// ---- form actions ----------------------------------------------------------
document.getElementById('mSaveBtn').onclick = ()=>{
  const cur = {}, samples={};
  document.querySelectorAll('#measureForm [data-mkey]').forEach(inp=>{
    const vs=parseMeasureSamples(inp.value);
    if(vs.length){
      const rounded=vs.map(v=>Math.round(v*10)/10);
      cur[inp.dataset.mkey]=Math.round(LedgerCore.median(rounded)*10)/10;
      if(rounded.length>1)samples[inp.dataset.mkey]=rounded;
    }
  });
  if(Object.keys(samples).length)cur._samples=samples;
  const map = measureMap(), meta = measureMeta();
  if (Object.keys(cur).length){ map[VIEW_DATE] = cur; } else { map[VIEW_DATE] = {}; }
  // (cleared day saved as {} above so sync LWW propagates it)
  meta[VIEW_DATE] = new Date().toISOString();
  saveMeasures(map, meta); scheduleSync();
  document.querySelectorAll('#measureForm [data-draft]').forEach(inp=>{ delete inp.dataset.draft; });
  renderBodyFat(); renderMeasureLog();
  const msg = document.getElementById('mFormMsg');
  msg.hidden = false;
  const n = MEASURE_FIELDS.filter(f=>cur[f.key]>0).length;
  msg.textContent = n ? `Saved ${n} measurement${n>1?'s':''} for ${VIEW_DATE===ACTIVE_DATE?'today':prettyDate(VIEW_DATE)}.`
                      : `Cleared measurements for ${VIEW_DATE===ACTIVE_DATE?'today':prettyDate(VIEW_DATE)}.`;
  toast(n ? 'Measurements saved' : 'Measurements cleared');
};
document.getElementById('mClearBtn').onclick = ()=>{
  document.querySelectorAll('#measureForm [data-mkey]').forEach(inp=>{ inp.value=''; delete inp.dataset.draft; });
  const map = measureMap(), meta = measureMeta();
  if (map[VIEW_DATE] && Object.keys(map[VIEW_DATE]).length){ map[VIEW_DATE] = {}; meta[VIEW_DATE] = new Date().toISOString();
    saveMeasures(map, meta); scheduleSync(); renderBodyFat(); renderMeasureLog(); }
  const msg = document.getElementById('mFormMsg'); msg.hidden = false;
  msg.textContent = `Cleared measurements for ${VIEW_DATE===ACTIVE_DATE?'today':prettyDate(VIEW_DATE)}.`;
};
renderMeasureHowto();
