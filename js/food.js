// food.js -- Food resolution: the picker registry, USDA lookup, the AI parsers
// (Gemini + OpenRouter fallback), pending review, and meal photos.

// ---- FOOD PICKER ----
function initFoods(){
  // Logged foods, pinned usuals and meal-engineer defaults are a local offline
  // catalogue. Hydrating the registry here makes every previously resolved food
  // selectable after a reload without repeating a USDA lookup.
  const remembered = [];
  try { allDays(true).forEach(d=>(d.ledger||[]).forEach(e=>remembered.push(e))); } catch(e){}
  try { templates().forEach(t=>(t.items||[]).forEach(e=>remembered.push(e))); } catch(e){}
  try { (TERN_DEFAULTS||[]).forEach(e=>remembered.push(e)); } catch(e){}
  remembered.forEach(e=>{
    if (!e || !e.name || !e.base) return;
    foodBase[e.name] = e.base;
    if (e.source) foodSource[e.name] = e.source;
  });
  const sel = document.getElementById('food');
  if (typeof filterFoodSelect === 'function') filterFoodSelect();
  else sel.innerHTML = Object.keys(foodBase).map(k=>`<option value="${escapeAttr(k)}">${escapeHtml(k)}</option>`).join('');
  _rememberedMap = null;
}
// Register a resolved food into the picker + registry so it's selectable/reusable.
function registerFood(name, base, source){
  const isNew = !foodBase[name];
  foodBase[name] = base;                   // refresh in case values differ
  if (source) foodSource[name] = source;
  if (isNew){
    if (typeof filterFoodSelect === 'function') filterFoodSelect();
    else {
      const opt = document.createElement('option');
      opt.value = name; opt.textContent = name;
      document.getElementById('food').appendChild(opt);
    }
  }
}

