// app.js -- Boot, wiring, tab control, settings, import/export, service worker.

function asDisclosure(panel) {
  if (!panel || panel.tagName === 'DETAILS') return panel;
  const title = panel.querySelector(':scope > .panel-title');
  if (!title) return panel;
  const details = document.createElement('details');
  details.className = panel.className;
  if (panel.id) details.id = panel.id;
  const summary = document.createElement('summary');
  title.style.margin = '0';
  summary.appendChild(title);
  details.appendChild(summary);
  while (panel.firstChild) details.appendChild(panel.firstChild);
  panel.replaceWith(details);
  return details;
}

function organiseSettingsPanel(){
  const panel = document.getElementById('settingsPanel');
  if (!panel || panel.dataset.organised) return;
  panel.dataset.organised = 'true';
  panel.classList.add('settings-shell');

  const children = [...panel.children];
  const marker = prefix => children.findIndex(el =>
    el.classList.contains('panel-title') && el.textContent.trim().startsWith(prefix));
  const apiI = marker('Included food tools'), syncI = marker('Your account'), reviewI = marker('Review Eatify'), bodyI = marker('Body profile');
  const goalI = marker('Goal'), targetI = marker('Daily targets');
  if ([apiI, syncI, reviewI, bodyI, goalI, targetI].some(i => i < 0)) return;

  const api = children.slice(apiI, syncI);
  const sync = children.slice(syncI, reviewI);
  const review = children.slice(reviewI, bodyI);
  const body = children.slice(bodyI, goalI);
  const tail = children.slice(goalI);
  const detailBy = prefix => tail.find(el => el.tagName === 'DETAILS' &&
    el.querySelector(':scope > summary')?.textContent.trim().startsWith(prefix));
  const training = detailBy('Training schedule');
  const planner = detailBy('Workout planner');
  const penalties = detailBy('How estimates are adjusted');
  const keyHelp = detailBy('Where to get personal API keys');
  const elsewhere = new Set([training, planner, penalties, keyHelp].filter(Boolean));
  const goal = tail.filter(el => !elsewhere.has(el));
  const backupDetails = document.querySelector('#todayOnly > details');
  const backupNodes = [];
  if (backupDetails){
    [...backupDetails.children].forEach(ch => { if (ch.tagName !== 'SUMMARY') backupNodes.push(ch); });
  }
  const shiftRow = document.createElement('div');
  shiftRow.className = 'footer-actions';
  shiftRow.style.marginTop = '10px';
  const shiftBtn = document.createElement('button');
  shiftBtn.type = 'button';
  shiftBtn.id = 'shiftDatesBtn';
  shiftBtn.className = 'ghost';
  shiftBtn.textContent = 'Repair / shift dates';
  shiftBtn.onclick = ()=> openDateShiftSheet();
  shiftRow.appendChild(shiftBtn);
  backupNodes.push(shiftRow);

  const summary = document.createElement('div');
  summary.className = 'settings-effective';
  summary.id = 'settingsEffective';
  const guide = document.createElement('button');
  guide.type = 'button';
  guide.className = 'ghost settings-guide';
  guide.textContent = 'Quick start guide';
  guide.onclick = ()=> startEatifyGuide();

  const group = (title, note, nodes, open) => {
    const details = document.createElement('details');
    details.className = 'settings-section';
    details.open = !!open;
    details.innerHTML = `<summary><span><b>${title}</b><small>${note}</small></span></summary>`;
    const bodyEl = document.createElement('div');
    bodyEl.className = 'settings-section-body';
    const helpEl = buildSettingsHelp(title);
    if (helpEl) bodyEl.appendChild(helpEl);
    nodes.filter(Boolean).forEach(node => bodyEl.appendChild(node));
    details.appendChild(bodyEl);
    return details;
  };

  panel.replaceChildren(
    summary,
    guide,
    group('Calories & goals', 'Choose a goal or set your own daily range.', goal, false),
    group('Body profile', 'Helps estimate how many calories you burn.', body, false),
    group('Training', 'Optional schedule for workout features.', [training, planner], false),
    group('Food logging & AI', 'Included searches, estimates, and optional API keys.', [...api, penalties, keyHelp], false),
    group('Account & sync', 'Use the same data on your devices.', sync, false),
    group('Review & privacy', 'Send an idea and choose whether to share anonymous counts.', review, false),
    group('Backup & reset', 'Export, restore, shift dates, or clear a day.', backupNodes, false)
  );
}

function organiseLogs(){
  const panels = [...document.querySelectorAll('#tabLogs > .panel')];
  panels.forEach(panel => {
    const title = panel.querySelector(':scope > .panel-title')?.textContent.trim() || '';
    if (title.startsWith('Body measurements') || title.startsWith('Supplements')) asDisclosure(panel);
  });
}

function organisePlan(){
  const tab = document.getElementById('tabPlan');
  const panels = [...tab.querySelectorAll(':scope > .panel')];
  const titled = prefix => panels.find(panel =>
    panel.querySelector(':scope > .panel-title')?.textContent.trim().startsWith(prefix));
  const closeGap = titled('Close the gap');
  if (closeGap) tab.prepend(closeGap);
  asDisclosure(titled('Supplement protocols'));
  asDisclosure(titled('Meal engineer'));
}

function organiseTrends(){
  const tab = document.getElementById('tabTrends');
  const panels = [...tab.querySelectorAll(':scope > .panel')];
  const titleOf = panel => panel.querySelector(':scope > .panel-title, :scope > summary > .panel-title')?.textContent.trim() || '';
  const find = prefix => panels.find(panel => titleOf(panel).startsWith(prefix));
  const groups = [
    ['Outcome', 'Weight, energy balance, goals, and recomposition.', [find('Weight and intake'), find('Goal projection'), find('Recomp check')]],
    ['Adherence', 'Corridor consistency and the foods shaping it.', [find('Rolling averages'), find('Compliance'), find('Weekly report card'), find('Most logged foods')]],
    ['Training response', 'Volume, strength, consistency, and site measurements together.', [find('Volume per muscle'), find('Training consistency'), find('Tissue vs training')]],
    ['Data trust', 'Sample depth, disagreement, and inspectable history.', [find('Data quality'), find('History')]],
  ];
  const collapse = new Set(['Goal projection', 'Recomp check', 'Weekly report card', 'Tissue vs training']);
  tab.replaceChildren();
  for (const [title, note, items] of groups) {
    const group = document.createElement('section');
    group.className = 'trend-group';
    group.innerHTML = `<div class="trend-group-head"><span>${title}</span><p>${note}</p></div>`;
    items.filter(Boolean).forEach(panel => {
      const key = titleOf(panel).split(' · ')[0];
      group.appendChild(collapse.has(key) ? asDisclosure(panel) : panel);
    });
    tab.appendChild(group);
  }
}

organiseSettingsPanel();
organiseLogs();
organisePlan();
organiseTrends();
hydrateIcons();

document.getElementById('installAppBtn').onclick=()=>requestEatifyInstall();

const PIN_KEYS = {header:'eatify.pin.header', calories:'eatify.pin.calories'};
function setPinned(kind, pinned, persist){
  const el = kind==='header' ? document.querySelector('.app-header') : document.getElementById('instrument');
  const btn = document.getElementById(kind==='header' ? 'headerPin' : 'caloriePin');
  el?.classList.toggle('is-pinned', !!pinned);
  btn?.setAttribute('aria-pressed', String(!!pinned));
  document.body.classList.toggle('header-pinned', document.querySelector('.app-header')?.classList.contains('is-pinned'));
  try{ localStorage.setItem(PIN_KEYS[kind], pinned ? 'true' : 'false'); }catch(e){}
  if (persist){
    PINS[kind] = !!pinned;
    saveTargets();
  }
}
function applyPins(){
  setPinned('header', !!PINS.header, false);
  setPinned('calories', PINS.calories !== false, false);
}
for(const kind of Object.keys(PIN_KEYS)){
  document.getElementById(kind==='header'?'headerPin':'caloriePin').onclick=event=>
    setPinned(kind, event.currentTarget.getAttribute('aria-pressed')!=='true', true);
}