// ---- Local remembered-match cache & in-session USDA cache ----
// Maps normalized said/name/shortFoodName -> most recently used nutrition record from
// local history, templates, and built-in DB so common foods resolve offline in 0ms.
let _rememberedMap = null;
const _usdaCache = new Map();
function normMatchKey(s){ return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function rememberedMap(){
  if (_rememberedMap) return _rememberedMap;
  const map = new Map();
  const put = (key, rec) => {
    const k = normMatchKey(key);
    if (!k || !rec || !rec.name || !rec.base) return;
    if (!map.has(k)) map.set(k, rec);
  };
  try {
    const days = allDays(true).slice().sort((a, b) => a.date < b.date ? 1 : -1);
    days.forEach(d => (d.ledger || []).forEach(e => {
      if (!e || !e.name || !e.base || e.source === 'import') return;
      const rec = { id: e.match && e.match.id != null ? e.match.id : undefined, name: e.name, base: e.base, src: e.source || 'DB' };
      if (e.match && e.match.said) put(e.match.said, rec);
      put(e.name, rec);
      put(LedgerCore.shortFoodName(e.name), rec);
    }));
  } catch(e){}
  try {
    templates().forEach(t => (t.items || []).forEach(e => {
      if (!e || !e.name || !e.base) return;
      const rec = { name: e.name, base: e.base, src: e.source || 'DB' };
      put(e.name, rec);
      put(LedgerCore.shortFoodName(e.name), rec);
    }));
  } catch(e){}
  Object.keys(DB).forEach(k => {
    const rec = { name: k, base: DB[k], src: 'DB' };
    put(k, rec);
    put(LedgerCore.shortFoodName(k), rec);
  });
  _rememberedMap = map;
  return map;
}
function rememberedCandidate(query, prep){
  const q = normMatchKey(query);
  if (!q) return null;
  const rec = rememberedMap().get(q);
  if (!rec || !rec.base || rec.base.incomplete) return null;
  if (rec.src === 'AI est') return null;
  if (LedgerCore.identityIssue(rec.name, query)) return null;
  if (prep && LedgerCore.prepIssue(rec.name, query, prep)) return null;
  return { id: rec.id, name: rec.name, base: rec.base, src: rec.src || 'DB', remembered: true };
}

// ---- USDA FoodData Central ----
// Per-100g nutrients keyed by USDA nutrient number: 208 kcal, 203 protein,
// 204 fat, 205 carb, 301 calcium(mg), 305 phosphorus(mg).
function nutrientsFrom(food){ return LedgerCore.nutrientsFrom(food); }
// estKcal (optional): per-100g calorie prior for plausibility ranking — pass the AI's
// estimate so keyword cousins with absurd energy density ("cooking oil" → plantain oil
// at 100 kcal/100g) sink below the real thing.
// prep (optional) = {state, addedFat} from the parser; aliases use it to pick cooked vs raw.
async function usdaSearch(query, estKcal, prep){
  const q = (query||'').trim();
  if (!q) return [];
  const pin = LedgerCore.foodPin(q);
  if (!pin){
    // Alias: ask USDA in the wording that returns the right food ("masoor dal" →
    // cooked lentils), but rank against the user's words. If none of the results is
    // the right food, fall back to a plain search; identity checks still apply there.
    const aq = LedgerCore.aliasQuery(q, prep);
    if (aq){
      const ranked = await usdaFetchRanked(aq, q, estKcal, prep);
      if (ranked.some(f => !LedgerCore.identityIssue(f.name, q))) return ranked;
    }
    return usdaFetchRanked(q, q, estKcal, prep);
  }
  // Pinned ingredient: search USDA for the pinned description itself, so the entry we
  // want is actually in the ten results rather than buried behind the raw cuts. Rank
  // with the user's own words so the REST of the list still reflects what was asked for.
  const ranked = await usdaFetchRanked(pin.query, q, estKcal, prep);
  if (ranked.some(f => LedgerCore.pinMatches(f, pin))) return LedgerCore.applyPin(ranked, pin);
  // USDA didn't return the pinned entry (description drift, or the dataType filter hid
  // it). Better a normal search on what the user said than whatever the pinned query
  // happened to hit — costs one extra call, and only on the failure path.
  return usdaFetchRanked(q, q, estKcal, prep);
}
// apiQuery is what USDA is asked for; rankQuery is what the results are scored against.
// They differ only for pinned ingredients (see above).
async function usdaFetchRanked(apiQuery, rankQuery, estKcal, prep){
  const p = prep || {};
  const cacheKey = `${normMatchKey(apiQuery)}|${normMatchKey(rankQuery)}|${p.state||''}|${p.addedFat||''}`;
  if (_usdaCache.has(cacheKey)) return _usdaCache.get(cacheKey).map(f => Object.assign({}, f));
  // POST with a JSON body — the documented form. Passing dataType as an array here
  // avoids the URL-encoding quirks that make the GET query 400 on spaces/parens.
  const body = JSON.stringify({
    query: apiQuery,
    dataType: ['Foundation','SR Legacy','Survey (FNDDS)'],
    pageSize: 10
  });
  // USDA's API is often slow (4–6s) and occasionally drops the connection outright.
  // Without a timeout a hung request spins forever; without a retry a single transient
  // drop surfaces as a bare "Failed to fetch" and (inside the AI-parse loop) silently
  // collapses that item to an AI estimate. So: abort a hung request and retry a
  // network-level failure once before giving up.
  let d;
  try {
    d = await hostedUSDA(apiQuery,hasPersonalUSDA()?usdaKey():'');
    showHostedQuota(d.quota,'food searches');
  } catch(hostedErr) {
    if (!hasPersonalUSDA()) throw hostedErr;
    const url = 'https://api.nal.usda.gov/fdc/v1/foods/search?api_key=' + encodeURIComponent(usdaKey());
    let r, netErr;
    for (let attempt = 0; attempt < 2; attempt++){
      const ctrl = new AbortController();
      const timer = setTimeout(()=>ctrl.abort(), 12000);
      try {
        r = await fetch(url, { method:'POST', headers:{'Content-Type':'application/json'}, body, signal:ctrl.signal });
        netErr = null; break;
      } catch(e){ netErr=e; if(attempt===0) await new Promise(res=>setTimeout(res,600)); }
      finally { clearTimeout(timer); }
    }
    if (netErr) throw new Error("Couldn't reach USDA — check your connection and try again.");
    if (r.status===429) throw new Error('Your USDA key is rate-limited this hour; try later.');
    if (!r.ok) throw new Error('USDA API '+r.status+(r.status===403?' — personal key rejected':''));
    d = await r.json();
  }
  const foods = (d.foods||[]).map(f => ({ id:f.fdcId, name:f.description, base:nutrientsFrom(f) }));
  const ranked = LedgerCore.rankFoods(foods, rankQuery, estKcal, p);
  if (ranked.length) _usdaCache.set(cacheKey, ranked);
  return ranked;
}
// Local reference records (home roti, paratha, ...) first, then remembered matches from
// the user's own history (skipped when opts.forceUSDA is set), then USDA. A USDA failure
// still returns local/remembered records when there are some, so common foods work offline.
async function foodSearch(query, estKcal, prep, opts){
  const o = opts || {};
  const local = LedgerCore.localCandidates(query, prep).map(f => Object.assign({}, f));
  if (!o.forceUSDA){
    const rem = rememberedCandidate(query, prep);
    if (rem && !local.some(f => normMatchKey(f.name) === normMatchKey(rem.name))){
      return local.concat([rem]);
    }
    if (local.length && !o.includeUSDA) return local;
  }
  let usda = [];
  try { usda = await usdaSearch(query, estKcal, prep); }
  catch(e){ if (!local.length) throw e; }
  return local.concat(usda);
}

// ---- Gemini model discovery ----
// Model names available to a key vary by account/region, so we can list them and
// auto-pick a working one rather than hardcoding a name that may be rejected.
async function listGeminiModels(){
  if (!hasGemini()) throw new Error('No Gemini key — add one in Settings.');
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?key='
    + encodeURIComponent(getKey(LS.gem)));
  if (!r.ok) throw new Error('Model list failed: Gemini API ' + r.status);
  const d = await r.json();
  return (d.models||[])
    .filter(m => (m.supportedGenerationMethods||[]).includes('generateContent'))
    .map(m => (m.name||'').replace(/^models\//,''))
    .filter(Boolean);
}
// Prefer the known-good default, then any newer flash-lite, and only then a full flash.
// flash-lite outranks flash deliberately: benchmarked on this app's own prompt, the lite
// tier matched the full tier on decomposition and per-100g estimates while running ~5x
// faster on far fewer tokens, and the full-flash models spend 1-2k thinking tokens per
// parse to no measurable benefit here. gemini-3.5-flash is excluded outright — it emits
// unbalanced JSON on this prompt (repairJson covers it, but don't pick it on purpose).
function pickModel(list){
  const ok = n => !/preview|thinking|image|tts|gemini-3\.5-flash$/.test(n);
  return list.find(n=>n==='gemini-3.5-flash-lite')
      || list.find(n=>/3\.\d.*flash-lite/.test(n) && ok(n))
      || list.find(n=>/flash-lite/.test(n) && ok(n))
      || list.find(n=>/flash/.test(n) && ok(n))
      || list.find(n=>/flash/.test(n))
      || list[0];
}

// ---- Gemini natural-language parse ----
// Returns items: {name, partOf, grams, weighed, est:{per-100g}}. Composite
// dishes are decomposed into base ingredients (USDA only has clean data for simple
// foods); partOf groups a dish's components in review. est is a fallback used only
// when USDA has no match — flagged so it never masquerades as authoritative.
function geminiGenerate(model, prompt, imageB64){
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/'
    + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(getKey(LS.gem));
  // Image (when present) goes first so the text reads as instructions about it.
  const parts = imageB64 ? [{inline_data:{mime_type:'image/jpeg', data:imageB64}}] : [];
  parts.push({text: prompt});
  return fetch(url, {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({
      contents:[{parts}],
      generationConfig:{ responseMimeType:'application/json', temperature:0 }
    })
  });
}
// ---- OpenRouter fallback (per-user key; free vision models, rotated on limits) ----
const OR_MODELS = ['google/gemini-2.0-flash-exp:free',
                   'qwen/qwen2.5-vl-72b-instruct:free',
                   'meta-llama/llama-3.2-11b-vision-instruct:free'];
async function openrouterGenerate(prompt, imageB64){
  let lastErr;
  for (const m of OR_MODELS){
    try {
      const content = imageB64
        ? [{type:'image_url', image_url:{url:'data:image/jpeg;base64,'+imageB64}}, {type:'text', text:prompt}]
        : prompt;
      const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method:'POST',
        headers:{Authorization:'Bearer '+getKey(LS.or), 'Content-Type':'application/json'},
        body: JSON.stringify({ model:m, messages:[{role:'user', content}],
          response_format:{type:'json_object'}, temperature:0 })
      });
      // Rate-limited or model gone/unsupported → try the next free model.
      if (r.status===429 || r.status===404 || r.status===400){ lastErr = new Error('OpenRouter '+r.status+' on '+m); continue; }
      if (!r.ok){ const t = await r.text().catch(()=> ''); throw new Error('OpenRouter '+r.status+' '+t.slice(0,120)); }
      const d = await r.json();
      const txt = d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content || '';
      if (!txt){ lastErr = new Error('empty response from '+m); continue; }
      return { txt, via: 'OpenRouter · '+m };
    } catch(e){ lastErr = e; }
  }
  throw lastErr || new Error('All OpenRouter models failed.');
}