const gearBtn = document.getElementById('gear');
gearBtn.onclick = ()=>{
  const p = document.getElementById('settingsPanel');
  const open = p.hidden;
  p.hidden = !open;
  gearBtn.setAttribute('aria-expanded', String(open));
  document.body.classList.toggle('settings-open', open);
  document.getElementById('sectionLabel').textContent = open ? 'Settings' : TAB_LABELS[ACTIVE_TAB];
  if (open) p.scrollIntoView({ block:'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
};

function refreshKeyUI(){
  const st = document.getElementById('keyStatus');
  const bits = [];
  bits.push(hasPersonalUSDA() ? 'Personal USDA ✓' : 'Personal USDA — not set');
  bits.push(hasGemini() ? 'Personal Gemini ✓' : 'Personal Gemini — not set');
  if (hasOR()) bits.push('OpenRouter ✓');
  st.textContent = bits.join('  ·  ') + '  · used only after the included allowance runs out.';
  document.getElementById('usdaBtn').disabled = false;
  const send = document.getElementById('parseBtn');
  send.disabled = false;
  send.title = 'Parse meal (Enter)';
  document.getElementById('nlInput').placeholder = 'Describe a meal…';
}
document.getElementById('saveKeys').onclick = ()=>{
  setKey(LS.usda,  document.getElementById('usdaKey').value.trim());
  setKey(LS.gem,   document.getElementById('geminiKey').value.trim());
  setKey(LS.model, document.getElementById('geminiModel').value.trim());
  setKey(LS.or,    document.getElementById('orKey').value.trim());
  refreshKeyUI();
  setStatus(document.getElementById('keyStatus'),
    hasPersonalUSDA()||hasPersonalAI() ? 'Personal fallback saved on this device.' : 'Personal fallback cleared.',
    'good');
};

async function refreshAccountUI(){
  const user = await hostedUser().catch(()=>null);
  const st = document.getElementById('syncStatus');
  document.getElementById('signInBtn').hidden = !!user;
  document.getElementById('signOutBtn').hidden = !user;
  document.getElementById('accountEmail').disabled = !!user;
  if (user){
    document.getElementById('accountEmail').value = user.email||'';
    setStatus(st, `Signed in as ${user.email||'your account'} — syncing across devices.`, 'good');
    setStatus(document.getElementById('hostedStatus'),'Included today: 15 AI analyses and 40 food searches.','good');
  } else {
    setStatus(st, 'Sign in to use hosted AI and sync across devices. Manual logging works without an account.');
    setStatus(document.getElementById('hostedStatus'),'Sign in under Account & sync to use the included allowance. Manual logging always works.');
  }
}
document.getElementById('signInBtn').onclick = async ()=>{
  setKey(LS.supaUrl, document.getElementById('supaUrl').value.trim());
  setKey(LS.supaKey, document.getElementById('supaKey').value.trim());
  const email=document.getElementById('accountEmail').value.trim();
  const st=document.getElementById('syncStatus');
  if(!email){ document.getElementById('accountEmail').focus(); return; }
  setStatus(st,'Sending sign-in link…');
  try { await sendMagicLink(email); setStatus(st,`Check ${email} for your sign-in link.`, 'good'); }
  catch(e){ setStatus(st,e.message,'bad'); }
};
document.getElementById('signOutBtn').onclick = async ()=>{
  await signOutHosted(); setSyncDot('off'); await refreshAccountUI();
};
window.addEventListener('eatify:auth', ()=>{ refreshAccountUI(); if(syncConfigured()) syncNow(); });
document.getElementById('syncNowBtn').onclick = async ()=>{
  const st = document.getElementById('syncStatus');
  const btn = document.getElementById('syncNowBtn');
  if (!syncConfigured()){ setStatus(st, 'Sign in first, then sync.', 'bad'); return; }
  btn.disabled = true;
  setStatus(st, 'Syncing…');
  const result = await syncNow();
  btn.disabled = false;
  if (result?.ok) setStatus(st, 'Sync complete — your devices are up to date.', 'good');
  else setStatus(st, `Sync failed: ${result?.error?.message || 'please check your connection and try again.'}`, 'bad');
};

const analyticsToggle=document.getElementById('anonymousAnalytics');
analyticsToggle.checked=productAnalyticsEnabled();
analyticsToggle.onchange=()=>{
  setProductAnalyticsEnabled(analyticsToggle.checked);
  if(analyticsToggle.checked) productHeartbeat({force:true});
};
async function refreshFeedbackIdentity(){
  const user=await hostedUser().catch(()=>null);
  const wrap=document.getElementById('feedbackEmailWrap');
  const note=document.getElementById('feedbackIdentity');
  wrap.hidden=!!user;
  note.textContent=user?.email
    ? 'Feedback will include '+user.email+' so Usman can reply. No meals, nutrition details, or API keys are collected.'
    : 'Feedback is anonymous unless you add a reply email. No meals, nutrition details, or API keys are collected.';
}
refreshFeedbackIdentity();
window.addEventListener('eatify:auth',refreshFeedbackIdentity);
document.getElementById('sendFeedback').onclick=async()=>{
  const button=document.getElementById('sendFeedback');
  const status=document.getElementById('feedbackStatus');
  const message=document.getElementById('feedbackMessage').value.trim();
  const rating=Number(document.getElementById('feedbackRating').value)||null;
  if(message.length<3){ setStatus(status,'Write a little more first.','bad'); return; }
  button.disabled=true; setStatus(status,'Sending…');
  try{
    const result=await submitProductFeedback({message,rating,replyEmail:document.getElementById('feedbackEmail').value.trim()});
    document.getElementById('feedbackMessage').value='';
    setStatus(status,result.replyTo ? 'Sent. A reply can go to '+result.replyTo+'.' : 'Sent anonymously. Thanks for helping shape Eatify.','good');
  }catch(error){ setStatus(status,error.message,'bad'); }
  finally{ button.disabled=false; }
};

// Discover which models this key can actually use, and pick a valid one.
document.getElementById('loadModelsBtn').onclick = async ()=>{
  const st = document.getElementById('keyStatus');
  setKey(LS.gem, document.getElementById('geminiKey').value.trim());  // use whatever's typed
  refreshKeyUI();
  if (!hasGemini()){ setStatus(st, 'Enter your Gemini key first.', 'bad'); return; }
  setStatus(st, 'Loading available models…');
  try {
    const list = await listGeminiModels();
    if (!list.length){ setStatus(st, 'No usable models returned for this key.', 'bad'); return; }
    document.getElementById('modelList').innerHTML = list.map(n=>`<option value="${escapeAttr(n)}">`).join('');
    const field = document.getElementById('geminiModel');
    const cur = field.value.trim();
    if (!list.includes(cur)) {
      const alt = pickModel(list);
      field.value = alt; setKey(LS.model, alt);
      setStatus(st, `${list.length} models found — set to “${alt}”. Click a suggestion to change, then Save.`, 'good');
    } else {
      setStatus(st, `${list.length} models found — current “${cur}” is valid.`, 'good');
    }
  } catch(err){ setStatus(st, err.message, 'bad'); }
};

// Manual USDA search → clickable results that load into the picker.
document.getElementById('usdaBtn').onclick = async ()=>{
  const q = document.getElementById('usdaSearch').value.trim();
  const out = document.getElementById('searchResults');
  if (!q){ out.innerHTML=''; return; }
  out.innerHTML = skeleton(4);
  announce('Searching USDA');
  try {
    const results = await foodSearch(q);
    if (!results.length){
      out.innerHTML = `<div class="tactical">No matches for “${escapeHtml(q)}”. Try a plainer name — "greek yogurt" rather than a brand.</div>`;
      return;
    }
    out.innerHTML = results.map((r,i)=>
      `<div class="result">
         <div><div class="rname">${escapeHtml(r.name)}</div>
           <div class="rmeta">${Math.round(r.base.kcal)} kcal · P ${r.base.p.toFixed(1)} · F ${r.base.f.toFixed(1)} /100g · ${escapeHtml(r.src||'USDA')}${r.base.incomplete?` · <b>missing ${escapeHtml((r.base._missing||[]).join(', '))}</b>`:''}</div></div>
         <button type="button" class="sm ghost" data-i="${i}">Use</button>
       </div>`).join('');
    out.querySelectorAll('button[data-i]').forEach(btn=>{
      btn.onclick = ()=>{
        const r = results[+btn.dataset.i];
        registerFood(r.name, r.base, r.src || 'USDA');
        document.getElementById('food').value = r.name;
        out.innerHTML = `<div class="tactical good">Loaded “${escapeHtml(r.name)}”. Set grams below and add.</div>`;
        updateProjection();
        document.getElementById('grams').focus();
      };
    });
  } catch(err){ out.innerHTML = `<div class="tactical bad">${escapeHtml(err.message)}</div>`; }
};

// ---- NAVIGATION DRAWER ----------------------------------------------------
// Sections live in a drawer so the bottom edge can belong to the composer.
const navToggleBtn = document.getElementById('navToggle');
const sidebarEl = document.getElementById('sidebar');
const navBackdropEl = document.getElementById('navBackdrop');
function navKeyTrap(ev){
  if (sidebarEl.hidden) return;
  if (ev.key === 'Escape'){ ev.preventDefault(); navClose(true); return; }
  if (ev.key !== 'Tab') return;
  const f = Array.from(sidebarEl.querySelectorAll('button:not(:disabled):not([hidden]), [href]')).filter(el => el.offsetParent !== null);
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1];
  if (ev.shiftKey && document.activeElement === first){ ev.preventDefault(); last.focus(); }
  else if (!ev.shiftKey && document.activeElement === last){ ev.preventDefault(); first.focus(); }
}
function navOpen(){
  if (!sidebarEl.hidden) return;
  sidebarEl.hidden = false;
  navBackdropEl.hidden = false;
  navToggleBtn.setAttribute('aria-expanded', 'true');
  document.addEventListener('keydown', navKeyTrap, true);
  const cur = sidebarEl.querySelector('[aria-selected="true"]');
  (cur || sidebarEl.querySelector('button')).focus();
}
function navClose(returnFocus){
  if (sidebarEl.hidden) return;
  sidebarEl.hidden = true;
  navBackdropEl.hidden = true;
  navToggleBtn.setAttribute('aria-expanded', 'false');
  document.removeEventListener('keydown', navKeyTrap, true);
  if (returnFocus) navToggleBtn.focus();
}
navToggleBtn.onclick = ()=> sidebarEl.hidden ? navOpen() : navClose(true);
const headNameEl = document.querySelector('.head-name');
if (headNameEl) headNameEl.addEventListener('click', ()=> sidebarEl.hidden ? navOpen() : navClose(true));
document.getElementById('navClose').onclick = ()=> navClose(true);
navBackdropEl.onclick = ()=> navClose(true);

// ---- TABS -----------------------------------------------------------------
// Four views share one scroll; the drawer swaps which <main> is visible. Only
// the visible tab is rendered, so a keystroke on Today no longer rebuilds the
// heatmap, the ternary plot and every lift trend.
const TABS = { today:'tabToday', logs:'tabLogs', plan:'tabPlan', lift:'tabLift', trends:'tabTrends' };
const TAB_LABELS = { today:'Today', logs:'Logs', plan:'Plan', lift:'Lift', trends:'Trends' };
function showTab(name){
  if (!TABS[name]) name = 'today';
  ACTIVE_TAB = name;
  document.getElementById('settingsPanel').hidden = true;
  gearBtn.setAttribute('aria-expanded', 'false');
  document.body.classList.remove('settings-open');
  document.getElementById('sectionLabel').textContent = TAB_LABELS[name];
  Object.keys(TABS).forEach(t=>{
    const view = document.getElementById(TABS[t]);
    if (view) view.hidden = (t !== name);
  });
  document.querySelectorAll('.sidebar-tabs button').forEach(b=>
    b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  // The composer is a Today control — it is hidden, and its space reclaimed,
  // everywhere else.
  const onToday = name === 'today';
  document.getElementById('composer').hidden = !onToday;
  document.body.classList.toggle('with-composer', onToday);
  if (!onToday) closeComposerMenu();
  measureComposer();
  try{ localStorage.setItem('ledger_tab', name); }catch(e){}
  window.scrollTo({top:0, behavior:'auto'});
  render();   // charts that measure layout (ternary) size correctly when first revealed
}
document.querySelectorAll('.sidebar-tabs button').forEach(b=>{
  b.onclick = ()=>{ showTab(b.dataset.tab); navClose(true); };
});
// Arrow keys move between tabs, which is what a vertical tablist is expected to do.
document.querySelector('.sidebar-tabs').addEventListener('keydown', ev=>{
  const keys = Object.keys(TABS);
  const i = keys.indexOf(ACTIVE_TAB);
  let next = null;
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowRight') next = keys[(i + 1) % keys.length];
  else if (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft') next = keys[(i - 1 + keys.length) % keys.length];
  else if (ev.key === 'Home') next = keys[0];
  else if (ev.key === 'End') next = keys[keys.length - 1];
  if (!next) return;
  ev.preventDefault();
  showTab(next);
  document.getElementById('tabbtn-' + next).focus();
});
// Escape closes whichever overlay is open, drawer first. A bottom sheet owns
// Escape while it is up (openSheet handles it), so defer to it.
document.addEventListener('keydown', ev=>{
  if (ev.key !== 'Escape' || _sheetClose) return;
  if (!sidebarEl.hidden){ ev.preventDefault(); navClose(true); return; }
  const menu = document.getElementById('composerMenu');
  if (menu && !menu.hidden){ ev.preventDefault(); closeComposerMenu(true); }
});

// ---- DAY NAVIGATION -------------------------------------------------------
// The header date steps back through history and forward to the live day. This
// used to be reachable only by hunting for a cell in the compliance heatmap.
document.getElementById('dayPrev').onclick = ()=> viewDay(prevDayStr(VIEW_DATE), true);
document.getElementById('dayNext').onclick = ()=> viewDay(nextDay(VIEW_DATE), true);

// ---- THE COMPOSER ---------------------------------------------------------
// One input pinned to the bottom. Enter parses; the ⌃ opens the other ways in —
// camera, gallery, and the manual USDA search, which used to be a separate
// button competing with Parse for the same row.
const nlInputEl = document.getElementById('nlInput');
const composerMenuEl = document.getElementById('composerMenu');
const composerMoreBtn = document.getElementById('composerMore');

function closeComposerMenu(returnFocus){
  if (composerMenuEl.hidden) return;
  composerMenuEl.hidden = true;
  composerMoreBtn.setAttribute('aria-expanded', 'false');
  if (returnFocus) composerMoreBtn.focus();
}
composerMoreBtn.onclick = ()=>{
  const open = composerMenuEl.hidden;
  composerMenuEl.hidden = !open;
  composerMoreBtn.setAttribute('aria-expanded', String(open));
  if (open) composerMenuEl.querySelector('button').focus();
};

// The bar grows with the text up to a few lines, then scrolls — a chat bar that
// stays one line when you have typed one line. An empty box drops back to its
// min-height rather than sizing itself to a placeholder that wraps.
function autoGrow(){
  nlInputEl.style.height = '';
  if (!nlInputEl.value) return;
  nlInputEl.style.height = 'auto';
  nlInputEl.style.height = Math.min(nlInputEl.scrollHeight, 132) + 'px';
}
nlInputEl.addEventListener('input', autoGrow);
autoGrow();

// The review tray is open exactly when the composer has something to say — a
// status line, a parsed list, or both. Everything that writes either one calls
// this rather than touching `hidden` itself.
function syncComposerTray(){
  const tray = document.getElementById('composerTray');
  const status = document.getElementById('parseStatus');
  const wasOpen = !tray.hidden;
  tray.hidden = status.hidden && !pending.length;
  if (!tray.hidden && !wasOpen) tray.scrollTop = 0;
  measureComposer();
}
// Publish the composer's real height so the page can reserve it. offsetHeight
// already includes the safe-area padding, so the CSS must not add it again.
function measureComposer(){
  document.documentElement.style.setProperty('--composer-h',
    Math.round(document.getElementById('composer').offsetHeight) + 'px');
}
if (window.ResizeObserver) new ResizeObserver(measureComposer).observe(document.getElementById('composer'));
window.addEventListener('resize', measureComposer);
measureComposer();

// "Log a meal" always exposes the offline-history library. The remaining rows
// still participate in the visibility check for older/embedded markup.
function syncAddPanel(){
  const empty = ['offlineMealsBtn','tplChips','freqWrap','manualBlock']
    .every(id => document.getElementById(id).hidden);
  document.getElementById('addPanel').hidden = empty;
}

// Filter the saved-foods <select> in manual logging so 200+ foods stay searchable.
function filterFoodSelect(){
  const sel = document.getElementById('food');
  const inp = document.getElementById('foodFilter');
  if (!sel) return;
  const q = inp ? inp.value.trim().toLowerCase() : '';
  const cur = sel.value;
  const keys = Object.keys(foodBase).sort((a, b)=> a.localeCompare(b));
  const shown = q ? keys.filter(k => k.toLowerCase().includes(q)) : keys;
  sel.innerHTML = shown.map(k => `<option value="${escapeAttr(k)}">${escapeHtml(k)}</option>`).join('');
  if (cur && shown.includes(cur)) sel.value = cur;
  else if (shown.length) sel.value = shown[0];
  if (typeof updateProjection === 'function') updateProjection();
}
const foodFilterEl = document.getElementById('foodFilter');
if (foodFilterEl) foodFilterEl.addEventListener('input', filterFoodSelect);

// Reveal the manual USDA block (in the page, where it has room) and take the
// user to it. Called from the ⌃ menu and from the frequent-food chips.
function openManual(){
  const blk = document.getElementById('manualBlock');
  blk.hidden = false;
  document.getElementById('manualToggle').setAttribute('aria-expanded', 'true');
  syncAddPanel();
  blk.scrollIntoView({ block:'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  return blk;
}
document.getElementById('manualToggle').onclick = ()=>{
  const blk = document.getElementById('manualBlock');
  closeComposerMenu();
  if (blk.hidden){
    openManual();
    document.getElementById('usdaSearch').focus({ preventScroll: true });
  } else {
    blk.hidden = true;
    document.getElementById('manualToggle').setAttribute('aria-expanded', 'false');
    syncAddPanel();
  }
};
// The photo pickers are wired in food.js; they only need the menu to get out of
// the way once they have fired.
['photoBtn','galleryBtn'].forEach(id =>
  document.getElementById(id).addEventListener('click', ()=> closeComposerMenu()));
// A click anywhere else dismisses the menu, the way a menu is expected to behave.
document.addEventListener('click', ev=>{
  if (composerMenuEl.hidden) return;
  if (!document.getElementById('composer').contains(ev.target)) closeComposerMenu();
});

// Ghost arc: while the manual grams field holds a value, show where the gauge
// will land once this item is added — errors caught before they happen.
function clearProjection(){ if (typeof setGaugeProjection === 'function') setGaugeProjection(null); }
function updateProjection(){
  const name = document.getElementById('food').value;
  const grams = parseFloat(document.getElementById('grams').value);
  const base = getBase(name);
  if (!name || !base || !grams || grams<=0){ clearProjection(); return; }
  const add = computeEntry(name, grams, document.getElementById('weighed').checked, base, foodSource[name]||'DB');
  if (typeof setGaugeProjection === 'function') setGaugeProjection(totals().kcal + add.kcal);
}
document.getElementById('grams').addEventListener('input', updateProjection);
document.getElementById('food').addEventListener('change', updateProjection);
document.getElementById('weighed').addEventListener('change', updateProjection);

// Targets are editable, with the shipped starting values recoverable in one tap.
function fillTargetInputs(){
  document.getElementById('tFloor').value = FLOOR_M;
  document.getElementById('tCeil').value  = CEIL_M;
  document.getElementById('tP').value     = P_CFG.val;
  document.getElementById('tPMode').value = P_CFG.mode;
  document.getElementById('tCMax').value  = C_CAP.val || '';
  document.getElementById('tCMode').value = C_CAP.mode;
  document.getElementById('tFMax').value  = F_CAP.val || '';
  document.getElementById('tFMode').value = F_CAP.mode;
  document.getElementById('penK').value   = Math.round((INFLATE-1)*100);
  document.getElementById('penP').value   = Math.round((1-DEDUCT)*100);
  resetMacroFill();          // the boxes now show saved state, none of it inferred
  fillMealPlan(); fillTrain(); fillPlanner();
}

// ---- Auto-completing the macro split --------------------------------------
// Set any two of protein / carbs / fat and the third is arithmetic: whatever is left of
// the calorie floor. The blank box gets filled in as you type, in its own unit.
//
// Two rules keep this from fighting the user. It only ever writes into a box the user
// left blank, and only in response to an edit — never on load, where a blank carb or fat
// cap means a deliberate "off" that must survive. And clearing a filled box is read as
// "I want this one off", so it is not immediately filled back in.
const MACRO_FIELDS = {
  p: { val:'tP',    mode:'tPMode', label:'Protein floor' },
  c: { val:'tCMax', mode:'tCMode', label:'Carb cap' },
  f: { val:'tFMax', mode:'tFMode', label:'Fat cap' }
};
let _autoMacro = null;                    // key of the box the app filled, or null
const _macroOff = new Set();              // keys the user deliberately emptied
function resetMacroFill(){
  if (_autoMacro) document.getElementById(MACRO_FIELDS[_autoMacro].val).classList.remove('auto-filled');
  _autoMacro = null; _macroOff.clear();
  const note = document.getElementById('macroFillNote');
  if (note) note.hidden = true;
}
function readMacroCfg(){
  const out = {};
  Object.keys(MACRO_FIELDS).forEach(k=>{
    const f = MACRO_FIELDS[k];
    out[k] = { mode: document.getElementById(f.mode).value === 'pct' ? 'pct' : 'g',
               val: +document.getElementById(f.val).value || 0 };
  });
  return out;
}
function autofillThirdMacro(){
  const note = document.getElementById('macroFillNote');
  const floor = +document.getElementById('tFloor').value;
  // Our own last guess is not user input — clear it before reading, or the next keystroke
  // would see three macros set and stop updating.
  if (_autoMacro){
    const el = document.getElementById(MACRO_FIELDS[_autoMacro].val);
    el.value = ''; el.classList.remove('auto-filled');
    _autoMacro = null;
  }
  const r = LedgerCore.completeMacros(floor, readMacroCfg());
  if (!r || _macroOff.has(r.key)){ note.hidden = true; return; }
  const f = MACRO_FIELDS[r.key];
  if (r.over){
    setStatus(note, `Those two already account for ${r.used} of the ${floor} kcal floor — `
      + `nothing left for ${f.label.toLowerCase()}. Raise the floor or lower one of them.`, 'bad');
    return;
  }
  const el = document.getElementById(f.val);
  el.value = r.val;
  el.classList.add('auto-filled');
  _autoMacro = r.key;
  setStatus(note, `${f.label} filled to ${r.val}${r.mode==='pct'?'%':'g'} — the ${r.kcal} kcal `
    + `left of the ${floor} kcal floor. Type in it to set your own, or clear it to leave it off.`);
}
Object.keys(MACRO_FIELDS).forEach(k=>{
  const f = MACRO_FIELDS[k];
  document.getElementById(f.val).addEventListener('input', ()=>{
    const el = document.getElementById(f.val);
    const empty = !(+el.value > 0);
    if (k === _autoMacro){
      _autoMacro = null;                                       // the user took the wheel
      el.classList.remove('auto-filled');
      // Emptying the box the app just filled is a rejection of the suggestion, so it
      // means "leave this one off" — otherwise it would be refilled on the next keystroke.
      if (empty) _macroOff.add(k); else _macroOff.delete(k);
    } else if (empty){
      // A box the user owns: emptying it asks for it to be worked out, not switched off.
      _macroOff.delete(k);
    } else {
      _macroOff.delete(k);
    }
    autofillThirdMacro();
  });
  // Changing the UNIT is not taking ownership — it says which unit to answer in. Keeping
  // _autoMacro lets the filled value be re-expressed instead of stranded in the old unit.
  document.getElementById(f.mode).addEventListener('change', autofillThirdMacro);
});
// Changing the floor changes what is left over, so the inferred macro has to follow.
document.getElementById('tFloor').addEventListener('input', autofillThirdMacro);
// Meal plan editor: one "HH:MM kcal Name" per line.
function mealPlanToText(){ return MEAL_PLAN.map(m=>`${m.t} ${m.kcal} ${m.name}`).join('\n'); }
function fillMealPlan(){ const el=document.getElementById('mealPlanInput'); if (el && document.activeElement!==el) el.value = mealPlanToText(); }
function parseMealPlan(txt){
  const out=[];
  String(txt||'').split('\n').forEach(line=>{
    const m=/^\s*(\d{1,2}:\d{2})\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (m && hoursOf(m[1])!=null) out.push({t:m[1], kcal:+m[2], name:m[3].trim()});
  });
  return out.sort((a,b)=>hoursOf(a.t)-hoursOf(b.t));
}
// Training schedule editor.
function trainSplitToText(){ return TRAIN.split.map((s,i)=>`${WEEKDAYS[i]} ${s}`).join('\n'); }
// The day pills and the split textarea edit the SAME thing. The textarea stays the single
// source of truth — the pills write into it and are re-read from it — so the two can never
// drift apart, and unchecking a day never loses the split name you typed for it.
const TRAIN_DEFAULT_SPLIT = 'Train';
let _lastSplitName = {};                       // day index → name before it was set to Rest
function renderTrainDays(){
  const row = document.getElementById('trainDays'); if (!row) return;
  const split = parseTrainSplit(document.getElementById('trainSplitInput').value);
  row.innerHTML = WEEKDAYS.map((d,i)=>
    `<label class="pill"><input type="checkbox" class="sr-only" data-trainday="${i}"${
      LedgerCore.isTrainingSplit(split[i]) ? ' checked' : ''}> ${d}</label>`).join('');
  row.querySelectorAll('[data-trainday]').forEach(cb=>{
    cb.onchange = ()=>{
      const i = +cb.dataset.trainday;
      const cur = parseTrainSplit(document.getElementById('trainSplitInput').value);
      if (cb.checked) cur[i] = _lastSplitName[i] || TRAIN_DEFAULT_SPLIT;
      else { if (LedgerCore.isTrainingSplit(cur[i])) _lastSplitName[i] = cur[i]; cur[i] = 'Rest'; }
      document.getElementById('trainSplitInput').value =
        cur.map((s,j)=>`${WEEKDAYS[j]} ${s}`).join('\n');
      renderTrainDays();
    };
  });
}
function fillTrain(){
  const el=document.getElementById('trainSplitInput'); if(!el) return;
  if (document.activeElement!==el) el.value = trainSplitToText();
  document.getElementById('trainStart').value  = TRAIN.start;
  document.getElementById('trainEnd').value    = TRAIN.end;
  document.getElementById('trainCycle').checked = TRAIN.cycle;
  document.getElementById('trainAutoLift').checked = TRAIN.autoLift !== false;
  document.getElementById('trainOffset').value = TRAIN.trainOffset;
  document.getElementById('restOffset').value  = TRAIN.restOffset;
  document.getElementById('cycleOffsets').hidden = !TRAIN.cycle;
  renderTrainDays();
}
// Typing in the textarea is the other direction of the same edit — keep the pills honest.
document.getElementById('trainSplitInput').addEventListener('input', renderTrainDays);
function parseTrainSplit(txt){
  const map={mon:0,tue:1,wed:2,thu:3,fri:4,sat:5,sun:6};
  const out = TRAIN.split.slice();
  String(txt||'').split('\n').forEach(line=>{
    const m=/^\s*([A-Za-z]{3})[A-Za-z]*\s+(.+?)\s*$/.exec(line);
    if (m){ const idx=map[m[1].toLowerCase()]; if (idx!=null) out[idx]=m[2].trim(); }
  });
  return out;
}
document.getElementById('saveTargets').onclick = ()=>{
  const st = document.getElementById('targetStatus');
  const f = +document.getElementById('tFloor').value, c = +document.getElementById('tCeil').value;
  const p = +document.getElementById('tP').value, pMode = document.getElementById('tPMode').value;
  const cm = +document.getElementById('tCMax').value || 0, fm = +document.getElementById('tFMax').value || 0;
  const cMode = document.getElementById('tCMode').value, fMode = document.getElementById('tFMode').value;
  if (!(f>0 && c>0 && p>0)){ setStatus(st,'Floor, ceiling and protein must be positive.','bad'); return; }
  if (c < f){ setStatus(st,'Ceiling cannot be below floor.','bad'); return; }
  if ((pMode==='pct' && p>100) || (cMode==='pct' && cm>100) || (fMode==='pct' && fm>100)){ setStatus(st,'Percentage values cannot exceed 100.','bad'); return; }
  FLOOR=FLOOR_M=f; CEIL=CEIL_M=c; P_CFG={mode:pMode, val:p};
  C_CAP={mode:cMode, val:cm}; F_CAP={mode:fMode, val:fm};
  saveTargets(); resetMacroFill(); render();
  const note = GOAL.mode!=='off' ? ' Your selected goal is still setting the live calorie range. Choose “Use my calorie range” under Goal to use these numbers directly.' : '';
  setStatus(st,'Daily targets saved.'+note,'good');
};
document.getElementById('resetTargets').onclick = ()=>{
  FLOOR=FLOOR_M=PROTOCOL.floor; CEIL=CEIL_M=PROTOCOL.ceil; P_CFG={mode:'g', val:PROTOCOL.p};
  C_CAP={mode:'g', val:0}; F_CAP={mode:'g', val:0};
  saveTargets(); fillTargetInputs(); render();
  setStatus(document.getElementById('targetStatus'),'Starting targets restored: 1,700–1,900 kcal, 120g protein, no carb or fat caps.','good');
};
document.getElementById('saveMealPlan').onclick = ()=>{
  const st = document.getElementById('mealPlanStatus');
  const plan = parseMealPlan(document.getElementById('mealPlanInput').value);
  if (!plan.length){ setStatus(st,'No valid lines. Format: "HH:MM kcal Name" (e.g. 07:30 800 Breakfast).','bad'); return; }
  MEAL_PLAN = plan; saveTargets(); fillMealPlan(); render();
  setStatus(st, `Meal schedule saved with ${plan.length} meals. Eatify will scale the portions to your daily calorie range.`, 'good');
};
document.getElementById('clearMealPlan').onclick = ()=>{
  MEAL_PLAN = []; saveTargets(); fillMealPlan(); render();
  setStatus(document.getElementById('mealPlanStatus'),'Meal schedule cleared. Eatify will spread the daily target evenly across the day.','good');
};
document.getElementById('trainCycle').addEventListener('change', ()=>{
  document.getElementById('cycleOffsets').hidden = !document.getElementById('trainCycle').checked;
});
document.getElementById('saveTrain').onclick = ()=>{
  const st = document.getElementById('trainStatus');
  TRAIN.split       = parseTrainSplit(document.getElementById('trainSplitInput').value);
  TRAIN.start       = document.getElementById('trainStart').value || '18:00';
  TRAIN.end         = document.getElementById('trainEnd').value   || '20:00';
  TRAIN.cycle       = document.getElementById('trainCycle').checked;
  TRAIN.autoLift    = document.getElementById('trainAutoLift').checked;
  TRAIN.trainOffset = +document.getElementById('trainOffset').value || 0;
  TRAIN.restOffset  = +document.getElementById('restOffset').value  || 0;
  saveTargets(); fillTrain(); render();
  const nTrain = TRAIN.split.filter(s=> s && s.trim().toLowerCase()!=='rest').length;
  let msg = `Saved · ${nTrain} training day${nTrain===1?'':'s'} (${TRAIN.start}–${TRAIN.end}).`;
  if (TRAIN.autoLift && nTrain>0) msg += ` Opens on Lift during the window.`;
  if (TRAIN.cycle && nTrain>0){
    const avg = Math.round((nTrain*TRAIN.trainOffset + (7-nTrain)*TRAIN.restOffset)/7);
    msg += ` Daily calories change by ${TRAIN.trainOffset>=0?'+':''}${TRAIN.trainOffset} on training days and ${TRAIN.restOffset>=0?'+':''}${TRAIN.restOffset} on rest days. Weekly average: ${avg>=0?'+':''}${avg}.`;
  }
  setStatus(st, msg, 'good');
};
// Workout planner settings (planner.js). The form is read into the friendly shape stored as
// targets.planner and checked by LedgerPlanner.appSettings (which runs validateConfig); a bad
// value is refused with its message and nothing is saved.
function fillPlanner(){
  const sel = document.getElementById('plPrio1'); if (!sel) return;
  const ps = plannerSettings().settings;
  const opts = (blank) => (blank ? '<option value="">none</option>' : '') + LedgerPlanner.PRIORITY_CHOICES
    .map(g => `<option value="${g}">${escapeHtml(LedgerCore.MUSCLE_LABEL[g])}</option>`).join('');
  ['plPrio1','plPrio2','plPrio3','plPrio4'].forEach((id, i) => {
    const el = document.getElementById(id);
    el.innerHTML = opts(i > 0);
    el.value = ps.priorities[i] || '';
  });
  document.getElementById('plDays').value = String(ps.daysPerWeek);
  const pm = document.getElementById('plMinutes');
  // A length saved earlier that is not one of the four choices stays selectable, so it is not lost.
  if (!Array.from(pm.options).some(o => +o.value === ps.sessionMinutes)){
    const o = document.createElement('option'); o.value = String(ps.sessionMinutes); o.textContent = String(ps.sessionMinutes);
    pm.appendChild(o);
  }
  pm.value = String(ps.sessionMinutes);
  document.getElementById('plRestMode').value = ps.restMode;
  document.getElementById('plLower').value = ps.lowerFrequency;
  document.getElementById('plPhase').value = ps.phase;
  document.getElementById('plWeekdays').innerHTML = WEEKDAYS.map(d =>
    `<label class="pill"><input type="checkbox" class="sr-only" data-plday="${d}"${ps.availableWeekdays.indexOf(d) >= 0 ? ' checked' : ''}> ${d}</label>`).join('');
}
function readPlannerForm(){
  return {
    priorities: ['plPrio1','plPrio2','plPrio3','plPrio4'].map(id => document.getElementById(id).value).filter(Boolean),
    daysPerWeek: +document.getElementById('plDays').value,
    availableWeekdays: Array.from(document.querySelectorAll('[data-plday]')).filter(cb => cb.checked).map(cb => cb.dataset.plday),
    restMode: document.getElementById('plRestMode').value,
    sessionMinutes: +document.getElementById('plMinutes').value,
    lowerFrequency: document.getElementById('plLower').value,
    phase: document.getElementById('plPhase').value
  };
}
document.getElementById('savePlanner').onclick = ()=>{
  const st = document.getElementById('plannerStatus');
  const r = LedgerPlanner.appSettings(readPlannerForm());
  if (!r.ok){ setStatus(st, 'Not saved. ' + r.errors.join(' '), 'bad'); return; }
  PLANNER_SETTINGS = r.settings;
  saveTargets(); fillPlanner(); render();
  const s = r.settings;
  setStatus(st, `Saved · ${s.priorities.map(g => LedgerCore.MUSCLE_LABEL[g]).join(' > ')} · ${s.daysPerWeek} days a week on ${s.availableWeekdays.join(', ')} · ${s.sessionMinutes} min · lower body ${({ twiceWeekly: 'twice a week', weekly: 'once a week', fortnightly: 'once every two weeks' })[s.lowerFrequency]} · ${s.phase}.`, 'good');
};
document.getElementById('resetPlanner').onclick = ()=>{
  PLANNER_SETTINGS = null; saveTargets(); fillPlanner(); render();
  setStatus(document.getElementById('plannerStatus'), 'Planner defaults restored: chest > side delts > lats > forearms, 5 days a week, Monday to Friday, lighter session instead of rest, 90 min, lower body twice a week, bulk.', 'good');
};
document.getElementById('savePens').onclick = ()=>{
  const st = document.getElementById('penStatus');
  const k = +document.getElementById('penK').value, p = +document.getElementById('penP').value;
  if ([k,p].some(v=>isNaN(v)||v<0) || p>=100){ setStatus(st,'Both adjustments must be zero or higher, and the protein reduction must stay below 100%.','bad'); return; }
  INFLATE = 1 + k/100; DEDUCT = 1 - p/100;
  savePens(); render();
  setStatus(st,`Estimate adjustments saved: +${k}% calories and −${p}% protein. They apply to new unweighed entries.`,'good');
};
document.getElementById('resetPens').onclick = ()=>{
  INFLATE = 1 + PROTOCOL.penK/100; DEDUCT = 1 - PROTOCOL.penP/100;
  savePens(); fillTargetInputs(); render();
  setStatus(document.getElementById('penStatus'),'Estimate adjustments reset to +10% calories and −10% protein.','good');
};

document.getElementById('resetBtn').onclick = async ()=>{
  if (!ledger.length){ toast('Nothing logged for this day.'); return; }
  const label = VIEW_DATE === ACTIVE_DATE ? 'today' : prettyDate(VIEW_DATE);
  const ok = await confirmSheet({
    title: `Clear ${label}?`,
    body: `All ${ledger.length} ${ledger.length === 1 ? 'entry' : 'entries'} for this day are removed. You can undo it straight after.`,
    confirmLabel: 'Clear entries',
    tone: 'danger'
  });
  if (!ok) return;
  const before = ledger.slice();
  const targetDate = VIEW_DATE;
  clearDayRecords(targetDate, before);
  ledger = []; save(); render();
  toast(`Cleared ${before.length} ${before.length === 1 ? 'entry' : 'entries'}`,
    { tone:'warn', undo: ()=>{
      const now = new Date().toISOString();
      const restored = before.map(e => Object.assign({}, e, { updatedAt: now }));
      restoreDayRecords(targetDate, restored);
      try { localStorage.setItem('ledger_' + targetDate, JSON.stringify(restored)); } catch(e){}
      stampSyncMeta(targetDate); scheduleSync();
      if (VIEW_DATE === targetDate){ ledger = restored; render(); }
    } });
};

// ---- Repair / shift dates (fix accidental skipped days or zero-logging gaps) ----
function buildCurrentSnapshot(){
  return {
    days: collectDays(), meta: syncMeta(),
    tombstones: entryTombstones(), clears: dayClears(),
    workouts: allWorkouts(), wkMeta: workoutMeta(),
    weights: weightsMap(), wMeta: weightsMeta(),
    measures: measureMap(), mMeta: measureMeta(),
    suppLog: suppLog(), sMeta: suppLogMeta(),
    nudges: nudgeLog(), nMeta: nudgeLogMeta(),
    activeDate: ACTIVE_DATE
  };
}
function fmtShiftCounts(c){
  const parts = [];
  if (c.food) parts.push(`${c.food} food`);
  if (c.workout) parts.push(`${c.workout} lift`);
  if (c.weight) parts.push('weight');
  if (c.measures) parts.push('tape');
  if (c.supps) parts.push(`${c.supps} supp`);
  return parts.join(', ') || 'nudge';
}
function applySnapshotToStorage(res){
  Object.keys(res.days || {}).forEach(d => {
    try { localStorage.setItem('ledger_' + d, JSON.stringify(res.days[d])); } catch(e){}
  });
  try { localStorage.setItem(SYNC_META_KEY, JSON.stringify(res.meta || {})); } catch(e){}
  try { localStorage.setItem(TOMBSTONE_KEY, JSON.stringify(res.tombstones || {})); } catch(e){}
  try { localStorage.setItem(CLEAR_KEY, JSON.stringify(res.clears || {})); } catch(e){}
  Object.keys(res.workouts || {}).forEach(d => {
    try { localStorage.setItem(WK_PREFIX + d, JSON.stringify(res.workouts[d])); } catch(e){}
  });
  saveWorkoutMeta(res.wkMeta || {});
  saveWeights(res.weights || {}, res.wMeta || {});
  saveMeasures(res.measures || {}, res.mMeta || {});
  saveSuppLog(res.suppLog || {}, res.sMeta || {});
  saveNudgeLog(res.nudges || {}, res.nMeta || {});
  ACTIVE_DATE = VIEW_DATE = res.activeDate || dateStr();
  try { localStorage.setItem('ledger_active_date', ACTIVE_DATE); } catch(e){}
}
function openDateShiftSheet(){
  const snap = buildCurrentSnapshot();
  const wall = dateStr();
  const det = LedgerCore.detectDateShift(snap, ACTIVE_DATE, wall);
  const compactStart = det.earliestGapStart || LedgerCore.addDaysISO(wall, -14);
  return openSheet((sheet, close) => {
    sheet.classList.add('shift-sheet');
    sheetHead(sheet, 'Repair / shift dates',
      det.aheadDays
        ? `Your active day is ${det.aheadDays} day${det.aheadDays===1?'':'s'} ahead of today (${prettyDate(wall)}). Export a backup first if you want an extra copy.`
        : det.nearestGap
          ? `Found an empty gap (${prettyDate(det.nearestGap.gapStart)}${det.nearestGap.gapDays>1?' – '+prettyDate(det.nearestGap.gapEnd):''}) before newer logged days.`
          : 'Move logged entries back by a chosen number of days, or collapse empty zero-logging gaps.');

    const modeWrap = document.createElement('div');
    modeWrap.className = 'pill-row';
    modeWrap.style.margin = '10px 0';
    modeWrap.innerHTML =
      `<button type="button" class="sm" data-smode="shift">Shift range back</button>` +
      `<button type="button" class="sm ghost" data-smode="compact">Collapse empty days</button>`;
    sheet.appendChild(modeWrap);

    const form = document.createElement('div');
    form.className = 'targets-grid';
    form.innerHTML =
      `<div><label for="dsFrom">From date</label><input type="date" id="dsFrom" value="${det.suggestedFrom}"></div>` +
      `<div><label for="dsTo">To date</label><input type="date" id="dsTo" value="${det.endDate}"></div>` +
      `<div id="dsShiftWrap"><label for="dsDays">Shift back (days)</label><input type="number" id="dsDays" min="1" max="30" step="1" value="${det.suggestedShift}"></div>`;
    sheet.appendChild(form);

    const preview = document.createElement('div');
    preview.className = 'shift-preview';
    sheet.appendChild(preview);

    const actions = document.createElement('div');
    actions.className = 'footer-actions';
    const expBtn = document.createElement('button');
    expBtn.type = 'button'; expBtn.className = 'ghost'; expBtn.textContent = 'Export backup first';
    expBtn.onclick = ()=> document.getElementById('exportBtn').click();
    const cancel = document.createElement('button');
    cancel.type = 'button'; cancel.className = 'ghost'; cancel.textContent = 'Cancel';
    cancel.onclick = ()=> close(false);
    const applyBtn = document.createElement('button');
    applyBtn.type = 'button'; applyBtn.textContent = 'Apply date shift';
    actions.append(expBtn, cancel, applyBtn);
    sheet.appendChild(actions);

    let mode = 'shift', currentPlan = null;
    const renderPreview = () => {
      const fromDate = form.querySelector('#dsFrom').value;
      const toDate = form.querySelector('#dsTo').value;
      const shiftDays = Math.max(1, Math.min(30, Math.floor(+form.querySelector('#dsDays').value || 1)));
      form.querySelector('#dsShiftWrap').hidden = mode !== 'shift';
      currentPlan = mode === 'shift'
        ? LedgerCore.buildShiftPlan(snap, { fromDate, toDate, shiftDays, activeDate: ACTIVE_DATE, wallDate: wall })
        : LedgerCore.buildCompactPlan(snap, { fromDate, toDate, targetEndDate: wall, activeDate: ACTIVE_DATE, wallDate: wall });
      const rows = currentPlan.moves.map(m =>
        `<div class="shift-row"><span>${escapeHtml(prettyDate(m.from))} → <b>${escapeHtml(prettyDate(m.to))}</b></span>` +
        `<span class="shift-meta">${escapeHtml(fmtShiftCounts(m.counts))}${m.collision ? ' · <b>merges with existing</b>' : ''}</span></div>`).join('');
      const activeLine = currentPlan.activeBefore !== currentPlan.activeAfter
        ? `<div class="tactical good" style="margin-top:8px">Active day: ${escapeHtml(prettyDate(currentPlan.activeBefore))} → <b>${escapeHtml(prettyDate(currentPlan.activeAfter))}</b></div>`
        : `<div class="tactical" style="margin-top:8px">Active day stays ${escapeHtml(prettyDate(currentPlan.activeAfter))}.</div>`;
      const warnLine = currentPlan.hasCollisions
        ? `<div class="tactical warn" style="margin-top:6px">Some destination dates already contain data; entries will be merged non-destructively.</div>` : '';
      preview.innerHTML = (rows || `<div class="empty">No logged days would move with these settings.</div>`) + activeLine + warnLine;
      applyBtn.disabled = !currentPlan.moves.length && currentPlan.activeBefore === currentPlan.activeAfter;
    };

    modeWrap.querySelectorAll('[data-smode]').forEach(b => {
      b.onclick = () => {
        mode = b.dataset.smode;
        modeWrap.querySelectorAll('[data-smode]').forEach(x => x.classList.toggle('ghost', x !== b));
        if (mode === 'compact') form.querySelector('#dsFrom').value = compactStart;
        else form.querySelector('#dsFrom').value = det.suggestedFrom;
        renderPreview();
      };
    });
    form.querySelectorAll('input').forEach(inp => inp.addEventListener('input', renderPreview));
    applyBtn.onclick = () => {
      if (!currentPlan) return;
      const res = LedgerCore.applyDateShift(snap, currentPlan);
      applySnapshotToStorage(res);
      initFoods(); load(); updateDayLabel(); render();
      durableMirrorNow(); if (syncConfigured()) syncNow(); else scheduleSync();
      close(true);
      toast(`Moved ${currentPlan.moves.length} day${currentPlan.moves.length===1?'':'s'} · active day is now ${prettyDate(ACTIVE_DATE)}`, { tone: 'good' });
    };
    renderPreview();
    return applyBtn;
  });
}
// How old the newest backup file is. Local to this device, because the file is too.
function showLastExport(){
  const el = document.getElementById('lastExport'), at = getKey('ledger_last_export');
  const days = at ? LedgerCore.daysBetween(at, dateStr()) : null;
  el.textContent = days == null ? 'No backup made on this device yet.'
    : days <= 0 ? 'Last backup: today.' : `Last backup: ${days} day${days === 1 ? '' : 's'} ago.`;
  el.classList.toggle('ink-warn', days == null || days > 14);
}
// Export EVERY logged day (plus targets) — this is the durable backup, so it must
// carry the whole history, not just today.
document.getElementById('exportBtn').onclick = async ()=>{
  const days = {};
  allDays(true).forEach(d => { days[d.date] = d.ledger; });
  days[VIEW_DATE] = ledger;                       // the on-screen day's live state wins
  const payload = { exported: dateStr(), version: 3, schema:DATA_SCHEMA_VERSION,
    targets: {floor:FLOOR_M,ceil:CEIL_M,pCfg:P_CFG,p:Math.round(P_TARGET),cCap:C_CAP,fCap:F_CAP,maint:MAINT,profile:PROFILE,trendStart:TREND_START,goalTargets:GOAL_TARGETS,goalTargetDate:GOAL_TARGET_DATE,goal:GOAL,mealPlan:MEAL_PLAN,train:TRAIN,planner:PLANNER_SETTINGS,ternDefaults:TERN_DEFAULTS,pins:PINS},
    pen: {k:Math.round((INFLATE-1)*100), p:Math.round((1-DEDUCT)*100)},
    weights: weightsMap(), measures: measureMap(), mMeta: measureMeta(), templates: templates(),
    supps: supps(), suppLog: suppLog(),
    nudges: nudgeLog(), nMeta: nudgeLogMeta(),
    workouts: allWorkouts(), wkMeta: workoutMeta(), exercises: exerciseCatalog(),
    tombstones:entryTombstones(), clears:dayClears(),
    days, date: ACTIVE_DATE, ledger, totals: totals() };   // date/ledger kept for v1 compat
  // Bind the backup to the signed-in account when available.
  const owner = await hostedUser().catch(()=>null);
  if (owner) payload.owner = 'user:' + owner.id;
  const blob = new Blob([JSON.stringify(payload,null,2)],{type:'application/json'});
  const url = URL.createObjectURL(blob); const a=document.createElement('a');
  a.href=url; a.download=`ledger_${ACTIVE_DATE}.json`; a.click(); URL.revokeObjectURL(url);
  setKey('ledger_last_export', dateStr()); showLastExport();
};

// Import: merge a previously exported ledger back in (durability backstop against eviction).
document.getElementById('importBtn').onclick = ()=> document.getElementById('importFile').click();
document.getElementById('importFile').onchange = (ev)=>{
  const file = ev.target.files[0]; if(!file) return;
  const reader = new FileReader();
  reader.onload = async ()=>{
    try {
      const data = JSON.parse(reader.result);
      // Account-bound backup: new exports carry their Supabase user id. Legacy
      // passphrase-bound exports remain importable on devices that still hold that key.
      if (data.owner) {
        const owner = await hostedUser().catch(()=>null);
        const legacyPass = getKey('ledger_sync_pass');
        const matches = data.owner.startsWith('user:')
          ? !!owner && data.owner === 'user:'+owner.id
          : !!legacyPass && await sha256hex(legacyPass) === data.owner;
        if (!matches) {
          await alertSheet({ title:'Backup is account-bound',
            body:'This backup belongs to a different account. Sign in with the account that created it, then import it again.' });
          ev.target.value=''; return;
        }
      }
      const nowIso = new Date().toISOString();
      // Recompute from stored raw fields + carried base so imported entries stay consistent.
      const rebuild = (l,date) => ensureLedgerDay((l||[]).map((e,i) => {
        const base = e.base || DB[e.name];
        if (!(e.name && base && 'weighed' in e)) return ensureEntryMeta(Object.assign({}, e, { updatedAt: nowIso }),date||VIEW_DATE,i);
        const next=computeEntry(e.name,e.grams,e.weighed,base,e.source,e.partOf);
        next._id=e._id;next.at=e.at;next.eatenAt=e.eatenAt;next.loggedAt=e.loggedAt;next.updatedAt=nowIso;
        if(e.dishId)next.dishId=e.dishId;
        if(e.match)next.match=e.match;
        // An unweighed entry keeps the adjustment it was logged with. Recomputing it at today's
        // Settings rate rewrote every past day's calories on a restore.
        if(!e.weighed&&+e.kcal>=0&&+e.p>=0){next.kcal=+e.kcal;next.p=+e.p;if(Array.isArray(e.flags))next.flags=e.flags.map(String);}
        return ensureEntryMeta(next,date||VIEW_DATE,i);
      }), date||VIEW_DATE);
      if (data.days && typeof data.days === 'object') {
        // v2 backup: restore every day + targets.
        const dates = Object.keys(data.days).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d));
        if (!dates.length) throw new Error('no days in backup');
        const go = await confirmSheet({
          title: `Restore ${dates.length} ${dates.length === 1 ? 'day' : 'days'}?`,
          body: 'Days already stored under the same date are overwritten. Everything else is left alone.',
          confirmLabel: 'Restore backup'
        });
        if (!go) { ev.target.value=''; return; }
        // Restore penalties BEFORE rebuilding entries so unweighed kcal/protein match the backup.
        if (data.pen){
          INFLATE = 1 + (+data.pen.k||0)/100; DEDUCT = 1 - (+data.pen.p||0)/100;
          savePens();
        }
        // Merge tombstones/clears safely, then clear restored dates so sync won't erase the restore.
        try {
          if (data.tombstones && typeof data.tombstones === 'object'){
            const tm = entryTombstones();
            Object.keys(data.tombstones).forEach(d => { if (!tm[d]) tm[d] = data.tombstones[d]; });
            localStorage.setItem(TOMBSTONE_KEY, JSON.stringify(tm));
          }
          if (data.clears && typeof data.clears === 'object'){
            const cl = dayClears();
            Object.keys(data.clears).forEach(d => { if (!cl[d]) cl[d] = data.clears[d]; });
            localStorage.setItem(CLEAR_KEY, JSON.stringify(cl));
          }
        } catch(e){}
        dates.forEach(d=>{
          const l = rebuild(data.days[d],d);
          restoreDayRecords(d, l);
          try { localStorage.setItem('ledger_'+d, JSON.stringify(l)); } catch(e){}
          stampSyncMeta(d);                    // imported now = edited now, for sync LWW
          if (d === VIEW_DATE) ledger = l;
        });
        if (data.targets){
          const t = data.targets;
          if (+t.floor > 0){ FLOOR_M = +t.floor; FLOOR = FLOOR_M; }
          if (+t.ceil > 0){ CEIL_M = +t.ceil; CEIL = CEIL_M; }
          if (t.pCfg) P_CFG={mode:t.pCfg.mode==='pct'?'pct':'g', val:+t.pCfg.val||PROTOCOL.p};
          else if (+t.p) P_CFG={mode:'g', val:+t.p};
          if (t.cCap) C_CAP={mode:t.cCap.mode==='pct'?'pct':'g', val:+t.cCap.val||0};
          else if (+t.cMax) C_CAP={mode:'g', val:+t.cMax};
          if (t.fCap) F_CAP={mode:t.fCap.mode==='pct'?'pct':'g', val:+t.fCap.val||0};
          else if (+t.fMax) F_CAP={mode:'g', val:+t.fMax};
          if (t.maint) MAINT={min:+t.maint.min||0, max:+t.maint.max||0};
          if (t.profile) PROFILE={sex:t.profile.sex==='female'?'female':'male', age:+t.profile.age||0,
                                  height:+t.profile.height||0, activity:ACTIVITY_MULT[t.profile.activity]?t.profile.activity:'moderate'};
          if (typeof t.trendStart === 'string') TREND_START = t.trendStart;
          if (t.goalTargets && typeof t.goalTargets === 'object') GOAL_TARGETS = t.goalTargets;
          if (typeof t.goalTargetDate === 'string') GOAL_TARGET_DATE = t.goalTargetDate;
          if (t.goal) GOAL={mode:GOAL_LABEL[t.goal.mode]?t.goal.mode:'off', offset:+t.goal.offset||0, band:+t.goal.band>0?+t.goal.band:100};
          if (Array.isArray(t.mealPlan)) MEAL_PLAN = t.mealPlan.map(m=>({t:String(m.t||''), kcal:+m.kcal||0, name:String(m.name||'meal')}));
          if (t.train){ const tn=t.train;
            TRAIN = { split: Array.isArray(tn.split)&&tn.split.length===7 ? tn.split.map(s=>String(s||'Rest')) : TRAIN.split,
                      start:String(tn.start||'18:00'), end:String(tn.end||'20:00'),
                      cycle:!!tn.cycle, trainOffset:+tn.trainOffset||0, restOffset:+tn.restOffset||0,
                      autoLift: tn.autoLift !== false }; }
          if (Array.isArray(t.ternDefaults)) TERN_DEFAULTS=t.ternDefaults.slice(0,3)
            .filter(x=>x&&typeof x.name==='string'&&x.base&&typeof x.base==='object');
          // Planner settings come back only when they still validate.
          if (t.planner && LedgerPlanner.appSettings(t.planner).ok) PLANNER_SETTINGS = t.planner;
          if (t.pins && typeof t.pins === 'object') PINS = { header: !!t.pins.header, calories: t.pins.calories !== false };
          saveTargets();
          if(typeof resetTernToDefaults==='function')resetTernToDefaults();
        }
        fillTargetInputs(); applyPins();
        if (data.weights && typeof data.weights === 'object'){
          const map = Object.assign({}, data.weights, weightsMap());   // restore fills gaps; local wins on clash
          const meta = weightsMeta(); const now = new Date().toISOString();
          Object.keys(data.weights).forEach(d=>{ if(!meta[d]) meta[d]=now; });
          saveWeights(map, meta);
        }
        if (data.measures && typeof data.measures === 'object'){
          const map = Object.assign({}, data.measures, measureMap());   // restore fills gaps; local wins on clash
          const meta = measureMeta(); const now = new Date().toISOString();
          Object.keys(data.measures).forEach(d=>{ if(!meta[d]) meta[d]=(data.mMeta&&data.mMeta[d])||now; });
          saveMeasures(map, meta);
        }
        if (Array.isArray(data.templates) && data.templates.length){
          const names = new Set(templates().map(t=>t.name));
          saveTemplates(templates().concat(data.templates.filter(t=>t && t.name && !names.has(t.name))));
        }
        if (Array.isArray(data.supps) && data.supps.length){
          const ids = new Set(supps().map(s=>s.id));
          saveSupps(supps().concat(data.supps.filter(s=>s && s.id && s.name && !ids.has(s.id))));
        }
        if (data.suppLog && typeof data.suppLog === 'object'){
          const map = Object.assign({}, data.suppLog, suppLog());   // restore fills gaps; local wins on clash
          const meta = suppLogMeta(); const now = new Date().toISOString();
          Object.keys(data.suppLog).forEach(d=>{ if(!meta[d]) meta[d]=now; });
          saveSuppLog(map, meta);
        }
        // Planner nudge records: per day, local wins on a clash, like the dose log.
        if (data.nudges && typeof data.nudges === 'object'){
          const map = Object.assign({}, data.nudges, nudgeLog());
          const meta = nudgeLogMeta(); const now = new Date().toISOString();
          Object.keys(data.nudges).forEach(d=>{ if(!meta[d]) meta[d]=(data.nMeta&&data.nMeta[d])||now; });
          saveNudgeLog(map, meta);
        }
        // Training sessions restore per-day, same as the food ledger: a day already on
        // this device wins, so a restore fills gaps rather than overwriting newer work.
        if (data.workouts && typeof data.workouts === 'object'){
          const meta = workoutMeta(), now = new Date().toISOString();
          Object.keys(data.workouts).forEach(d=>{
            if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
            const w = data.workouts[d];
            if (!w || !Array.isArray(w.exercises)) return;
            if (localStorage.getItem(WK_PREFIX+d)) return;
            try{ localStorage.setItem(WK_PREFIX+d, JSON.stringify(w)); }catch(e){}
            meta[d] = (data.wkMeta && data.wkMeta[d]) || now;
          });
          saveWorkoutMeta(meta);
        }
        if (Array.isArray(data.exercises) && data.exercises.length){
          const cat = LedgerCore.mergeCatalogBackup(exerciseCatalog(), data.exercises);
          if (cat.changed) saveCatalog(cat.list);
        }
      } else if (data.ledger && Array.isArray(data.ledger)) {
        // v1 single-day export.
        if (ledger.length){
          const go = await confirmSheet({
            title: 'Replace this day?',
            body: `The ${ledger.length} ${ledger.length === 1 ? 'entry' : 'entries'} on screen are replaced with ${data.ledger.length} from the backup.`,
            confirmLabel: 'Replace entries',
            tone: 'danger'
          });
          if (!go) { ev.target.value=''; return; }
        }
        ledger = rebuild(data.ledger,VIEW_DATE);
      } else throw new Error('no ledger array');
      save(); render();
      toast('Backup restored');
    } catch(err){
      await alertSheet({ title:'Import failed', body: err.message });
    }
    ev.target.value='';
  };
  reader.readAsText(file);
};

// Register service worker (relative path keeps scope under /macros-tracker/).
// The new SW skipWaiting()s on install; when it takes over an existing page,
// offer a one-tap reload so the fresh shell actually loads.
if ('serviceWorker' in navigator) {
  let hadController = !!navigator.serviceWorker.controller;
  let updateReady = false, offered = false, reloading = false;

  // A reload throws away whatever is only in the DOM, so it is safe ONLY when there is
  // nothing half-entered to lose: no draft in the composer, no parsed items still under
  // review, no open sheet, no focused field holding text. When any of those are true the
  // update waits and asks instead.
  const workInProgress = ()=>{
    const nl = document.getElementById('nlInput');
    if (nl && nl.value.trim()) return true;
    const pend = document.getElementById('pending');
    if (pend && pend.children.length) return true;
    if (document.querySelector('.sheet, .sheet-backdrop')) return true;
    const a = document.activeElement;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && String(a.value || '').trim()) return true;
    return false;
  };

  const offerReload = ()=>{
    if (offered || reloading) return;
    offered = true;
    toast('A new version is ready.', { undoLabel:'Reload', ms: 20000, undo: ()=> location.reload() });
  };

  // The policy is LedgerCore.swUpdateAction; this only carries it out. Reopening the app
  // is the one moment a swap costs nothing — without it the new worker controls the page
  // while the old JS and CSS stay on screen until someone catches a 20-second toast,
  // which is how a shipped deploy can sit invisible on a phone for days.
  const apply = trigger => {
    const act = LedgerCore.swUpdateAction({
      trigger: trigger, hadController: hadController, reloading: reloading,
      visible: document.visibilityState === 'visible',
      pending: updateReady, offered: offered, busy: workInProgress() });
    if (act === 'wait')   { updateReady = true; return; }
    if (act === 'offer')  { updateReady = true; offerReload(); return; }
    if (act === 'reload') { reloading = true; location.reload(); return; }
    if (act === 'check')  navigator.serviceWorker.getRegistration().then(r => r && r.update()).catch(()=>{});
  };

  navigator.serviceWorker.addEventListener('controllerchange', ()=> { hadController = true; apply('activated'); });
  window.addEventListener('load', ()=>{
    // updateViaCache:'none' forces the browser to re-fetch sw.js bypassing the HTTP cache,
    // so a new version is detected even while GitHub Pages still serves a cached script.
    navigator.serviceWorker.register('sw.js', {updateViaCache:'none'}).then(reg=>{
      reg.update();                                    // check for a new SW right away
      reg.addEventListener('updatefound', ()=>{        // and when one starts installing
        const nw = reg.installing; if (!nw) return;
        nw.addEventListener('statechange', ()=>{ if (nw.state==='activated') apply('activated'); });
      });
    }).catch(err => console.warn('SW registration failed:', err));
  });
  // Re-check whenever the app is reopened or refocused — catches updates without a manual
  // reload. An update that landed while the app was backgrounded is applied here.
  document.addEventListener('visibilitychange', ()=>{
    if (document.visibilityState === 'visible') apply('reopened');
  });
}

// Hydrate key fields from storage on boot.
function loadKeys(){
  document.getElementById('usdaKey').value   = getKey(LS.usda);
  document.getElementById('geminiKey').value = getKey(LS.gem);
  document.getElementById('geminiModel').value = getKey(LS.model) || 'gemini-3.5-flash-lite';
  document.getElementById('orKey').value     = getKey(LS.or);
  document.getElementById('supaUrl').value   = getKey(LS.supaUrl);
  document.getElementById('supaKey').value   = getKey(LS.supaKey);
  refreshKeyUI();
  refreshAccountUI();
}

// Ask the browser to keep our localStorage from being evicted under storage pressure.
// Best-effort: silently ignored where unsupported or denied — Export remains the backup.
function requestPersistence(){
  if (navigator.storage && navigator.storage.persist && navigator.storage.persisted){
    navigator.storage.persisted().then(p => { if (!p) navigator.storage.persist().catch(()=>{}); }).catch(()=>{});
  }
}

async function bootApp(){
await durableRestore();
try {
  const restoredActive = localStorage.getItem('ledger_active_date');
  if (restoredActive && /^\d{4}-\d{2}-\d{2}$/.test(restoredActive)) {
    ACTIVE_DATE = restoredActive;
    VIEW_DATE = ACTIVE_DATE;
  }
} catch(e){}
migrateLocalData();
document.getElementById('closeDayBtn').onclick = closeDay;
const closeDayBannerBtn = document.getElementById('closeDayBannerBtn');
if (closeDayBannerBtn) closeDayBannerBtn.onclick = closeDay;
document.getElementById('backToTodayBtn').onclick = ()=> viewDay(ACTIVE_DATE, true);
const fixDatesBannerBtn = document.getElementById('fixDatesBannerBtn');
if (fixDatesBannerBtn) fixDatesBannerBtn.onclick = ()=> openDateShiftSheet();
const dayLabelBtn = document.getElementById('dayLabel');
const dayJump = document.getElementById('dayJump');
if (dayLabelBtn && dayJump){
  dayLabelBtn.onclick = ()=>{
    dayJump.max = ACTIVE_DATE;
    dayJump.value = VIEW_DATE;
    if (typeof dayJump.showPicker === 'function') { try { dayJump.showPicker(); return; } catch(e){} }
    dayJump.click();
  };
  dayJump.onchange = ()=>{ if (dayJump.value) viewDay(dayJump.value, true); };
}
updateDayLabel();
document.getElementById('suppAnchor').value = ACTIVE_DATE;   // "an ON day you're sure of" defaults to today
renderSuppDayPick();
loadTargets(); applyPins(); fillTargetInputs(); loadKeys(); initFoods(); load(); requestPersistence();
// A logging app opens on Today — except mid-workout on a training day, when the thing being logged is sets.
// Launch-time only: never yank the view out from under someone already using the app.
const _liftOnBoot = TRAIN.autoLift !== false && inWorkoutWindow() && greetingTrainingDay(ACTIVE_DATE);
showTab(_liftOnBoot ? 'lift' : 'today');   // also renders
if (_liftOnBoot) toast(`${isTrainingDay(ACTIVE_DATE) ? splitForDate(ACTIVE_DATE) : 'Training'} · ${TRAIN.start}–${TRAIN.end} — opened on Lift.`,
  { undo: ()=> showTab('today'), undoLabel: 'Today' });
maybeShowBrief();   // one-line plan for the day, once per day
maybeOfferEatifyGuide();
durableMirrorSoon(); checkStorage(); showLastExport();
if (syncConfigured()) syncNow(); else setSyncDot('off');
}
bootApp();