let AI_VIA = '';                               // which provider/model handled the last parse
// One completion from whichever provider is configured — Gemini first (auto-detecting a
// replacement model once if the configured one has gone), OpenRouter as the fallback.
// Returns raw text; every caller does its own parsing and its own validation.
async function aiComplete(prompt, imageB64){
  if (!getKey('eatify_ai_disclosure_v1')) {
    const ok = await confirmSheet({
      title:'Use AI analysis?',
      body:'Eatify sends the meal or workout text you enter, plus an attached photo if present, to Google Gemini to interpret it. Your saved history and account data are not included.',
      confirmLabel:'Continue'
    });
    if (!ok) throw new Error('AI analysis cancelled. Manual logging is still available.');
    setKey('eatify_ai_disclosure_v1','accepted');
  }
  let hostedErr = null;
  try {
    const hosted = await hostedAI(prompt,imageB64,hasGemini()?getKey(LS.gem):'');
    AI_VIA = hosted.via || 'Hosted Gemini';
    showHostedQuota(hosted.quota,'AI analyses');
    return hosted.text;
  } catch(e) {
    hostedErr = e;
    if (!hasPersonalAI()) throw e;
  }
  let txt = '', gemErr = null;
  if (hasGemini()){
    try {
      let model = geminiModel();
      let r = await geminiGenerate(model, prompt, imageB64);
      // 404/400 → configured model not available for this key; auto-detect and retry once.
      if (r.status === 404 || r.status === 400) {
        const alt = pickModel(await listGeminiModels());
        if (!alt) throw new Error('No Gemini models support generateContent for this key.');
        setKey(LS.model, alt);
        const mf = document.getElementById('geminiModel'); if (mf) mf.value = alt;
        model = alt;
        r = await geminiGenerate(model, prompt, imageB64);
      }
      if (!r.ok){ const t = await r.text().catch(()=> ''); throw new Error('Gemini API '+r.status+' '+t.slice(0,140)); }
      const d = await r.json();
      txt = d.candidates && d.candidates[0] && d.candidates[0].content
        && d.candidates[0].content.parts && d.candidates[0].content.parts[0].text || '';
      if (!txt) throw new Error('Gemini returned no content (blocked or empty).');
      AI_VIA = 'Gemini · ' + model;
    } catch(e){ gemErr = e; txt = ''; }
  }
  if (!txt && hasOR()){
    const o = await openrouterGenerate(prompt, imageB64);   // throws if all models fail
    txt = o.txt; AI_VIA = o.via;
  }
  if (!txt) throw gemErr || hostedErr || new Error('No AI provider available.');
  return txt;
}
async function aiParse(text, imageB64){
  if (!hasAI()) throw new Error('No AI key — add a Gemini or OpenRouter key in Settings.');
  const photoClause = imageB64
    ? `A photo of the meal is attached. Identify every food visible in it and estimate each portion's grams from visual cues (plate size, utensils, typical serving volumes). The text below adds context or corrections — when it states an amount or names a food, the text wins over your visual guess. If the text is empty, work from the photo alone.\n`
    : '';
  const prompt =
`You convert a meal description into structured food items for a macro tracker.
${photoClause}
Break composite or prepared dishes (samosa, biryani, sandwich, burger, pizza slice, curry, paratha, wrap, etc.) into their base single-ingredient components — the nutrient database only has reliable data for simple ingredients, not assembled dishes. Each component gets its own estimated grams; the components of one dish should sum to roughly that dish's total weight. When a dish is fried, oily, or served in a curry or gravy, add a "cooking oil" component for the absorbed fat — with a realistic gram estimate, since this is the only place that fat gets counted.
Leave naturally single-ingredient foods (an egg, an apple, grilled chicken, rice, milk) as ONE item — never split those. Also keep everyday breads and flatbreads that the database stores as finished items — chapati, roti, naan, tortilla, pita, plain bread, idli, dosa — as ONE item under their common name (e.g. "chapati", "roti"); do NOT split those into flour and water.
Never output water, ice, plain black coffee or unsweetened tea, or any other zero-calorie liquid as an item — they carry no macros and only distort the totals.
When no weight is given, use these cooked weights for Pakistani servings unless the text or photo says otherwise: 1 home roti 50 g, 1 tandoori roti or naan 120 g, 1 paratha 120 g, 1 katori of daal or salan 150 g, 1 plate of rice, pulao or biryani 300 g, 1 cup of chai 100 g whole milk plus 8 g sugar (no sugar if the user says without), 1 cake rusk 15 g, 1 egg 50 g. Multiply by the count stated.
Return JSON: {"items":[{"name":<short generic single-ingredient name good for a USDA database search>,`+
`"partOf":<the dish this component came from, or "" if it was logged as a plain food>,`+
`"grams":<number, estimate a realistic portion if none is stated>,`+
`"weighed":<boolean, true ONLY if the user gave an explicit weight/measure for THIS component; a decomposed guess is false>,`+
`"state":<"cooked" | "raw" | "dry" | "unknown": the state THIS component's grams refer to. "cooked" when the user says the weight is after cooking or the food is served cooked (cooked dal, boiled rice); "raw"/"dry" only when the user says so (raw chicken, dry lentils, uncooked rice); otherwise "unknown">,`+
`"addedFat":<"none" | "some" | "unknown": "none" when the user says no oil/ghee/butter or plain/dry-cooked; "some" when they mention ghee, butter or oil on or in THIS item, or it is fried; otherwise "unknown">,`+
`"freeSugarFrac":<0 to 1: the share of THIS food's sugar that is FREE sugar (added sugar, plus sugar in honey, syrup and fruit juice) under the WHO definition. 0 for whole fruit, vegetables and plain milk or yogurt whose sugar is all intrinsic; 1 for table sugar, sweets, chocolate, soft drinks, juice and syrups; a value in between for a sweetened or mixed food>,`+
`"est":{"kcal":<per 100g>,"p":<protein g per 100g>,"f":<fat g per 100g>,"c":<carb g per 100g>}}]}.
"est" is your best per-100g estimate, used only as a fallback. Output JSON only, no prose.
Meal: """${text}"""`;

  const txt = await aiComplete(prompt, imageB64);

  // Models are flaky with strict JSON mode — free ones wrap it in prose, and some paid ones
  // (measured: gemini-3.5-flash) end an otherwise perfect reply one closing brace short.
  // repairJson balances the brackets rather than regex-slicing, which handles both.
  let parsed;
  try { parsed = JSON.parse(txt); }
  catch(e){
    parsed = LedgerCore.repairJson(txt);
    if (!parsed) throw new Error('Could not parse AI JSON.');
  }
  const items = Array.isArray(parsed) ? parsed : (parsed.items || []);
  if (!items.length) throw new Error('No foods recognised.');
  // Safety net: some models still emit a plain-water/ice component despite the prompt.
  // It carries no macros yet USDA matches "water" to a spurious ~40 kcal entry — drop it.
  const cleaned = items.filter(it => {
    const n = String(it && it.name || '').trim().toLowerCase();
    const estK = it && it.est && +it.est.kcal;
    const zeroLiquid = /^(water|ice|iced water|plain water|tap water|cold water|hot water)$/.test(n)
      || (/\bwater\b/.test(n) && (!estK || estK < 5));   // "rose water" etc. with ~0 kcal
    return !zeroLiquid;
  });
  return LedgerCore.normalizeDishComponents(cleaned.length ? cleaned : items);
}

// ---- Supplement label parse: photo or text → per-dose elemental micronutrients ----
// The same AI plumbing the meal parser uses, pointed at a Supplement Facts panel. The model
// returns per-DOSE amounts keyed to the app's micronutrient registry, in each nutrient's own
// unit, and — crucially — the ELEMENTAL amount for minerals (250 mg calcium, not the 1200 mg
// of calcium citrate on the label). Returns {name, dose, micros:{key:amount}}; every number
// is shown for confirmation before it is saved, so a misread never lands silently.
function suppMicroTable(){
  return LedgerCore.MICRO_REF.map(m => `"${m.key}" = ${m.name} (${m.unit})`).join(', ');
}
async function aiParseSupplement(text, imageB64){
  if (!hasAI()) throw new Error('No AI key — add a Gemini or OpenRouter key in Settings.');
  const photoClause = imageB64
    ? `A photo of the supplement label / Supplement Facts panel is attached. Read the nutrients and amounts from it. The text below adds context or corrections and wins over the image where they disagree.\n`
    : '';
  const prompt =
`You read a dietary supplement label and return the micronutrients ONE serving (one dose) delivers, for a nutrient tracker.
${photoClause}
Only use these nutrient keys, each in the stated unit: ${suppMicroTable()}.
For MINERALS give the ELEMENTAL amount the body counts, not the weight of the salt: e.g. 1200 mg of "calcium citrate" is about 250 mg of elemental calcium (citrate ~21%), 500 mg "magnesium oxide" is ~300 mg magnesium (~60%), "ferrous sulfate 325 mg" is ~65 mg iron (~20%). If the label already states an elemental amount (most Supplement Facts panels do, e.g. "Calcium 250 mg"), use that number directly and do not convert again.
Give the amount for ONE serving as directed on the label (if the serving size is 2 tablets, report the amount in 2 tablets). Convert IU to metric where needed: vitamin D 40 IU = 1 µg, vitamin E 1 IU ≈ 0.67 mg (natural) — use 0.9 mg (synthetic) only if the label says dl-alpha. Ignore ingredients that are not in the key list above (herbs, probiotics, amino acids, proprietary blends).
Return JSON only, no prose: {"name":<short supplement name>,"dose":<serving size as written, e.g. "2 tablets" or "">,"micros":{<key>:<number in that key's unit>, ...}}. Omit any nutrient the label does not list. If nothing on the label maps to a key, return an empty micros object.
Label text: """${text || ''}"""`;

  const txt = await aiComplete(prompt, imageB64);
  let parsed;
  try { parsed = JSON.parse(txt); }
  catch(e){ parsed = LedgerCore.repairJson(txt); if (!parsed) throw new Error('Could not parse the AI reply.'); }
  const micros = {};
  const raw = (parsed && parsed.micros) || {};
  LedgerCore.MICRO_KEYS.forEach(k => {
    const v = +raw[k];
    if (v > 0) micros[k] = v;                          // registry keys only; positive values only
  });
  return { name: String((parsed && parsed.name) || '').trim(),
           dose: String((parsed && parsed.dose) || '').trim(),
           micros };
}

// ---- PENDING (AI review) ----
// Resolve a pending item's active choice (a USDA candidate or the AI estimate).
function pendResolve(p){
  // Carry the AI's free-sugar read onto whichever base wins (USDA or estimate), without
  // mutating the shared candidate — computeEntry reads base.freeFrac to split free from total.
  const withFrac = b => (p.freeFrac==null ? b : Object.assign({}, b, {freeFrac: p.freeFrac}));
  if (p.sel==='est' || !p.candidates.length)
    return {base: withFrac(p.estBase || {kcal:0,p:0,f:0,c:0}), source:'AI est', label: p.name};
  const c = p.candidates[+p.sel.slice(1)] || p.candidates[0];
  return {base: withFrac(c.base), source: c.src || 'USDA', label: c.name, id: c.id};
}
// What the review compares a match against: the parser's words, not a re-search term.
function pendSaid(p){ return p.said || p.name; }
// Foods that are essentially always eaten cooked. USDA's ranker favours the raw entry
// (it is shorter, and `raw` scores a bonus that exists to prefer plain fruit and veg
// over juice and powder), so these silently resolve to the uncooked form — which for
// anything that loses water in the pan is a real undercount per gram.
const COOKED_STAPLES = /\b(chicken|beef|mutton|lamb|pork|turkey|fish|prawn|shrimp|mince|keema|rice|pasta|spaghetti|macaroni|noodle|lentil|daal|dal|chickpea|chana|rajma|bean|potato|egg|oat)\b/i;
function pendWarn(p){
  const r = pendResolve(p);
  if (r.source==='AI est') return '';
  // Identity and completeness come first: a wrong food with the right calories is the
  // failure the calorie check below cannot see.
  const issue = LedgerCore.identityIssue(r.label, p.name);
  if (issue) return `${issue} — pick another match, re-search, or use the AI estimate`;
  if (r.base && r.base.incomplete)
    return `this record is missing ${(r.base._missing||[]).join(', ')} — its numbers are incomplete; pick another match or use the AI estimate`;
  if (p.estBase && p.estBase.kcal>0 &&
      Math.abs(r.base.kcal - p.estBase.kcal)/p.estBase.kcal > 0.25)
    return `${r.source} ${Math.round(r.base.kcal)} vs AI est ${Math.round(p.estBase.kcal)} kcal/100g — check the match`;
  // Not an error — weighing raw and cooking it is perfectly valid, and the app cannot
  // know which you did. So this says what was matched and leaves the call to you.
  if (/\braw\b/i.test(r.label||'') && COOKED_STAPLES.test(p.name||'') && !(p.prep && /raw|dry/.test(p.prep.state)))
    return `matched the RAW entry — if you weighed this cooked, search for the cooked form`;
  return '';
}
// Capture live input state back into `pending` so a re-render doesn't lose edits.
function syncPendingFromDOM(){
  pending.forEach((p,i)=>{
    const g=document.getElementById('pg'+i); if(g && g.value!=='') p.grams=parseFloat(g.value);
    const s=document.getElementById('ps'+i); if(s) p.include=s.checked;
    const w=document.getElementById('pw'+i); if(w) p.weighed=w.checked;
    const f=document.getElementById('pf'+i); if(f) p.sel=f.value;
  });
}
// Aggregate what the currently-selected pending items would contribute if added —
// runs the same computeEntry (penalties and all) so the preview matches the ledger.
function pendingTotals(){
  return pending.reduce((t,p)=>{
    if (!p.include || !p.grams || p.grams<=0) return t;
    const r = pendResolve(p);
    const e = computeEntry(p.name, p.grams, p.weighed, r.base, r.source);
    t.kcal+=e.kcal; t.p+=e.p; t.f+=e.f; t.c+=e.c; t.n++;
    return t;
  }, {kcal:0,p:0,f:0,c:0,n:0});
}
// One pending item's own macro contribution at its current grams/selection — the same
// computeEntry the ledger and the overall summary use, so the per-item line reconciles
// with the total. Shown even when the item is unchecked (its would-be contribution).
function pendItemMacroStr(p){
  const g = +p.grams || 0;
  if (!g || g <= 0) return '—';
  const r = pendResolve(p);
  const e = computeEntry(p.name, g, p.weighed, r.base, r.source);
  return `${Math.round(e.kcal)} kcal · ${e.p.toFixed(1)}P · ${e.f.toFixed(1)}F · ${e.c.toFixed(1)}C`;
}
// Refresh just the per-item macro lines (grams typing keeps focus, so no full rebuild).
function updatePendItemMacros(){
  pending.forEach((p,i)=>{
    const el = document.getElementById('pm'+i);
    if (!el) return;
    const g = +p.grams || 0;
    el.textContent = pendItemMacroStr(p);
    el.classList.toggle('zero', !(g > 0) || !p.include);
  });
}
function pendSummaryHTML(){
  const t = pendingTotals();
  if (!t.n) return `<div class="pend-summary"><span class="ink-dim">Nothing selected.</span></div>`;
  const after = totals().kcal + t.kcal;
  const st = corridorState(after);
  // Only a projection that lands out of tolerance is coloured — landing inside
  // the corridor is the expected outcome and reads in plain chalk.
  const tone = st.key === 'breach' ? 'var(--hot)' : st.key === 'under' ? 'var(--brass)' : 'var(--chalk)';
  return `<div class="pend-summary">
    <div class="ps-row"><span>This meal · ${t.n} item${t.n>1?'s':''}</span>
      <span class="ps-macros"><b>${Math.round(t.kcal)}</b> kcal · <b>${t.p.toFixed(0)}</b>P · <b>${t.f.toFixed(0)}</b>F · <b>${t.c.toFixed(0)}</b>C</span></div>
    <div class="ps-row ps-day"><span>Day after adding</span>
      <span><b style="color:${tone}">${Math.round(after)}</b> / ${Math.round(FLOOR)}–${Math.round(CEIL)} kcal · ${st.label}</span></div>
  </div>`;
}
function updatePendSummary(){
  const el = document.getElementById('pendSummaryWrap');
  if (el) el.innerHTML = pendSummaryHTML();
}

// One reviewable ingredient card. `i` is the pending index — its DOM ids stay stable
// regardless of grouping so syncPendingFromDOM keeps working by index.
function renderPendItem(p, i){
  const r = pendResolve(p);
  const badge = `<span class="badge ${r.source==='AI est'?'est':'usda'}">${escapeHtml(r.source)}</span>`;
  const kc = Math.round(r.base.kcal||0);
  // Each option says when it is a different food or an incomplete record, so a manual
  // pick of one is a choice made knowingly rather than a silent default.
  const optNote = c => LedgerCore.identityIssue(c.name, p.name) ? ' · different food?'
    : (c.base && c.base.incomplete) ? ' · incomplete' : '';
  const opts = p.candidates.map((c,idx)=>
    `<option value="u${idx}" ${p.sel==='u'+idx?'selected':''}>${escapeHtml(c.name)} · ${Math.round(c.base.kcal)} kcal/100g${optNote(c)}${c.src?' · '+escapeHtml(c.src):''}</option>`).join('')
    + (p.estBase ? `<option value="est" ${p.sel==='est'?'selected':''}>AI estimate · ${Math.round(p.estBase.kcal)} kcal/100g</option>` : '');
  const picker = (p.candidates.length || p.estBase)
    ? `<select id="pf${i}" style="margin-top:6px;font-size:var(--fs-1)">${opts}</select>` : '';
  const warn = pendWarn(p);
  const needsOpen = !!(warn || r.source === 'AI est' || p._expanded);
  const warnLine = warn ? `<div class="tactical bad" style="margin-top:6px;font-size:var(--fs-1);padding-left:8px">${escapeHtml(warn)}</div>` : '';
  const qv = (p.name||'').replace(/"/g,'&quot;');
  // "You said X → matched Y": the match is shown as a claim to check, not a fact. A
  // database badge says where the numbers came from, never that the match is right,
  // so nothing here is labelled verified.
  const prepBits = [];
  if (p.prep && p.prep.state && p.prep.state!=='unknown') prepBits.push(p.prep.state);
  if (p.prep && p.prep.addedFat==='none') prepBits.push('no added fat');
  if (p.prep && p.prep.addedFat==='some') prepBits.push('with added fat');
  const matchLine = `<div class="pend-match">You said <b>${escapeHtml(pendSaid(p))}</b>${prepBits.length?` <span class="ink-dim">(${escapeHtml(prepBits.join(', '))})</span>`:''}
    → ${r.source==='AI est'
      ? '<b>AI estimate</b> <span class="ink-dim">· no database record used</span>'
      : `<b>${escapeHtml(r.label)}</b> <span class="ink-dim">· ${escapeHtml(r.source)} · approximate match</span>`}</div>`;
  return `<div class="pend-item">
    <div class="pend-top">
      <input type="checkbox" id="ps${i}" ${p.include?'checked':''} style="width:auto">
      <span class="pname">${badge} ${escapeHtml(p.name)} <span style="color:var(--graphite);font-family:var(--data);font-size:var(--fs-1)">${kc} kcal/100g</span></span>
      <input type="number" id="pg${i}" value="${Math.round(p.grams)}" min="0" step="1" title="grams">
    </div>
    ${matchLine}
    <div class="pend-macros num ${(+p.grams>0 && p.include)?'':'zero'}" id="pm${i}">${pendItemMacroStr(p)}</div>
    <div class="pend-tog">
      <label class="chk"><input type="checkbox" id="pw${i}" ${p.weighed?'checked':''}> weighed</label>
    </div>
    <details class="pend-alt"${needsOpen ? ' open' : ''} data-palt="${i}">
      <summary>Change match</summary>
      ${picker}
      <div class="pend-research">
        <input type="text" id="pq${i}" value="${qv}" placeholder="wrong match? type a better USDA term">
        <button class="sm ghost" data-research="${i}" title="Search USDA for this term">&#8635;</button>
      </div>
    </details>
    ${warnLine}
  </div>`;
}
// Re-run a USDA search for one component with a user-supplied term — the fix when the
// AI's search word matched the wrong food (e.g. "maida" → wheat flour, not all-purpose).
let _pendingGen = 0;
async function researchPending(i){
  const gen = _pendingGen;
  const target = pending[i];
  if (!target) return;
  const inp = document.getElementById('pq'+i);
  const q = (inp && inp.value || '').trim();
  if (!q) return;
  syncPendingFromDOM();                              // keep other edits (grams, toggles, picks)
  target._expanded = true;
  const btn = document.querySelector(`[data-research="${i}"]`);
  if (btn){ btn.disabled = true; btn.innerHTML = '<span class="spin"></span>'; }
  try {
    const est = target.estBase && target.estBase.kcal;
    const cands = (await foodSearch(q, est, target.prep, { forceUSDA: true })).slice(0,6);
    if (gen !== _pendingGen || pending[i] !== target) return;
    if (cands.length){
      target.candidates = cands; target.name = q;
      // An explicit search still keeps the first record, unless it is a different food or incomplete.
      target.sel = LedgerCore.defaultSelection(cands, 0, LedgerCore.foodPin(q), q, target.prep || {});
    }
    else if (btn){ btn.disabled = false; btn.textContent = '∅'; return; }
  } catch(e){ if (gen === _pendingGen && btn){ btn.disabled = false; btn.textContent = '!'; } return; }
  renderPending();
}
function renderPending(){
  const wrap = document.getElementById('pending');
  if (!pending.length){ wrap.innerHTML=''; syncComposerTray(); return; }
  // Order into blocks: each dish (non-empty partOf) collects its components in first-seen
  // order; plain foods are their own singleton blocks. Ids stay keyed on the pending index.
  const blocks = [], seen = {};
  pending.forEach((p,i)=>{
    const dish = p.partOf || '';
    if (dish){
      if (seen[dish]==null){ seen[dish]=blocks.length; blocks.push({dish, idxs:[i]}); }
      else blocks[seen[dish]].idxs.push(i);
    } else blocks.push({dish:'', idxs:[i]});
  });
  const included = pending.filter(p => p.include);
  const allWeighed = included.length > 0 && included.every(p => p.weighed);
  wrap.innerHTML = blocks.map((b, bi)=>{
    const items = b.idxs.map(i=>renderPendItem(pending[i], i)).join('');
    if (!b.dish) return items;
    const gTotal = b.idxs.reduce((s,i)=> s + (pending[i].include ? (+pending[i].grams||0) : 0), 0);
    return `<div class="pend-group">
      <div class="pend-group-head"><span>🍽️ ${escapeHtml(b.dish)} <small class="pgh-meta">${b.idxs.length} item${b.idxs.length>1?'s':''}</small></span>
        <span class="pgh-scale"><input type="number" class="pgh-total" data-dish-scale="${bi}" value="${Math.round(gTotal)}" min="1" step="1" title="Edit total dish weight to scale all ingredients" aria-label="Total grams for ${escapeAttr(b.dish)}"><span>g</span></span></div>
      ${items}
    </div>`;
  }).join('')
  // Totals and the two verdict buttons stay pinned to the foot of the tray: with
  // a dish split into eight ingredients, "what will this do to my day" and "add
  // it" must not be something you have to scroll a list to reach.
  + `<div class="pend-foot">
       <div id="pendSummaryWrap"></div>
       <label class="chk pend-allw"><input type="checkbox" id="pendAllWeighed"${allWeighed?' checked':''}> All weighed</label>
       <div class="footer-actions">
         <button id="addPendingBtn">Add selected to ledger</button>
         <button class="ghost" id="discardBtn">Discard</button>
       </div>
     </div>`;
  updatePendSummary();
  document.getElementById('addPendingBtn').onclick = commitPending;
  document.getElementById('discardBtn').onclick = clearParseReview;
  const allWCb = document.getElementById('pendAllWeighed');
  if (allWCb) allWCb.onchange = ()=>{
    syncPendingFromDOM();
    pending.forEach(p=>{ if (p.include) p.weighed = allWCb.checked; });
    renderPending();
  };
  wrap.querySelectorAll('details[data-palt]').forEach(det=>{
    det.addEventListener('toggle', ()=>{
      const idx = +det.dataset.palt;
      if (pending[idx]) pending[idx]._expanded = det.open;
    });
  });
  // Dish-total scaler: proportionally scales all included ingredients in the dish block.
  const scaleDish = inp => {
    const bi = +inp.dataset.dishScale;
    const b = blocks[bi];
    if (!b) return;
    const newTotal = +inp.value;
    if (!(newTotal > 0)) return;
    syncPendingFromDOM();
    const incIdxs = b.idxs.filter(i => pending[i].include);
    const oldTotal = incIdxs.reduce((s, i)=> s + (+pending[i].grams || 0), 0);
    if (!(oldTotal > 0)) return;
    incIdxs.forEach(i=>{
      pending[i].grams = Math.max(1, Math.round((+pending[i].grams || 0) * newTotal / oldTotal));
      const gEl = document.getElementById('pg' + i);
      if (gEl) gEl.value = pending[i].grams;
    });
    updatePendItemMacros();
    updatePendSummary();
  };
  wrap.querySelectorAll('[data-dish-scale]').forEach(inp=>{
    inp.addEventListener('change', ()=> scaleDish(inp));
    inp.addEventListener('keydown', ev=>{ if (ev.key === 'Enter'){ ev.preventDefault(); scaleDish(inp); inp.blur(); } });
  });
  wrap.querySelectorAll('[data-research]').forEach(btn=>{
    btn.onclick = ()=> researchPending(+btn.dataset.research);
  });
  wrap.querySelectorAll('input[id^="pq"]').forEach(inp=>{
    inp.addEventListener('keydown', ev=>{ if (ev.key==='Enter'){ ev.preventDefault(); researchPending(+inp.id.slice(2)); } });
  });
  // Live totals: typing grams updates just the summary (keeps focus); a discrete toggle
  // or candidate swap rebuilds the list. The re-search term box and dish scaler are exempt
  // from rebuilds so an in-progress edit isn't wiped.
  wrap.oninput  = ev => {
    if (ev.target.id && ev.target.id.startsWith('pq')) return;
    if (ev.target.classList && ev.target.classList.contains('pgh-total')) return;
    syncPendingFromDOM(); updatePendItemMacros(); updatePendSummary();
  };
  // Don't rebuild DOM on grams input blur (pg*), re-search (pq*), or dish scaler so clicks aren't swallowed.
  wrap.onchange = ev => {
    if (ev.target.id && (ev.target.id.startsWith('pq') || ev.target.id.startsWith('pg') || ev.target.id === 'pendAllWeighed')) return;
    if (ev.target.classList && ev.target.classList.contains('pgh-total')) return;
    syncPendingFromDOM(); renderPending();
  };
  syncComposerTray();
}
// Put the composer back to a bare input: no status, no list, tray closed.
function clearParseReview(){
  _pendingGen++;
  pending = [];
  setStatus(document.getElementById('parseStatus'), '');
  renderPending();
}
function commitPending(){
  syncPendingFromDOM();
  const targetDate = VIEW_DATE;
  const before = ledger.slice();
  const addedIds = [];
  let added = 0;
  pending.forEach(p=>{
    if (!p.include || !p.grams || p.grams<=0) return;
    const r = pendResolve(p);
    const name = r.source!=='AI est' ? r.label : p.name;   // log under the real matched food name
    registerFood(name, r.base, r.source);
    const e = computeEntry(name, p.grams, p.weighed, r.base, r.source, p.partOf);
    // What was asked for and what it was matched to. The ledger kept neither before, so
    // a wrong match could not be traced back to the parser, the resolver or a manual pick.
    e.match = { said: pendSaid(p), query: p.name, src: r.source };
    if (r.id != null) e.match.id = r.id;
    if (p.prep) e.match.prep = p.prep;
    pushEntry(e);
    if (e._id) addedIds.push(e._id);
    added++;
  });
  // Nothing to add means the review isn't finished — keep the list up, or the
  // advice to tick an item would be about a list that just vanished.
  if (!added){
    toast('Nothing selected — tick at least one item and give it grams.', { tone:'warn' });
    return;
  }
  clearParseReview();
  haptic(); save(); render();
  document.getElementById('nlInput').value = '';
  autoGrow();                                  // collapse the composer back to one line
  setMealPhoto(null);
  toast(`Logged ${added} ${added === 1 ? 'item' : 'items'}`,
    { undo: ()=>{
      const now = new Date().toISOString();
      addedIds.forEach(id => tombstoneEntry(targetDate, id, now));
      if (VIEW_DATE === targetDate){ ledger = before; save(); render(); }
      else {
        const drop = new Set(addedIds);
        let arr = []; try { arr = JSON.parse(localStorage.getItem('ledger_' + targetDate) || '[]'); } catch(err){}
        try { localStorage.setItem('ledger_' + targetDate, JSON.stringify(arr.filter(x => !x || !drop.has(x._id)))); } catch(err){}
        stampSyncMeta(targetDate); scheduleSync();
      }
    } });
}

// ---- Meal photo: downscaled client-side, sent to Gemini alongside the text ----
let mealPhotoB64 = null;                       // base64 JPEG body (no data: prefix), or null
function setMealPhoto(b64, label){
  mealPhotoB64 = b64;
  const chip = document.getElementById('photoChip');
  chip.hidden = !b64;
  if (b64){
    document.getElementById('photoThumb').src = 'data:image/jpeg;base64,' + b64;
    document.getElementById('photoName').textContent = label || 'meal photo';
  }
}
// Longest edge ≤1024px, JPEG q0.8 — small enough to inline, detailed enough to count rotis.
// Round-tripping through canvas also strips EXIF/location metadata before upload.
function shrinkImage(file){
  return new Promise((res, rej)=>{
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = ()=>{
      URL.revokeObjectURL(url);
      const scale = Math.min(1, 1024 / Math.max(img.width, img.height));
      const cv = document.createElement('canvas');
      cv.width = Math.round(img.width * scale); cv.height = Math.round(img.height * scale);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      res(cv.toDataURL('image/jpeg', 0.8).split(',')[1]);
    };
    img.onerror = ()=>{ URL.revokeObjectURL(url); rej(new Error('Could not read that image.')); };
    img.src = url;
  });
}
document.getElementById('photoBtn').onclick = ()=> document.getElementById('photoFile').click();
document.getElementById('galleryBtn').onclick = ()=> document.getElementById('photoGallery').click();
document.getElementById('photoClear').onclick = ()=> setMealPhoto(null);
// Shared by both the camera and gallery inputs — same downscale/attach path.
async function handlePhotoPick(ev){
  const file = ev.target.files[0]; ev.target.value = '';
  if (!file) return;
  const status = document.getElementById('parseStatus');
  try { setMealPhoto(await shrinkImage(file), file.name); setStatus(status, 'Photo attached — add notes if you like, then Parse meal.'); }
  catch(e){ setStatus(status, e.message, 'bad'); }
  syncComposerTray();
}
document.getElementById('photoFile').onchange = handlePhotoPick;
document.getElementById('photoGallery').onchange = handlePhotoPick;

// Build a searchable catalog of local foods for the deterministic fast-path before AI.
function buildLocalMealCatalog(){
  const list = [];
  const seen = new Set();
  const push = rec => {
    if (!rec || !rec.base || !rec.fullName) return;
    const k = normMatchKey(rec.fullName) + '|' + normMatchKey(rec.name || '');
    if (seen.has(k)) return;
    seen.add(k);
    list.push(rec);
  };
  if (typeof freqFoodsNow === 'function'){
    freqFoodsNow().forEach(f => push({ name: f.name, fullName: f.fullName, base: f.items[0].base, source: f.items[0].source || 'DB', words: f.words || [], count: f.count || 0 }));
  }
  rememberedMap().forEach((rec, key) => {
    push({ name: LedgerCore.shortFoodName(rec.name) || rec.name, fullName: rec.name, base: rec.base, source: rec.src || 'DB', words: [key], count: 1 });
  });
  try {
    templates().forEach(t => {
      if (t && t.name && Array.isArray(t.items) && t.items.length === 1 && t.items[0].base){
        push({ name: t.name, fullName: t.items[0].name, base: t.items[0].base, source: t.items[0].source || 'DB', words: [t.name], count: 2 });
      }
    });
  } catch(e){}
  Object.keys(foodBase).forEach(name => {
    push({ name: LedgerCore.shortFoodName(name) || name, fullName: name, base: foodBase[name], source: foodSource[name] || 'DB', words: [], count: 0 });
  });
  return list;
}

// AI meal parse → resolve each item concurrently against local cache / USDA, else AI estimate.
async function runAiMealParse(text, photoB64){
  const status = document.getElementById('parseStatus');
  busy(status, photoB64 ? 'Reading photo with AI…' : 'Parsing with AI…');
  syncComposerTray();
  const btn = document.getElementById('parseBtn'); btn.disabled = true;
  try {
    const items = await aiParse(text, photoB64);
    busy(status, `Parsed ${items.length} item(s). Resolving nutrients…`);
    pending = await Promise.all(items.map(async it => {
      const estBase = (it.est && it.est.kcal!=null)
        ? {kcal:+it.est.kcal||0, p:+it.est.p||0, f:+it.est.f||0, c:+it.est.c||0} : null;
      const prep = {
        state: ['cooked','raw','dry'].includes(it.state) ? it.state : 'unknown',
        addedFat: ['none','some'].includes(it.addedFat) ? it.addedFat : 'unknown'
      };
      let candidates = [];
      if (it.name){
        try {
          candidates = hasUSDA()
            ? (await foodSearch(it.name, estBase && estBase.kcal, prep)).slice(0,6)
            : LedgerCore.localCandidates(it.name, prep).map(f => Object.assign({}, f));
        } catch(e){ /* fall back to AI estimate */ }
      }
      return {
        name: it.name || 'unknown',
        said: it.name || 'unknown',              // the parser's words; kept when a re-search renames the item
        prep,
        partOf: (it.partOf || '').trim(),         // dish this component was split from ('' = plain food)
        grams: Number(it.grams) || 0,
        weighed: !!it.weighed,
        // Share of this food's sugar that is free/added (AI's read); null → name heuristic later.
        freeFrac: (it.freeSugarFrac==null || it.freeSugarFrac==='') ? null : Math.max(0, Math.min(1, +it.freeSugarFrac || 0)),
        candidates, estBase,
        sel: LedgerCore.defaultSelection(candidates, estBase && estBase.kcal, LedgerCore.foodPin(it.name), it.name, prep),
        include: true
      };
    }));
    const nDb = pending.filter(p=>p.sel!=='est').length;
    setStatus(status, `${pending.length} item${pending.length>1?'s':''} via ${AI_VIA} · ${nDb} database match${nDb===1?'':'es'}, ${pending.length-nDb} AI-estimated`);
    setMealPhoto(null);                        // consumed — don't leak into the next parse
    renderPending();                           // opens the tray under the bar; no page jump
  } catch(err){
    setStatus(status, err.message, 'bad');
    pending = []; renderPending();
  } finally { btn.disabled = !hasAI(); }
}

document.getElementById('parseBtn').onclick = async ()=>{
  const text = document.getElementById('nlInput').value.trim();
  const status = document.getElementById('parseStatus');
  if (!text && !mealPhotoB64){ document.getElementById('nlInput').focus(); return; }
  closeComposerMenu();
  // Local fast-path: explicit-weight known foods resolve instantly without AI or network.
  if (!mealPhotoB64 && text){
    const localItems = LedgerCore.parseLocalMeal(text, buildLocalMealCatalog());
    if (localItems && localItems.length){
      pending = localItems.map(it => ({
        name: it.name,
        said: it.said,
        prep: { state: 'unknown', addedFat: 'unknown' },
        partOf: '',
        grams: it.grams,
        weighed: true,
        freeFrac: null,
        candidates: [{ name: it.name, base: it.base, src: it.source || 'DB' }],
        estBase: null,
        sel: 'u0',
        include: true,
        _localFast: true
      }));
      status.hidden = false;
      status.className = 'tactical good';
      status.innerHTML = `Resolved locally · ${localItems.length} item${localItems.length===1?'':'s'} — no AI or network used `
        + `<button type="button" class="sm ghost" id="askAiInsteadBtn" style="margin-left:6px">Ask AI instead</button>`;
      announce(`Resolved ${localItems.length} items locally`);
      renderPending();
      const aiInstead = document.getElementById('askAiInsteadBtn');
      if (aiInstead) aiInstead.onclick = ()=> runAiMealParse(text, null);
      return;
    }
  }
  await runAiMealParse(text, mealPhotoB64);
};

document.getElementById('addBtn').onclick = ()=>{
  const name = document.getElementById('food').value;
  const grams = parseFloat(document.getElementById('grams').value);
  if (!grams || grams<=0){ document.getElementById('grams').focus(); return; }
  const base = getBase(name);
  if (!base){ toast(`No nutrition data found for “${name}”.`, { tone:'warn' }); return; }
  const targetDate = VIEW_DATE;
  const e = computeEntry(name, grams,
    document.getElementById('weighed').checked,
    base, foodSource[name] || 'DB');
  pushEntry(e);
  document.getElementById('grams').value='';
  clearProjection(); haptic();
  save(); render();
  toast(`Logged ${e.name} · ${grams}g`,
    { undo: ()=>{
      tombstoneEntry(targetDate, e._id);
      if (VIEW_DATE === targetDate){ ledger = ledger.filter(x => x !== e && (!e._id || x._id !== e._id)); save(); render(); }
      else {
        let arr = []; try { arr = JSON.parse(localStorage.getItem('ledger_' + targetDate) || '[]'); } catch(err){}
        try { localStorage.setItem('ledger_' + targetDate, JSON.stringify(arr.filter(x => !x || x._id !== e._id))); } catch(err){}
        stampSyncMeta(targetDate); scheduleSync();
      }
    } });
};

// Keyboard: Enter logs / searches. In the composer Enter sends, the way a chat
// bar does; Shift+Enter is the newline.
document.getElementById('grams').addEventListener('keydown', e=>{ if (e.key==='Enter') document.getElementById('addBtn').click(); });
document.getElementById('usdaSearch').addEventListener('keydown', e=>{ if (e.key==='Enter') document.getElementById('usdaBtn').click(); });
document.getElementById('nlInput').addEventListener('keydown', e=>{
  if (e.key !== 'Enter' || e.shiftKey) return;
  e.preventDefault();
  document.getElementById('parseBtn').click();
});
