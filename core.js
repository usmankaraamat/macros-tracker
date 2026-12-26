// core.js — Ledger's deterministic math, extracted so it can be locked by tests.
// No DOM, no globals, no side effects: every function takes its inputs explicitly.
// Loads as a plain <script> in the app (exposes window.LedgerCore) and is require()-able
// under Node, so the same code the app runs is the code the tests exercise.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LedgerCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---- USDA energy pick ----------------------------------------------------
  // Per-100g nutrients keyed by USDA nutrient number: 208 kcal, 203 protein,
  // 204 fat, 205 carb, 301 calcium(mg), 305 phosphorus(mg), 957/958 Atwater, 268 kJ.
  function nutrientsFrom(food) {
    const m = {};
    (food.foodNutrients || []).forEach(n => {
      const num = n.nutrientNumber || (n.nutrient && n.nutrient.number);
      if (num != null) m[String(num)] = n.value != null ? n.value : (n.amount || 0);
    });
    const g = num => Number(m[num] || 0);
    const has = num => Object.prototype.hasOwnProperty.call(m, String(num));
    // Carbohydrate: total by difference (#205), else by summation (#205.2, which some
    // Foundation foods ship instead). Starch alone is not total carbohydrate, so it is
    // never used as a stand-in.
    const hasC = has('205') || has('205.2');
    const p = g('203'), f = g('204'), c = has('205') ? g('205') : g('205.2');
    // A record missing protein, fat or carbohydrate is incomplete, not "zero carbs".
    // "Beans, Dry, Dark Red Kidney (0% moisture)" (FDC 747440) has no #205 and no energy
    // at all; reading the gaps as zero produced 0 g carbs and 115 kcal (protein and fat
    // only). Incomplete records are flagged so they are never picked by default.
    const missing = [];
    if (!has('203')) missing.push('protein');
    if (!has('204')) missing.push('fat');
    if (!hasC) missing.push('carbs');
    // Prefer Atwater factors (reliable on Foundation foods) over #208, which USDA
    // sometimes ships as a bogus low placeholder — e.g. "Potatoes, gold, raw" reports
    // #208 = 5 kcal while #957 = 73.5. Fall back to #208, then kJ. Finally, if the
    // chosen value is implausibly low versus the macro-derived estimate, trust macros.
    let kcal = g('957') || g('958') || g('208') || (g('268') ? g('268') / 4.184 : 0);
    if (!(kcal > 0)) missing.push('energy');
    const est = 4 * c + 4 * p + 9 * f;
    if (est > 0 && kcal < est * 0.5) kcal = est;
    // Micronutrients (per 100g), keyed by USDA nutrient number:
    //   291 fiber(g) · 269 sugars(g) · 307 sodium · 306 potassium · 301 calcium ·
    //   304 magnesium · 303 iron · 309 zinc (mg) · 401 vitamin C(mg) · 328 vitamin D(µg).
    // Fat breakdown (g): 606 saturated · 645 monounsaturated · 646 polyunsaturated · 605 trans.
    // Unsaturated is mono+poly; the "unhealthy" share the footnote flags is saturated+trans.
    const known = { ca:has('301'), ph:has('305'), fib:has('291'), sug:has('269'),
      fsug:has('269'), na:has('307'), k:has('306'), mg:has('304'), fe:has('303'),
      zn:has('309'), vc:has('401'), vd:has('328'), sfa:has('606'),
      ufa:has('645')||has('646'), tfa:has('605') };
    known.kcal = missing.indexOf('energy') < 0;
    known.p = has('203'); known.f = has('204'); known.c = hasC;
    const out = { kcal, p, f, c, ca: g('301'), ph: g('305'), fib: g('291'), sug: g('269'), na: g('307'),
             k: g('306'), mg: g('304'), fe: g('303'), zn: g('309'), vc: g('401'), vd: g('328'),
             sfa: g('606'), ufa: g('645') + g('646'), tfa: g('605'), _known:known };
    // Energy is only trustworthy when the record ships it, or when all three macros are
    // present to derive it from. Missing energy over a complete profile is fine (derived);
    // a missing macro is not, whatever the energy field says.
    const gaps = missing.filter(m => m !== 'energy');
    if (gaps.length) { out.incomplete = true; out._missing = missing; }
    return out;
  }

  // ---- Target resolution ---------------------------------------------------
  // Protein floor and macro caps may be a fixed gram value or a % of the calorie
  // floor (carbs/protein at 4 kcal/g, fat at 9). These convert to grams.
  function resolvePTarget(pCfg, floor) {
    return pCfg.mode === 'pct' ? pCfg.val / 100 * floor / 4 : pCfg.val;
  }
  function capGrams(cap, kcalPerG, floor) {
    if (!cap.val) return 0;
    return cap.mode === 'pct' ? cap.val / 100 * floor / kcalPerG : cap.val;
  }

  // ---- Completing the macro split ------------------------------------------
  // Set two of the three macros and the third is arithmetic, not a decision: whatever
  // is left of the calorie floor has to come from somewhere. This works it out so the
  // UI can fill the blank field in.
  //
  // macros = {p,c,f}, each {mode:'g'|'pct', val}; val 0 (or blank) means "not set".
  // Returns null when there is nothing to infer — fewer than two set, all three set, or
  // no floor to divide up. Otherwise {key, mode, val, kcal}, with val already expressed
  // in the missing field's OWN unit so a % field is handed a % and a gram field grams.
  // kcal is recomputed from the ROUNDED val, so the readout matches what lands in the
  // box rather than the unrounded ideal.
  const KCAL_PER_G = { p: 4, c: 4, f: 9 };
  function macroKcal(m, kcalPerG, floor) {
    if (!m || !(m.val > 0)) return 0;
    return m.mode === 'pct' ? m.val / 100 * floor : m.val * kcalPerG;
  }
  function completeMacros(floor, macros) {
    if (!(floor > 0) || !macros) return null;
    const keys = ['p', 'c', 'f'];
    const set = keys.filter(k => macros[k] && macros[k].val > 0);
    if (set.length !== 2) return null;            // exactly two pins down exactly one
    const key = keys.filter(k => set.indexOf(k) < 0)[0];
    const used = set.reduce((s, k) => s + macroKcal(macros[k], KCAL_PER_G[k], floor), 0);
    const left = floor - used;
    const mode = macros[key] && macros[key].mode === 'pct' ? 'pct' : 'g';
    // The two given macros already spend the whole floor. Say so rather than filling in
    // a zero or a negative, which would read as a deliberate target of "none".
    if (left <= 0) return { key: key, mode: mode, val: 0, kcal: 0,
                            used: Math.round(used), over: true };
    const exact = mode === 'pct' ? left / floor * 100 : left / KCAL_PER_G[key];
    const val = Math.round(exact);
    if (val <= 0) return { key: key, mode: mode, val: 0, kcal: 0,
                           used: Math.round(used), over: true };
    return { key: key, mode: mode, val: val, over: false,
             used: Math.round(used),
             kcal: Math.round(mode === 'pct' ? val / 100 * floor : val * KCAL_PER_G[key]) };
  }

  // ---- Free (added) sugar ---------------------------------------------------
  // USDA reports only TOTAL sugar (#269) — the fructose in an apple and the sugar in a soda
  // land in the same number. "Free sugar" (WHO: added sugars plus those in honey, syrups and
  // fruit juice, but NOT the sugars intrinsic to whole fruit, vegetables and milk) is the one
  // worth cutting, and it isn't in the data. So estimate the FRACTION of a food's sugar that
  // is free from its name: whole foods score 0, obvious sweets/juice/syrup score 1. The meal
  // parser can override this per food (the AI knows a mango lassi's sugar better than a
  // keyword can); this is the floor everything else falls back to.
  const SUGAR_INTRINSIC = /\b(apples?|bananas?|oranges?|mango(?:es)?|grapes?|berry|berries|strawberr\w*|blueberr\w*|raspberr\w*|blackberr\w*|melons?|watermelons?|cantaloupes?|pears?|peach(?:es)?|plums?|apricots?|cherry|cherries|pineapples?|kiwis?|figs?|guavas?|papayas?|pomegranates?|nectarines?|clementines?|mandarins?|tangerines?|lychees?|fruits?|milk|yoghurt|yogurt|curd|dahi|labneh|kefir|vegetables?|carrots?|tomato(?:es)?|onions?|beets?|beetroot|peas?|corn|sweetcorn|potato(?:es)?|lentils?|beans?|chickpeas?)\b/;
  const SUGAR_FREE = /\b(sugar|sugars|syrup|honey|jam|jelly|marmalade|preserve|juice|soda|cola|pop|soft ?drink|energy ?drink|cordial|squash|lemonade|candy|candies|sweet|sweets|chocolate|cocoa|cookie|biscuit|cake|pastry|muffin|donut|doughnut|brownie|dessert|pudding|custard|ice ?cream|gelato|sorbet|toffee|caramel|fudge|nutella|frosting|icing|glucose|fructose|sucrose|dextrose|maple|molasses|jaggery|gur|treacle|agave|condensed milk|sweetened)\b/;
  function freeSugarFraction(name) {
    const n = ' ' + String(name || '').toLowerCase() + ' ';
    if (SUGAR_FREE.test(n)) return 1;                 // named as a sweet / juice / syrup
    if (SUGAR_INTRINSIC.test(n)) return 0;            // a whole fruit, veg or plain dairy
    return 1;                                         // unclassified: count it as free, the safe side when cutting
  }

  // ---- Per-entry contribution with penalties -------------------------------
  // base = per-100g nutrients; pen = {inflate, deduct}. source tags provenance so
  // AI estimates read as provisional. partOf (optional) is the dish this entry was
  // decomposed out of — kept on the entry so the ledger can still show the meal.
  // Without it, decomposing "biryani" into six ingredients loses the biryani.
  function computeEntry(name, grams, weighed, base, source, pen, partOf) {
    const s = grams / 100;
    // Free sugar per 100g = total sugar × free fraction. base.freeFrac (set by the parser from
    // the AI's read) wins; otherwise the name heuristic. Clamped so free can never exceed total.
    const frac = base.freeFrac != null ? Math.max(0, Math.min(1, +base.freeFrac || 0))
                                       : freeSugarFraction(name);
    const e = {
      name, grams, weighed, base, source: source || 'DB',
      kcal: base.kcal * s, p: base.p * s, f: base.f * s,
      c: (base.c || 0) * s, ca: (base.ca || 0) * s, ph: (base.ph || 0) * s,
      fib: (base.fib || 0) * s, sug: (base.sug || 0) * s, fsug: (base.sug || 0) * s * frac,
      sfa: (base.sfa || 0) * s, ufa: (base.ufa || 0) * s, tfa: (base.tfa || 0) * s,
      na: (base.na || 0) * s,
      k: (base.k || 0) * s, mg: (base.mg || 0) * s, fe: (base.fe || 0) * s,
      zn: (base.zn || 0) * s, vc: (base.vc || 0) * s, vd: (base.vd || 0) * s, flags: []
    };
    if (!weighed) {
      e.kcal *= pen.inflate; e.p *= pen.deduct;
      e.flags.push(`+${Math.round((pen.inflate - 1) * 100)}% kcal / −${Math.round((1 - pen.deduct) * 100)}% P`);
    }
    if (e.source === 'AI est') e.flags.push('AI-estimated nutrition — provisional');
    // Only set when there is one: an absent key keeps plain foods the shape they
    // have always been, and `partOf` truthiness is what marks a dish component.
    if (partOf) e.partOf = String(partOf);
    return e;
  }

  // Models occasionally describe one component as its own dish (for example the
  // chicken inside "pulao rice" arrives with partOf:"chicken"). If the same parse
  // also contains one clear composite dish, fold singleton self-labels into it.
  function normalizeDishComponents(items) {
    const out=(items||[]).map(x=>x&&typeof x==='object'?Object.assign({},x):x);
    const norm=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
    const groups={};
    out.forEach((x,i)=>{const d=norm(x&&x.partOf);if(d)(groups[d]=groups[d]||{label:String(x.partOf).trim(),idx:[]}).idx.push(i);});
    const keys=Object.keys(groups);if(keys.length<2)return out;
    const self=k=>groups[k].idx.every(i=>{
      const n=norm(out[i]&&out[i].name),dt=k.split(' ').filter(Boolean),nt=n.split(' ');
      return n===k||(dt.length&&dt.every(t=>nt.includes(t)));
    });
    const nonSelf=keys.filter(k=>!self(k));
    const repeated=nonSelf.filter(k=>groups[k].idx.length>1).sort((a,b)=>groups[b].idx.length-groups[a].idx.length);
    const target=repeated[0]||(nonSelf.length===1?nonSelf[0]:'');
    if(!target)return out;
    keys.forEach(k=>{if(k!==target&&groups[k].idx.length===1&&self(k))out[groups[k].idx[0]].partOf=groups[target].label;});
    return out;
  }

  // ---- Repeat units: what "I ate this before" actually means ----------------
  // The parser decomposes a dish into ingredients, which is right for accuracy and
  // ruinous for repeats — what recurs in a ledger mined by food name is "Sugar, NFS",
  // never "chai". Grouping each day's entries by `partOf` puts the dish back, so the
  // one-tap chips offer meals again. Entries with no dish stay their own unit.
  //
  // days = [{date, ledger}] newest-first (the caller's own ordering is preserved).
  // Rows whose source is in `skipSources` never count — a bulk import row is a day's
  // total wearing a food's clothes, and it would otherwise dominate every list.
  function mineRepeats(days, opts) {
    const o = opts || {};
    const skip = o.skipSources || ['import'];
    const count = {}, last = {};
    (days || []).forEach(d => {
      const dishes = {};
      (d.ledger || []).forEach(e => {
        if (!e || !e.name) return;
        if (skip.indexOf(e.source) >= 0) return;
        if (!(+e.grams > 0)) return;                 // nothing to repeat at zero grams
        const dish = (e.partOf || '').trim();
        if (dish) {
          const dk = (e.dishId ? e.dishId + '|' : '') + dish.toLowerCase();
          (dishes[dk] = dishes[dk] || { name: dish, items: [] }).items.push(e);
        } else {
          const k = 'f:' + e.name;
          count[k] = (count[k] || 0) + 1;
          if (!last[k]) last[k] = { kind: 'food', name: e.name, items: [e] };
        }
      });
      // Each dish serving counts once per day (same-day repeats with different dishIds stay separate).
      const countedDishes = {};
      Object.keys(dishes).forEach(dk => {
        const grp = dishes[dk];
        const k = 'd:' + grp.name;
        if (!countedDishes[k]) {
          countedDishes[k] = true;
          count[k] = (count[k] || 0) + 1;
        }
        if (!last[k]) last[k] = { kind: 'dish', name: grp.name, items: grp.items };
      });
    });
    return Object.keys(count)
      .sort((a, b) => count[b] - count[a] || (last[a].name < last[b].name ? -1 : 1))
      .slice(0, o.limit > 0 ? o.limit : 6)
      .map(k => Object.assign({ count: count[k] }, last[k]));
  }

  // ---- Past meals, ready to log again ----------------------------------------
  // One tap of "log" is one unit: everything it added together, plus each dish or food inside it.
  // days = [{date, ledger}] in any order. Returns [{name, kind, items, said, seen:[{date, min}]}],
  // items being the latest serving, so the amounts offered are the last ones eaten. An ingredient
  // nobody eats alone (oil, sugar, onions) is never a unit of its own.
  const NOT_A_MEAL = /\b(oil|sugar|salt|ghee|spices?|masala|onions?|garlic|ginger|tomato(es)?|butter)\b/;
  const nameKey = items => Array.from(new Set(items.map(e => normMealText(e.name)))).sort().join('|');
  function mealUnits(days, opts) {
    const o = opts || {}, tz = o.tzOffsetMin == null ? 300 : +o.tzOffsetMin, units = {};
    const add = (name, kind, items, date, min) => {
      const k = nameKey(items);
      const u = units[k] || (units[k] = { key: k, name, kind, items, words: {}, seen: [] });
      u.seen.push({ date, min });
      items.forEach(e => { if (e.match && e.match.said) u.words[normMealText(e.match.said)] = 1; });
    };
    const recent = (days || []).slice().sort((a, b) => a.date < b.date ? 1 : -1).slice(0, o.maxDays || 180);
    // Name a food the way it was last typed: "roti", not "Chapati, made without fat".
    const said = {};
    recent.forEach(d => (d.ledger || []).forEach(e => {
      const k = e && normMealText(e.name), s = e && e.match && String(e.match.said || '').trim();
      if (s && !said[k]) said[k] = s.charAt(0).toUpperCase() + s.slice(1);
    }));
    const foodName = e => said[normMealText(e.name)] || shortFoodName(e.name);
    recent.forEach(d => {
      const taps = [];
      let prev = null;
      (d.ledger || []).forEach(e => {
        if (!e || !e.name || e.source === 'import' || !(+e.grams > 0)) return;
        const t = Date.parse(e.loggedAt || e.at || '');
        if (taps.length && Number.isFinite(t) && prev != null && Math.abs(t - prev) <= 10000) taps[taps.length - 1].push(e);
        else taps.push([e]);
        prev = Number.isFinite(t) ? t : null;
      });
      taps.forEach(items => {
        const t = Date.parse(items[0].loggedAt || items[0].at || '');
        const min = Number.isFinite(t) ? (((Math.floor(t / 60000) + tz) % 1440) + 1440) % 1440 : null;
        const dishes = {}, parts = [];
        items.forEach(e => {
          const p = normMealText(e.partOf);
          if (!p) { parts.push({ name: foodName(e), kind: 'food', items: [e] }); return; }
          if (!dishes[p]) parts.push(dishes[p] = { name: String(e.partOf).trim(), kind: 'dish', items: [] });
          dishes[p].items.push(e);
        });
        if (parts.length > 1) {
          const main = parts.filter(p => p.kind === 'dish' || !NOT_A_MEAL.test(normMealText(p.name)));
          const label = (main.length ? main : parts).map(p => p.name);
          add(label.slice(0, 3).join(', ') + (label.length > 3 ? ` +${label.length - 3}` : ''), 'dish', items, d.date, min);
        }
        parts.forEach(p => {
          if (p.kind === 'food' && NOT_A_MEAL.test(normMealText(p.items[0].name))) return;
          add(p.name, p.kind, p.items, d.date, min);
        });
      });
    });
    return Object.keys(units).map(k => units[k]);
  }
  // The likeliest units first: eaten often, lately, and around this time of day; one already
  // logged today drops back. With a query, every typed word must start a word of the unit's name,
  // its foods, or what was originally typed for it ("roti" finds "Chapati, made without fat").
  // The weights were fitted on one half of a real log and checked on the other (Dec 2026).
  function rankMeals(units, o) {
    const words = normMealText(o.query).split(' ').filter(w => w && !/^\d+$/.test(w));
    const day = Date.parse(o.date);
    const hit = u => {
      if (!words.length) return 1;
      const starts = text => { const ts = normMealText(text).split(' '); return words.every(w => ts.some(t => t.startsWith(w))); };
      if (starts(u.name)) return 3;
      return starts(Object.keys(u.words).join(' ')) ? 2 : starts(u.items.map(e => e.name).join(' ')) ? 1 : 0;
    };
    return (units || []).map(u => {
      let score = 0, today = false;
      u.seen.forEach(s => {
        const age = (day - Date.parse(s.date)) / 86400000;
        if (age < 0) return;
        if (age === 0) today = true;
        let near = 0.3;
        if (s.min != null && o.minutes != null) {
          const gap = Math.abs(s.min - o.minutes), h = Math.min(gap, 1440 - gap) / 60;
          near = 0.1 + 0.9 * Math.exp(-Math.pow(h / 1.5, 2));
        }
        score += Math.exp(-age / 14) * near;
      });
      return { u, h: hit(u), score: score * (today ? 0.4 : 1) };
    }).filter(x => x.h && (words.length || x.score > 0))
      .sort((a, b) => b.h - a.h || b.score - a.score || b.u.seen.length - a.u.seen.length)
      // Two database records typed as the same word look like one food twice: keep the likelier.
      .filter((x, i, all) => all.findIndex(y => normMealText(y.u.name) === normMealText(x.u.name)) === i)
      .slice(0, o.limit > 0 ? o.limit : 6).map(x => x.u);
  }

  // ---- Common foods, top gram presets & local fast-path meal parsing --------
  // Top distinct rounded gram weights for one food name, ordered by frequency (ties by recency).
  function topGramsFor(days, foodName, limit) {
    const target = normMealText(foodName), lim = limit > 0 ? limit : 3;
    if (!target) return [];
    const recent = (days || []).slice().sort((a, b) => a.date < b.date ? 1 : -1).slice(0, 180);
    const counts = {}, firstSeen = {};
    let seq = 0, lastG = null;
    recent.forEach(d => (d.ledger || []).forEach(e => {
      if (!e || !e.name || e.source === 'import' || !(+e.grams > 0)) return;
      if (normMealText(e.name) !== target) return;
      const g = Math.round(+e.grams);
      if (g <= 0) return;
      if (lastG == null) lastG = g;
      counts[g] = (counts[g] || 0) + 1;
      if (firstSeen[g] == null) firstSeen[g] = seq++;
    }));
    const out = Object.keys(counts).map(Number)
      .sort((a, b) => counts[b] - counts[a] || firstSeen[a] - firstSeen[b])
      .slice(0, lim);
    if (lastG != null && out.indexOf(lastG) < 0) {
      if (out.length < lim) out.push(lastG);
      else if (out.length && counts[out[out.length - 1]] <= 1) out[out.length - 1] = lastG;
    }
    return out;
  }

  // Restores common single-ingredient staples (including oil, sugar, ghee, milk, rice, chicken)
  // ranked by recency-weighted frequency. Does NOT filter out NOT_A_MEAL.
  function frequentFoods(days, opts) {
    const o = opts || {}, lim = o.limit > 0 ? o.limit : 12, maxDays = o.maxDays > 0 ? o.maxDays : 180;
    const sorted = (days || []).slice().sort((a, b) => a.date < b.date ? 1 : -1).slice(0, maxDays);
    if (!sorted.length) return [];
    const asOfMs = Date.parse(o.asOf || sorted[0].date);
    const map = {};
    let seq = 0;
    sorted.forEach(d => {
      const dMs = Date.parse(d.date);
      const age = (Number.isFinite(asOfMs) && Number.isFinite(dMs)) ? Math.max(0, (asOfMs - dMs) / 86400000) : 0;
      const w = 0.35 + 0.65 * Math.exp(-age / 30);
      (d.ledger || []).forEach(e => {
        if (!e || !e.name || e.source === 'import' || !(+e.grams > 0)) return;
        const k = normMealText(e.name);
        if (!k) return;
        let rec = map[k];
        if (!rec) {
          rec = map[k] = { key: k, fullName: e.name, last: e, count: 0, score: 0, gramCounts: {}, gramFirst: {}, lastG: null, words: {} };
        }
        rec.count++;
        rec.score += w;
        const g = Math.round(+e.grams);
        if (g > 0) {
          if (rec.lastG == null) rec.lastG = g;
          rec.gramCounts[g] = (rec.gramCounts[g] || 0) + 1;
          if (rec.gramFirst[g] == null) rec.gramFirst[g] = seq++;
        }
        if (e.match && e.match.said) rec.words[normMealText(e.match.said)] = 1;
      });
    });
    const list = Object.keys(map).map(k => map[k])
      .sort((a, b) => b.score - a.score || b.count - a.count || (a.fullName < b.fullName ? -1 : 1));
    // Build readable display names; disambiguate when two distinct foods share a shortFoodName.
    const cleanFull = s => String(s || '').replace(/\s*\([^)]*\)/g, '').replace(/,\s*nfs$/i, '').replace(/\s+/g, ' ').trim();
    const shortNames = list.map(r => shortFoodName(r.fullName) || cleanFull(r.fullName));
    const nameFreq = {};
    shortNames.forEach(n => { const nk = normMealText(n); nameFreq[nk] = (nameFreq[nk] || 0) + 1; });
    const topFromHist = r => {
      const top = Object.keys(r.gramCounts).map(Number)
        .sort((a, b) => r.gramCounts[b] - r.gramCounts[a] || r.gramFirst[a] - r.gramFirst[b])
        .slice(0, 3);
      if (r.lastG != null && top.indexOf(r.lastG) < 0) {
        if (top.length < 3) top.push(r.lastG);
        else if (top.length && r.gramCounts[top[top.length - 1]] <= 1) top[top.length - 1] = r.lastG;
      }
      return top;
    };
    return list.slice(0, lim).map((r, i) => {
      let display = shortNames[i];
      if (nameFreq[normMealText(display)] > 1) {
        const segs = cleanFull(r.fullName).split(',').map(s => s.trim()).filter(Boolean);
        display = segs.slice(0, Math.min(3, segs.length)).join(', ') || display;
      }
      return {
        name: display,
        fullName: r.fullName,
        kind: 'food',
        items: [r.last],
        count: r.count,
        topGrams: topFromHist(r),
        words: Object.keys(r.words)
      };
    });
  }

  // Extract an explicit gram weight from one typed segment ("250g rice", "rice 250", "20ml oil").
  // Bare numbers without a unit only count when >= 10 so "2 roti" / "3 eggs" stay descriptive.
  function parseQuickFoodSegment(text) {
    const raw = String(text == null ? '' : text).trim();
    if (!raw) return { query: '', grams: null, weighed: false };
    const cleanQ = s => s.replace(/^[\s,.:;\-]+|[\s,.:;\-]+$/g, '').replace(/\s+/g, ' ').trim();
    let m;
    // Leading number + explicit unit: "250g rice", "20 ml oil"
    if ((m = /^(\d+(?:\.\d+)?)\s*(?:g|gm|gms|gram|grams|ml)\b\s*(.*)$/i.exec(raw))) {
      const g = +m[1];
      if (g >= 1) return { query: cleanQ(m[2]), grams: g, weighed: true };
    }
    // Trailing number + explicit unit: "rice 250g", "olive oil 15 ml"
    if ((m = /^(.*?)\s+(\d+(?:\.\d+)?)\s*(?:g|gm|gms|gram|grams|ml)$/i.exec(raw))) {
      const g = +m[2];
      if (g >= 1) return { query: cleanQ(m[1]), grams: g, weighed: true };
    }
    // Leading bare number >= 10: "150 chicken", "200 rice"
    if ((m = /^(\d+(?:\.\d+)?)\s+(.+)$/.exec(raw))) {
      const g = +m[1];
      if (g >= 10 && !/^(?:roti|rotis|chapati|chapatis|naan|paratha|parathas|egg|eggs|slice|slices|cup|cups|tbsp|tsp|piece|pieces|pcs)\b/i.test(m[2].trim())) {
        return { query: cleanQ(m[2]), grams: g, weighed: true };
      }
    }
    // Trailing bare number >= 10: "rice 250", "milk 100"
    if ((m = /^(.+?)\s+(\d+(?:\.\d+)?)$/.exec(raw))) {
      const g = +m[2];
      if (g >= 10) return { query: cleanQ(m[1]), grams: g, weighed: true };
    }
    return { query: cleanQ(raw), grams: null, weighed: false };
  }

  // Deterministic local fast-path before AI. Resolves "200g rice, 150g chicken, 20g oil"
  // only when EVERY segment has an explicit gram weight and matches a known local food.
  function parseLocalMeal(text, catalog) {
    const raw = String(text == null ? '' : text).trim();
    if (!raw || !Array.isArray(catalog) || !catalog.length) return null;
    const segs = raw.split(/[,;+&\n]|\band\b|\bwith\b/i).map(s => s.trim()).filter(Boolean);
    if (!segs.length) return null;
    const out = [];
    for (let i = 0; i < segs.length; i++) {
      const parsed = parseQuickFoodSegment(segs[i]);
      if (!(parsed.grams > 0) || !parsed.query) return null;
      const qn = normMealText(parsed.query);
      const qWords = qn.split(' ').filter(Boolean);
      if (!qWords.length) return null;
      const stateMatch = /\b(raw|dry|uncooked|cooked|boiled)\b/i.exec(parsed.query);
      const prep = stateMatch ? { state: /raw|dry|uncooked/i.test(stateMatch[1]) ? 'raw' : 'cooked' } : {};
      let best = null, bestScore = 0, bestCount = -1, tied = false;
      for (let j = 0; j < catalog.length; j++) {
        const c = catalog[j];
        if (!c) continue;
        const base = c.base || (c.items && c.items.length === 1 && c.items[0].base);
        const fullName = c.fullName || c.name || (c.items && c.items.length === 1 && c.items[0].name) || '';
        const name = c.name || fullName;
        if (!base || !fullName) continue;
        if (stateMatch && prepIssue(fullName, parsed.query, prep)) continue;
        const nNorm = normMealText(name), fNorm = normMealText(fullName);
        const wordsArr = Array.isArray(c.words) ? c.words.map(normMealText).filter(Boolean) : [];
        let score = 0;
        if (qn === nNorm || qn === fNorm || wordsArr.indexOf(qn) >= 0) score = 3;
        else {
          const allTokens = s => normMealText(s).split(' ').filter(Boolean);
          const nToks = allTokens(name), wToks = allTokens(wordsArr.join(' ')), fToks = allTokens(fullName);
          const startsAll = toks => qWords.every(w => toks.some(t => t.startsWith(w)));
          if (startsAll(nToks) || (wToks.length && startsAll(wToks))) score = 2;
          else if (startsAll(fToks)) score = 1;
        }
        if (!score) continue;
        const cnt = +c.count || 0;
        if (score > bestScore || (score === bestScore && cnt > bestCount)) {
          tied = score === bestScore && best && normMealText(best.fullName) !== fNorm && bestCount === cnt;
          best = { fullName, base, source: c.source || (c.items && c.items[0] && c.items[0].source) || 'DB' };
          bestScore = score;
          bestCount = cnt;
        } else if (score === bestScore && best && normMealText(best.fullName) !== fNorm && cnt === bestCount) {
          tied = true;
        }
      }
      if (!best || (tied && bestScore < 3)) return null;
      out.push({ name: best.fullName, said: parsed.query, grams: parsed.grams, weighed: true, base: best.base, source: best.source });
    }
    return out.length ? out : null;
  }

  // ---- Meals: a day's entries, grouped the way you actually ate ---------------
  // The ledger is one row per ingredient, which is right for the arithmetic and tiring to
  // read: a 21-entry day is really five or six sittings. A MEAL is a run of consecutive
  // entries whose eaten time is within MEAL_GAP_MIN minutes of the entry before it. Pure and
  // DOM-free; the caller passes the timezone offset so the hour a meal is labelled by is the
  // app's fixed Pakistan time, not whatever zone the phone is in.
  const MEAL_GAP_MIN = 30;
  const normMealText = s => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  // The time the entry was eaten. loggedAt is deliberately NOT a fallback: on a back-filled
  // past day it is the moment of back-filling, which would invent a meal time.
  function entryEatenMs(e) {
    const t = Date.parse((e && (e.eatenAt || e.at)) || '');
    return Number.isFinite(t) ? t : null;
  }
  // entries -> [{idx:[indices into entries], ms:first eaten time or null}]. Entry order is
  // kept (the caller's edit/delete handlers address entries by index). An entry with no time
  // can only be joined to the one before it when both belong to the same dish.
  function groupMeals(entries, opts) {
    const gap = ((opts && +opts.gapMin > 0) ? +opts.gapMin : MEAL_GAP_MIN) * 60000;
    const meals = [];
    let cur = null, prevMs = null, prevDish = '';
    (entries || []).forEach((e, i) => {
      if (!e) return;
      const ms = entryEatenMs(e), dish = normMealText(e.partOf);
      let join = false;
      if (cur) {
        if (ms != null && prevMs != null) join = Math.abs(ms - prevMs) <= gap;
        else join = !!dish && dish === prevDish;
      }
      if (join) { cur.idx.push(i); if (cur.ms == null && ms != null) cur.ms = ms; }
      else { cur = { idx: [i], ms }; meals.push(cur); }
      prevMs = ms; prevDish = dish;
    });
    return meals;
  }
  // Time-of-day label for a meal's start, by the hour in the app's own timezone.
  function mealTimeLabel(minutesOfDay) {
    const h = Math.floor((((minutesOfDay % 1440) + 1440) % 1440) / 60);
    if (h >= 5 && h < 11) return 'Breakfast';
    if (h >= 11 && h < 16) return 'Lunch';
    if (h >= 16 && h < 19) return 'Snack';
    if (h >= 19 && h < 23) return 'Dinner';
    return 'Late meal';
  }
  // A readable name from a database name: "Chicken, broilers or fryers, breast, meat only,
  // cooked, stewed" -> "Chicken breast". Drops the parenthetical source code and preparation
  // boilerplate, keeps the first meaningful qualifier, and puts an adjective-like qualifier in
  // front ("Yogurt, plain, low fat" -> "Low fat yogurt"). The full name is never altered
  // elsewhere; this is only for the one-line summaries.
  const NAME_DROP = /^(raw|fresh|nfs|ns as to .+|cooked|boiled|stewed|roasted|baked|fried|steamed|grilled|as ingredient|meat only|meat and skin|skin not eaten|drained|unprepared|prepared|without salt.*|made without fat|plain|whole|dry|dried|canned|frozen|regular|commercially prepared|ready-to-eat|ready to eat|home prepared|mature seeds|separable lean only|lean only|trimmed to .+|[a-z]+ or [a-z]+|[a-z]+ or [a-z]+ [a-z]+|\d[\d.\-% ]*(cacao|fat|lean).*)$/i;
  const NAME_BEFORE = /^(low fat|lowfat|reduced fat|nonfat|fat free|skim|dark|brown|sweet|sweetened|unsweetened|whole wheat|whole grain|white|hard|soft|green|red|black|salted|unsalted|ground|olive|cheddar|mozzarella)$/i;
  function shortFoodName(name) {
    const s = String(name == null ? '' : name).replace(/\s*\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    const seg = s.split(',').map(x => x.trim()).filter(Boolean);
    if (seg.length < 2) return s;
    const head = seg[0], hl = head.toLowerCase();
    const kept = seg.slice(1).map(x => x.replace(/\s+only$/i, '')).filter(x => !NAME_DROP.test(x));
    if (!kept.length) return head;
    const q = kept[0], ql = q.toLowerCase();
    const stem = w => w.replace(/(ies|es|s)$/, '');
    const up = x => x.charAt(0).toUpperCase() + x.slice(1);
    // "Nuts, pistachio nuts" -> "Pistachio nuts": the qualifier already names the head.
    if (ql.split(' ').some(w => stem(w) === stem(hl))) return up(q);
    if (NAME_BEFORE.test(q) && hl !== 'egg') return up(ql) + ' ' + hl;
    return head + ' ' + ql;
  }
  // Meals for display: name, one-line summary, totals and the tags. `opts`:
  //   tzOffsetMin  minutes ahead of UTC for the clock (default 300 = Pakistan)
  //   templates    [{name, items:[{name}]}] saved usuals
  // Name rule, first match wins: exactly one dish (every entry shares one partOf) -> the dish;
  // matches a saved usual -> its name; else the time-of-day label of the meal's start. A usual is
  // matched when all its foods are present in the meal and they carry >= 70% of the meal's kcal.
  // The "your usual" tag shows whenever a usual matches, whichever name won.
  function mealRows(entries, opts) {
    const o = opts || {}, tz = o.tzOffsetMin == null ? 300 : +o.tzOffsetMin;
    const tpls = (o.templates || []).map(t => ({
      name: t && t.name, names: ((t && t.items) || []).map(x => normMealText(x && x.name)).filter(Boolean)
    })).filter(t => t.name && t.names.length);
    const cap = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
    const rows = groupMeals(entries, o).map(g => {
      const es = g.idx.map(i => entries[i]);
      const sum = k => es.reduce((a, e) => a + (+e[k] || 0), 0);
      const kcal = sum('kcal');
      const dishes = es.map(e => normMealText(e.partOf));
      const oneDish = es.length > 0 && !!dishes[0] && dishes.every(d => d === dishes[0]);
      const have = new Set(es.map(e => normMealText(e.name)));
      let usual = null, usualScore = 0;
      tpls.forEach(t => {
        if (!t.names.every(n => have.has(n))) return;
        const tk = es.reduce((a, e) => a + (t.names.indexOf(normMealText(e.name)) >= 0 ? (+e.kcal || 0) : 0), 0);
        if (kcal > 0 && tk / kcal < 0.7) return;
        const score = t.names.length * 1e6 + tk;
        if (score > usualScore) { usualScore = score; usual = t; }
      });
      let minutes = null, time = '';
      if (g.ms != null) {
        minutes = (((Math.floor(g.ms / 60000) + tz) % 1440) + 1440) % 1440;
        time = String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
      }
      // One short label per entry; a dish is named once however many ingredients it has.
      const labels = [], seen = {};
      const push = l => { const k = l.toLowerCase(); if (l && !seen[k]) { seen[k] = 1; labels.push(l); } };
      es.forEach(e => push(oneDish ? shortFoodName(e.name) : (e.partOf ? String(e.partOf).trim() : shortFoodName(e.name))));
      const summary = labels.slice(0, 4).map(l => l.toLowerCase()).join(', ')
        + (labels.length > 4 ? `, +${labels.length - 4} more` : '');
      let name, kind;
      if (oneDish) { name = cap(String(es[0].partOf).trim()); kind = 'dish'; }
      else if (usual) { name = usual.name; kind = 'usual'; }
      else if (minutes != null) { name = mealTimeLabel(minutes); kind = 'time'; }
      else if (es.length === 1) { name = cap(shortFoodName(es[0].name)); kind = 'food'; }
      else { name = 'Meal'; kind = 'meal'; }
      // The one or two foods carrying the most kcal (a dish counts as one food). The second joins
      // only when it carries at least a fifth of the meal, so "rice and chicken" but not
      // "rice and a spoon of yoghurt".
      const byFood = {};
      es.forEach(e => {
        const label = e.partOf ? String(e.partOf).trim() : shortFoodName(e.name);
        const k = label.toLowerCase();
        (byFood[k] = byFood[k] || { label, kcal: 0 }).kcal += (+e.kcal || 0);
      });
      const top = Object.keys(byFood).map(k => byFood[k]).sort((a, b) => b.kcal - a.kcal);
      const main = top.slice(0, top.length > 1 && top[1].kcal * 5 >= kcal ? 2 : 1).map(x => cap(x.label.toLowerCase()));
      // Estimated entries: AI estimates, and components of a dish that was not weighed.
      const estKcal = es.reduce((a, e) => a + ((e.source === 'AI est' || (e.partOf && e.weighed === false)) ? (+e.kcal || 0) : 0), 0);
      return {
        idx: g.idx, ms: g.ms, minutes, time, name, kind, usual: !!usual, summary,
        kcal, p: sum('p'), c: sum('c'), f: sum('f'),
        mainFoods: main.length === 2 ? main[0] + ' and ' + main[1].toLowerCase() : (main[0] || ''),
        estimate: kcal > 0 && estKcal * 4 >= kcal
      };
    });
    // A time-of-day label that would appear twice on one day says nothing: name those meals from
    // what was eaten instead. A dish name or a matched usual has already won and is left alone.
    const seen = {};
    rows.forEach(r => { if (r.kind === 'time') seen[r.name] = (seen[r.name] || 0) + 1; });
    rows.forEach(r => { if (r.kind === 'time' && seen[r.name] > 1 && r.mainFoods) { r.name = r.mainFoods; r.kind = 'foods'; } });
    return rows;
  }

  // ---- Gauge geometry: the Today arc, computed from the real numbers ----------
  // A half-circle dial, 0 kcal at the left end, the scale maximum at the right. The scale
  // maximum is the ceiling x 1.15 so a breach is always visible past the corridor, and it grows
  // when intake passes that (x 1.04) so the fill never runs off the end. Pure: the caller draws.
  //   o = {floor, ceil, intake, cx, cy, r}   (cx, cy, r default to the 360x190 viewBox)
  const GAUGE_HEADROOM = 1.15;
  function gaugeGeometry(o) {
    const floor = +o.floor || 0, ceil = +o.ceil || 0, intake = Math.max(0, +o.intake || 0);
    const cx = o.cx == null ? 180 : +o.cx, cy = o.cy == null ? 170 : +o.cy, r = o.r == null ? 130 : +o.r;
    const max = Math.max(ceil * GAUGE_HEADROOM, intake * 1.04, 1);
    const geo = { cx, cy, r, max, floor, ceil, intake };
    geo.fFloor = gaugeFrac(geo, floor); geo.fCeil = gaugeFrac(geo, ceil); geo.fIntake = gaugeFrac(geo, intake);
    geo.state = intake < 1 ? 'empty' : intake < floor ? 'under' : intake <= ceil ? 'inside' : 'over';
    geo.track = gaugeArc(geo, 0, max);
    geo.zone = gaugeArc(geo, floor, ceil);
    geo.progress = gaugeArc(geo, 0, intake);
    // The floor and ceiling ticks cross the band; when they would collide (a narrow corridor)
    // move the floor label inside the dial so it clears the arc/band, and run the ceiling label right.
    const tick = v => { const f = gaugeFrac(geo, v), a = gaugePoint(geo, f, r - 15), b = gaugePoint(geo, f, r + 15); return { x1: a[0], y1: a[1], x2: b[0], y2: b[1] }; };
    const lab = v => { const p = gaugePoint(geo, gaugeFrac(geo, v), r + 24); return { x: p[0], y: p[1] + 4, anchor: p[0] < cx - 12 ? 'end' : p[0] > cx + 12 ? 'start' : 'middle' }; };
    geo.ticks = { floor: tick(floor), ceil: tick(ceil) };
    geo.labels = { floor: lab(floor), ceil: lab(ceil) };
    if (Math.hypot(geo.labels.floor.x - geo.labels.ceil.x, geo.labels.floor.y - geo.labels.ceil.y) < 56) {
      const fp = gaugePoint(geo, geo.fFloor, r - 24);
      geo.labels.floor = { x: fp[0], y: fp[1] + 4, anchor: 'end' };
      geo.labels.ceil.anchor = 'start';
      geo.labels.ceil.x += 4;
    }
    return geo;
  }
  function gaugeFrac(geo, kcal) { return Math.max(0, Math.min(1, (+kcal || 0) / geo.max)); }
  // Point on the dial at fraction f (0 = left end, 1 = right end), at radius `rad`.
  function gaugePoint(geo, f, rad) {
    const a = Math.PI * (1 - f), rr = rad == null ? geo.r : rad;
    return [geo.cx + rr * Math.cos(a), geo.cy - rr * Math.sin(a)];
  }
  const gaugeR2 = n => Math.round(n * 100) / 100;
  // SVG path along the dial from kcal v0 to v1 ('' when there is nothing to draw). The dial is a
  // half circle, so no arc here ever exceeds 180 degrees and the large-arc flag is always 0.
  function gaugeArc(geo, v0, v1) {
    const f0 = gaugeFrac(geo, v0), f1 = gaugeFrac(geo, v1);
    if (!(f1 > f0)) return '';
    const p0 = gaugePoint(geo, f0), p1 = gaugePoint(geo, f1);
    return `M${gaugeR2(p0[0])} ${gaugeR2(p0[1])} A${geo.r} ${geo.r} 0 0 1 ${gaugeR2(p1[0])} ${gaugeR2(p1[1])}`;
  }
  // The pace tick: a short radial line across the dial at where the meal plan says you should be.
  function gaugePaceTick(geo, kcal) {
    const f = gaugeFrac(geo, kcal), a = gaugePoint(geo, f, geo.r - 12), b = gaugePoint(geo, f, geo.r + 12);
    return { x1: gaugeR2(a[0]), y1: gaugeR2(a[1]), x2: gaugeR2(b[0]), y2: gaugeR2(b[1]) };
  }

  // A day that reports zero fat AND zero carbs against real calories did not measure
  // them — it is a kcal/protein-only import. Averaging those zeros in reports fat and
  // carbs as if they had been observed, which is how 21 imported days can quietly
  // halve a three-month macro average.
  function macrosComplete(ledger) {
    const l = ledger || [];
    const kcal = l.reduce((s, e) => s + (+(e && e.kcal) || 0), 0);
    if (!(kcal > 0)) return false;
    return l.some(e => (+(e && e.f) || 0) > 0 || (+(e && e.c) || 0) > 0);
  }

  // ---- Corridor drift: has the corridor stopped describing what you eat? -----
  // A ceiling breached most days is not a warning any more, it is wallpaper — you
  // stop seeing it, and the one signal the instrument exists to give is gone. This
  // reports the sustained gap so the app can say "your goal says +300 and you are
  // running +620; move one of them" instead of flashing the same alarm daily.
  // days = [{kcal, floor, ceil}] for each CLOSED day in the window. Each day carries its
  // own bounds because a training/rest cycle moves the corridor by hundreds of calories
  // between one day and the next — judging a rest day against a training day's ceiling
  // would manufacture drift out of a schedule that is working exactly as configured.
  // The reported gap is the median overshoot past the bound each day actually had.
  const DRIFT_MIN_DAYS = 10;
  const DRIFT_SHARE = 0.6;          // this fraction of days on one side = not noise
  function corridorDrift(days) {
    const xs = (days || []).filter(d => d && +d.kcal > 0 && +d.ceil > +d.floor);
    const n = xs.length;
    const base = { n, verdict: 'thin', over: 0, under: 0, inside: 0, median: null, gap: null };
    if (n < DRIFT_MIN_DAYS) return base;
    const overs = xs.filter(d => d.kcal > d.ceil);
    const unders = xs.filter(d => d.kcal < d.floor);
    const inside = n - overs.length - unders.length;
    const med = median(xs.map(d => +d.kcal));
    let verdict = 'aligned', gap = 0;
    if (overs.length / n >= DRIFT_SHARE) {
      verdict = 'over';  gap = median(overs.map(d => d.kcal - d.ceil));
    } else if (unders.length / n >= DRIFT_SHARE) {
      verdict = 'under'; gap = median(unders.map(d => d.kcal - d.floor));
    }
    return { n, verdict, over: overs.length, under: unders.length, inside,
             median: Math.round(med), gap: Math.round(gap) };
  }

  // ---- Fridge solver: rice(r) + chicken(k) grams to LAND at floor kcal ------
  // kcal-to-floor is an equality (land at floor, don't overshoot toward ceiling);
  // protein-to-target is a FLOOR (>= fine). Returns numeric r/k/kOnly alongside msg
  // so tests can assert on the numbers, not the prose.
  function solveFridge(t, cfg) {
    const { floor, ceil, pTarget, rice, chk } = cfg;
    const kcalGap = floor - t.kcal;
    if (kcalGap <= 0) {
      return { status: 'done', kcalGap,
        msg: `Floor already met (${Math.round(t.kcal)} kcal). No fill needed — ${Math.round(ceil - t.kcal)} kcal ceiling headroom.` };
    }
    const rk = rice.kcal / 100, rp = rice.p / 100;
    const ck = chk.kcal / 100, cp = chk.p / 100;
    const pGap = Math.max(pTarget - t.p, 0);
    const det = rk * cp - ck * rp;

    const r = (kcalGap * cp - ck * pGap) / det;
    const k = (rk * pGap - kcalGap * rp) / det;
    if (r >= 0 && k >= 0) {
      const vp = t.p + rp * r + cp * k;
      return { status: 'ok', r, k, vp,
        msg: `<span class="ok">${Math.round(r)}g rice + ${Math.round(k)}g chicken</span> → lands ${floor} kcal exactly, protein ${vp.toFixed(0)}g.` };
    }
    const kOnly = kcalGap / ck;
    const pAfter = t.p + kOnly * cp;
    if (pAfter >= pTarget) {
      return { status: 'ok', r: 0, k: kOnly, vp: pAfter,
        msg: `<span class="ok">${Math.round(kOnly)}g chicken, no rice</span> → lands ${floor} kcal, protein ${pAfter.toFixed(0)}g (floor cleared).` };
    }
    const shortfall = pTarget - pAfter;
    return { status: 'conflict', kOnly, pAfter, shortfall,
      msg: `<span class="conflict">Protein floor unreachable via fridge.</span> ` +
        `${Math.round(kOnly)}g chicken closes kcal but leaves protein at ${pAfter.toFixed(0)}g — ` +
        `${shortfall.toFixed(0)}g short. The kcal ceiling binds first; take protein from a leaner source or accept the gap.` };
  }

  // ---- Budget combos: pairs of foods that close (remKcal, remP) -------------
  // foods = [[name, {kcal,p,...}], ...]. Returns combos sorted best-first (low score).
  // Score prefers balanced portions; a 0.5g tolerance stops exact protein solutions
  // being falsely penalized by float error.
  function budgetCombos(foods, remKcal, remP) {
    const combos = [];
    for (let i = 0; i < foods.length; i++) {
      for (let j = i + 1; j < foods.length; j++) {
        const [nameA, a] = foods[i], [nameB, b] = foods[j];
        const ak = a.kcal / 100, ap = a.p / 100;
        const bk = b.kcal / 100, bp = b.p / 100;
        const det = ak * bp - bk * ap;
        if (Math.abs(det) < 0.001) continue;            // linearly dependent
        const targetP = Math.max(remP, remKcal * 0.05); // ask for at least some protein
        const gA = (remKcal * bp - bk * targetP) / det;
        const gB = (ak * targetP - remKcal * ap) / det;
        if (gA < 20 || gB < 20) continue;               // both must be real servings
        if (gA > 1500 || gB > 1500) continue;           // nothing absurd
        const totalKcal = ak * gA + bk * gB;
        const totalP = ap * gA + bp * gB;
        combos.push({
          nameA, nameB, gA: Math.round(gA), gB: Math.round(gB),
          kcal: Math.round(totalKcal), p: Math.round(totalP),
          score: Math.abs(gA - gB) + (totalP < remP - 0.5 ? 500 : 0)
        });
      }
    }
    combos.sort((a, b) => a.score - b.score);
    return combos;
  }

  // ---- USDA candidate ranking ----------------------------------------------
  // USDA relevance often floats processed/composite entries to the top for a generic
  // query ("banana" → dehydrated powder; "white rice" → "Beans and white rice"). Down-rank
  // those so the default match is the plain food; the user can still override in the picker.
  const JUNK = ['dehydrated', 'powder', 'dried', ' juice', 'nectar', 'concentrate', 'baby', 'infant',
    'breaded', 'chips', 'paste', 'butter', ' oil', 'flour', 'lunchmeat', ' roll', 'pudding', 'split',
    'sauce', 'gravy', 'soup', 'flavored', 'salted', 'sweetened', 'smoked', ' and ', ' with '];
  function scoreFood(name, ql) {
    const d = ' ' + name.toLowerCase() + ' ';
    let s = 0;
    JUNK.forEach(tok => { if (d.includes(tok) && !ql.includes(tok.trim())) s -= 12; });
    if (/\braw\b/.test(d)) s += 6;
    if (/\bnfs\b/.test(d)) s += 4;                 // "not further specified" = the generic form
    s -= Math.max(0, name.split(/[ ,]+/).filter(Boolean).length - 3);  // prefer concise entries
    // Every query word present in the candidate name = a real match on what was asked
    // for, not a keyword cousin ("cooking oil" must beat "Oil, plantain").
    const words = ql.split(/[^a-z]+/).filter(w => w.length > 2);
    if (words.length && words.every(w => d.includes(w))) s += 8;
    return s;
  }
  // estKcal (optional) = a trusted per-100g calorie prior, e.g. the AI's estimate for the
  // ingredient. Candidates whose energy density is wildly off that prior get down-ranked
  // on a log scale: 100 vs 880 kcal is punished hard, 165 vs 200 barely at all.
  // prep (optional) = {state, addedFat}: a record in the wrong state (raw mince for cooked
  // mince) sinks too. Unknown state on meat, fish and pulses is read as cooked.
  function rankFoods(foods, query, estKcal, prep) {
    const ql = ' ' + (query || '').toLowerCase() + ' ';
    return foods.map((f, i) => {
      let s = scoreFood(f.name, ql);
      // A different food, or an incomplete record, sinks below every plausible one.
      if (identityIssue(f.name, query)) s -= 30;
      if (f.base && f.base.incomplete) s -= 15;
      if (prep && prepIssue(f.name, query, prep)) s -= 20;
      const k = f.base && f.base.kcal;
      if (estKcal > 0 && k > 0) s -= Math.min(24, 8 * Math.abs(Math.log(k / estKcal)));
      return { f, s, i };
    })
      .sort((a, b) => b.s - a.s || a.i - b.i)      // best score first; USDA relevance breaks ties
      .map(x => x.f);
  }
  // ---- Pinned USDA entries -------------------------------------------------
  // A few ingredients resolve wrong no matter how the generic ranker is tuned, because
  // the ranker's own heuristics fight the right answer. "chicken breast" is the standing
  // case: USDA's raw entry is shorter (fewer-words bonus) AND collects the +6 `raw` bonus,
  // so it beats every cooked entry — but nobody logs raw chicken. Raw meat carries the
  // water that cooking drives off, so per 100g it reads materially lower in both kcal and
  // protein than the cooked weight actually on the plate: the ledger under-counts both.
  //
  // A pin hardcodes the exact USDA description to use for an ingredient. It rewrites the
  // search query (so the entry is in the result set at all) and then wins the default
  // pick outright — ahead of ranking and ahead of the plausibility check below.
  const FOOD_PINS = [{
    id: 'chicken-breast-cooked',
    // Any chicken, EXCEPT cuts and preparations that are a genuinely different food.
    // Forcing breast-meat-only onto "chicken thigh" or "fried chicken" would trade one
    // wrong number for a worse one, so those keep the normal ranked search.
    when: /\bchicken\b/,
    not: /\b(raw|uncooked|thighs?|drumsticks?|wings?|legs?|livers?|hearts?|gizzards?|skin|whole|ground|minced?|nuggets?|patty|patties|sausages?|salami|bacon|broth|stock|soup|fried|breaded|keema|qeema|kheema|biryani|pulao|pulav|pilaf|pilau|curry|salan|shorba|karahi|handi|korma|qorma|haleem|nihari|kofta|kebabs?|kababs?|samosas?|rolls?|burgers?|sandwich(?:es)?|shawarma|pizza|salad)\b/,
    // ("grilled" / "roasted" / "tandoori" chicken is still chicken breast in practice and the
    // cooked entry is the right answer for it — only coatings, organs and other cuts are out.)
    query: 'Chicken, broilers or fryers, breast, meat only, cooked, stewed',
    // Must name the cooking method: USDA carries roasted/stewed/fried variants of the
    // identical cut, and a looser pattern silently pins whichever one ranks first.
    pick: /chicken.*breast.*meat only.*cooked.*stewed/
  }, {
    id: 'cooking-oil',
    // The decomposer emits a "cooking oil" component for anything fried or in gravy,
    // so this is the single most-logged ingredient in the whole database — and it was
    // landing on three different names for the same fat. \boil\b matters: an unanchored
    // "oil" also matches "brOILer", which would pin every chicken entry to fat.
    when: /\b(cooking|vegetable|frying|refined)?\s*oils?\b/,
    // Named oils are genuinely different foods with different fatty-acid profiles and,
    // for the ones people cook with deliberately, different reasons for being logged.
    not: /\b(olive|coconut|sesame|mustard|peanut|groundnut|avocado|walnut|almond|flax|fish|cod|castor|palm|ghee|butter)\b/,
    query: 'Vegetable oil, NFS',
    pick: /^vegetable oil, nfs$/
  }, {
    id: 'sugar-white',
    // Pure consolidation: "Sugar, NFS" and "Sugar, white, granulated or lump" are the
    // same 387 kcal/100g, so nothing about the numbers changes. What changes is that
    // 60 entries stop being two foods, so sugar can appear once in the repeat lists.
    when: /\bsugars?\b/,
    not: /\b(free|less|substitute|brown|jaggery|gur|palm|coconut|icing|powdered|cane juice|syrup|cookie|cookies|wafer|candy|snap peas?|snap pea)\b/,
    query: 'Sugar, NFS',
    pick: /^sugar, nfs$/
  }];
  // The pin that applies to a search query, or null. Longest-standing behaviour when
  // nothing matches: the ordinary ranked search, untouched.
  function foodPin(query) {
    const q = ' ' + (query || '').toLowerCase() + ' ';
    return FOOD_PINS.find(p => p.when.test(q) && !(p.not && p.not.test(q))) || null;
  }
  function pinMatches(food, pin) {
    return !!(pin && food && pin.pick.test((food.name || '').toLowerCase()));
  }
  // Move the pinned entry to the front of a ranked list. Returns the list untouched when
  // USDA didn't return it — a pin expresses a preference among real results, it never
  // fabricates one.
  function applyPin(ranked, pin) {
    if (!pin || !ranked || !ranked.length) return ranked || [];
    const i = ranked.findIndex(f => pinMatches(f, pin));
    if (i <= 0) return ranked;
    const out = ranked.slice();
    out.unshift(out.splice(i, 1)[0]);
    return out;
  }

  // ---- Food identity ---------------------------------------------------------
  // Calories cannot establish what a food IS. Milk powder and a protein supplement are
  // both ~400-500 kcal/100g; "cooked masoor dal" and "Breadfruit, cooked" are 116 vs 123.
  // All three passed the energy-density check and landed in the ledger. Identity is
  // judged here, separately from calories, in three layers:
  //   1. aliases  — rewrite a regional or ambiguous name into the USDA wording that
  //                 actually returns the right food, and say what a match must contain;
  //   2. guards   — food categories that are never the answer unless asked for;
  //   3. a content-word check — at least one real food word from the query (not
  //                 "cooked", "plain", ...) must appear in the record's name.
  // A record that fails is still offered in the picker, but never picked by default.
  // The query strings marked (verified) were replayed against USDA on 17 Oct 2026
  // (macros-tracker-review-2026-10-17/curated-query-replays.json). The others rely on
  // `need`: if USDA returns nothing that satisfies it, the AI estimate is used instead.
  // egg, ground meat, yogurt, skimmed milk, flours, biscuit, rusk and chocolate were added on
  // 23 Dec 2026. Each query is the name of a record USDA has already returned to this app
  // (they are in the exported ledger), so the wording is known to exist.
  const FOOD_ALIASES = [{
    // "egg" returned "Egg, creamed" (7.8 g protein against 12.6) in 4 of 10 parses.
    id: 'egg', label: 'a whole egg',
    when: /\b(eggs?|anda|anday)\b/,
    not: /\b(whites?|yolks?|fried|omelet\w*|scrambled|poached|creamed|noodles?|rolls?|curry|salan|salad|sandwich|plant|duck|quail|paratha|burger|rice|custard|powder|substitute|biryani|pulao|halwa|pudding)\b/,
    query: prep => prep.state === 'raw' ? 'Egg, whole, raw' : 'Egg, whole, cooked, hard-boiled',
    need: /^eggs?, whole\b/,
    avoid: /\b(fried|omelet|scrambled|dried)\b/
  }, {
    id: 'chicken-mince', label: 'ground chicken',
    when: /\bchicken\b.*\b(minced?|keema|qeema|ground)\b|\b(minced?|keema|qeema|ground)\b.*\bchicken\b/,
    query: prep => prep.state === 'raw' ? 'Chicken, ground, raw' : 'Chicken, ground, crumbles, cooked, pan-browned',
    need: /\bchicken, ground\b/
  }, {
    id: 'lamb-mince', label: 'ground lamb or mutton',
    when: /\b(mutton|lamb|goat)\b.*\b(minced?|keema|qeema|ground)\b|\b(minced?|ground)\b.*\b(mutton|lamb|goat)\b/,
    query: prep => prep.state === 'raw' ? 'Lamb, ground, raw' : 'Lamb, ground, cooked, broiled',
    need: /\blamb, ground\b/
  }, {
    id: 'beef-mince', label: 'ground beef',
    when: /\bbeef\b.*\b(minced?|keema|qeema|ground)\b|\b(minced?|ground)\b.*\bbeef\b|^\s*(keema|qeema|mince)\s*$/,
    query: prep => prep.state === 'raw' ? 'Beef, ground, raw' : 'Beef, ground',
    need: /\bbeef, ground\b/,
    avoid: /\bpatty\b/
  }, {
    // "gram flour" returned "Pigeon peas (red gram), mature seeds, raw".
    id: 'besan', label: 'gram flour (besan)',
    when: /\b(besan|gram flour|chickpea flour)\b/,
    query: () => 'Chickpea flour (besan)',
    need: /\b(chickpea flour|besan)\b/
  }, {
    id: 'kidney', label: 'kidney beans',
    when: /\b(kidney beans?|rajmah?)\b/,
    query: prep => prep.state === 'raw' || prep.state === 'dry'
      ? 'Beans, kidney, red, mature seeds, raw' : 'Beans, kidney, red, mature seeds, cooked, boiled, without salt',
    need: /\bkidney\b/,
    // "Kidney beans, NFS" (177 kcal) already includes cooking fat.
    avoid: /\b(curry|soup|chili|0% moisture|nfs|(?<!no added |no )fat added)\b|with fat/
  }, {
    // "Yogurt, NFS" (94 kcal) averages in sweetened yogurt; home dahi is plain whole-milk.
    id: 'yogurt', label: 'plain yogurt',
    when: /\b(yogh?urt|dahi|curd)\b/,
    not: /\b(greek|low[- ]?fat|non-?fat|fat[- ]free|skim\w*|fruit|flavou?red|vanilla|sweet\w*|frozen|drink|liquid|strawberry|mango|chocolate|honey|raita|bean|bhalla|baray)\b/,
    query: () => 'Yogurt, plain, whole milk',
    need: /^yogurt, (plain|whole milk, plain)\b/,
    avoid: /\b(nonfat|skim)\b/
  }, {
    // "skimmed milk" is not USDA's word: it returned "Milk, NFS" (52 kcal, not 34).
    id: 'skim-milk', label: 'skimmed milk',
    when: /\b(skim|skimmed|non-?fat|fat[- ]free) milk\b(?!,? powder)/,
    not: /\b(powder|powdered|dry|dried)\b/,
    query: () => 'Milk, fat free (skim)',
    need: /^milk, (fat free|nonfat|skim)/
  }, {
    id: 'maida', label: 'white wheat flour',
    when: /\bmaida\b/,
    query: () => 'Wheat flour, white, all-purpose, unenriched',
    need: /\b(wheat flours?|flour, wheat)\b/,
    avoid: /\bwhole\b/
  }, {
    id: 'rusk', label: 'rusk',
    when: /\brusks?\b/,
    query: () => 'Crackers, rusk toast',
    need: /\brusk\b/
  }, {
    // A USDA "Biscuit" is a soft American bread roll. What is called a biscuit here is a cookie.
    id: 'biscuit', label: 'a sweet biscuit (cookie)',
    when: /\bbiscuits?\b/,
    not: /\b(chocolate|cream|wafer|oreo|sandwich|lady ?finger|coconut|peanut|salted|zeera|buttermilk)\b/,
    query: (prep, q) => /\bdigestives?\b/.test(q) ? 'Graham crackers' : 'Cookies, butter, commercially prepared, enriched',
    need: /^(cookies?|graham crackers?|crackers, graham)\b/,
    avoid: /\b(chocolate|coconut|batter|dough|mix|brownies?|marshmallow|peanut|fudge|sandwich|reduced)\b/
  }, {
    // Plain "chocolate" returned "Waffle, chocolate". Chocolate as a flavour of something
    // else ("chocolate cake") does not match this.
    id: 'chocolate', label: 'chocolate',
    when: /^\s*(milk |dark |plain )?chocolate( bars?| pieces?)?\s*$/,
    query: (prep, q) => /\bdark\b/.test(q) ? 'Chocolate, dark, 60-69% cacao solids' : 'Candies, milk chocolate',
    need: /^(cand(y|ies), (milk )?chocolate|milk chocolate|chocolate candy|chocolate, dark)\b/,
    avoid: /\b(filled|coated|caramel|nuts?|almonds?)\b/
  }, {
    id: 'lentils', label: 'lentils',
    when: /\b(masoor|red lentils?|lentils?|da?al|dhal)\b/,
    not: /\b(moong|mung|chana|urad|maash|mash|makhani)\b/,
    query: prep => prep.state === 'raw' || prep.state === 'dry'
      ? 'Lentils, raw'
      : 'Lentils, mature seeds, cooked, boiled, without salt',          // (verified)
    need: /\blentils?\b/,
    // USDA's "Lentils, raw" search also returns "Lentil curry", "Soup, lentil" and
    // "Lentil curry with rice" (checked 17 Oct 2026). Those carry their own oil, and the
    // parser already logs a separate cooking-oil component, so they would count it twice.
    // FNDDS "X, from dried, fat added" records have the same problem.
    avoid: /\b(curry|soup|with rice|sprouted|fat added)\b/
  }, {
    // Urad / maash dal is black gram, which USDA calls mungo beans. Without this alias,
    // "cooked urad dal" returned Dal, Dove, Calamari and Breadfruit (app cache, 17 Oct 2026).
    id: 'urad', label: 'black gram (mungo beans)',
    when: /\b(urad|maash|mash da?al|black gram)\b/,
    query: prep => prep.state === 'raw' || prep.state === 'dry'
      ? 'Mungo beans, mature seeds, raw' : 'Mungo beans, mature seeds, cooked, boiled, without salt',
    need: /\bmungo\b/,
    avoid: /\b(curry|soup|fat added)\b/
  }, {
    id: 'mung', label: 'mung beans',
    when: /\b(moong|mung)\b/,
    query: prep => prep.state === 'raw' || prep.state === 'dry'
      ? 'Mung beans, mature seeds, raw' : 'Mung beans, mature seeds, cooked, boiled, without salt',
    need: /\bmung\b/,
    avoid: /\b(curry|soup|with rice|sprouted|fat added)\b/
  }, {
    id: 'chickpeas', label: 'chickpeas',
    when: /\b(chana|channa|chole|chickpeas?|garbanzo|bengal gram)\b/,
    query: prep => prep.state === 'raw' || prep.state === 'dry'
      ? 'Chickpeas, mature seeds, raw' : 'Chickpeas, mature seeds, cooked, boiled, without salt',
    need: /\bchickpeas?\b/,
    // The app's cached "chickpeas" search returns "Chickpea flour (besan)" and
    // "Chickpeas, from dried, fat added" among the top results.
    avoid: /\b(curry|soup|with rice|hummus|flour|fat added)\b/
  }, {
    id: 'milk-powder', label: 'dried milk',
    when: /\b(milk powder|powdered milk|dry milk|dried milk|milk,? dry)\b/,
    query: (prep, q) => /\b(skim|skimmed|non-?fat|fat[- ]free)\b/.test(q)
      ? 'Milk, dry, nonfat' : 'Milk, dry, whole, without added vitamin D',  // whole: (verified)
    need: /^milk, dry\b/
  }, {
    id: 'sugar-syrup', label: 'sugar syrup',
    when: /\b(sugar syrup|simple syrup|chashni|sheera|sugar solution)\b/,
    query: () => 'Simple syrup',                                         // (verified)
    need: /\b(simple syrup|syrup, nfs)\b/
  }, {
    // The app's cached "bread bun" search returned "Bao bun", "Cinnamon buns, frosted",
    // "Veggie burger, on bun" and "Sloppy joe, no bun" before the plain roll
    // "Roll, white, hamburger bun" (17 Oct 2026). Any plain bun is sent to that record.
    id: 'bun', label: 'a plain bread roll or bun',
    when: /\b(buns?|bread rolls?|burger rolls?)\b/,
    not: /\b(bao|cinnamon|honey|sweet|hot cross|chelsea|sticky)\b/,
    query: () => 'Roll, white, hamburger bun',
    need: /\b(rolls?|buns?)\b/,
    avoid: /\b(hamburger,|patty|on (\w+[ -]){0,2}bun|bao|cinnamon|honey|sweet|no bun|sloppy|chili|veggie burger|sandwich)\b/
  }, {
    id: 'vermicelli', label: 'wheat vermicelli or pasta',
    when: /\b(vermicelli|seviyan|sewai|sevai|sawaiyan)\b/,
    not: /\b(rice|soy)\b/,
    query: prep => prep.state === 'raw' || prep.state === 'dry' ? 'Pasta, dry, enriched' : 'Pasta, cooked, enriched',
    need: /\b(pasta|spaghetti|macaroni|vermicelli)\b/,
    // USDA has no plain wheat vermicelli: the app's cached "vermicelli" search returned
    // only soy vermicelli and "Rice and vermicelli mix" (17 Oct 2026). Seviyan is a thin
    // wheat pasta, so plain pasta is the closest record. Finished dishes ("Macaroni and
    // cheese", "Pasta with tomato sauce") and the rice mixes are excluded.
    avoid: /\b(soy|soybeans|with|and cheese|sauce|salad|soup|casserole|mix|rice)\b/
  }];
  function foodAlias(query) {
    const q = ' ' + String(query || '').toLowerCase() + ' ';
    return FOOD_ALIASES.find(a => a.when.test(q) && !(a.not && a.not.test(q))) || null;
  }
  // The USDA query an alias sends; null when no alias applies. prep = {state, addedFat}.
  function aliasQuery(query, prep) {
    const a = foodAlias(query);
    const q = String(query || '').toLowerCase();
    return a ? a.query(COOKED_NAME.test(q) ? Object.assign({}, prep, { state: 'cooked' }) : prep || {}, q) : null;
  }
  // Categories that are a different food, whatever their calories, unless the query
  // itself asks for them ("protein shake" may match a supplement; "milk powder" may not).
  const IDENTITY_GUARDS = [
    { re: /\b(protein supplement|nutritional powder|muscle milk|meal replacement|protein powder)\b/,
      unless: /\b(protein|whey|supplement|shake|muscle milk|meal replacement)\b/, what: 'a protein supplement' },
    { re: /\bpopcorn\b/, unless: /\bpopcorn\b/, what: 'popcorn' },
    { re: /\b(infant formula|baby ?food|babyfood)\b/, unless: /\b(infant|baby)\b/, what: 'baby food' },
    { re: /\(0% moisture\)/, unless: /\b(dry matter|0% moisture)\b/, what: 'a dry-matter (0% moisture) analysis, not food as eaten' },
    { re: /\bmade from soy\b/, unless: /\bsoy\b/, what: 'a soy product' },
    { re: /\bbao\b/, unless: /\bbao\b/, what: 'a bao bun' },
    { re: /\bsugar[- ]free\b/, unless: /\b(sugar[- ]free|diet|zero)\b/, what: 'a sugar-free product' },
    { re: /\b(candies|candy)\b/, unless: /\b(candy|candies|sweets?|chocolates?|marshmallows?|toffee|jell(y|ies))\b/, what: 'a candy' },
    // Finished dishes and baked goods standing in for an ingredient. All of these reached the
    // ledger: "fish" as "Fish curry" (5 g protein, not 22), "chocolate" as "Waffle, chocolate",
    // "hamburger bun" as a whole hamburger, "cookie butter" as "Cookie, peanut butter".
    { re: /\b(curry|soup|casserole|hamburger, |cheeseburger|on (\w+[ -]){0,2}bun|creamed|mole sauce|stew(?! meat)|salad(?! greens))\b/,
      unless: /\b(curry|salan|soup|shorba|casserole|(ham|cheese)?burgers?|creamed|stew|salad|karahi|masala)\b/, what: 'a finished dish' },
    { re: /\b(waffles?|cookies?|cakes?|doughnuts?|muffins?|brownies?|ice creams?|puddings?)\b/,
      unless: /\b(waffles?|cookies?|biscuits?|cakes?|rusks?|oreos?|dough?nuts?|donuts?|muffins?|brownies?|ice[- ]?creams?|kulfi|puddings?|kheer|custard|wafers?|desserts?|sweets?|pastry|pastries|shortbread|sponge|cones?|sundaes?|cream rolls?)\b/, what: 'a baked good or dessert' },
    { re: /^\s*bread\b/, unless: /\b(breads?|toasts?|rotis?|chapp?att?is?|phulkas?|naans?|nans?|kulcha|parath?as?|pitas?|puris?|baguette|sandwich(es)?|flatbreads?|tortillas?|crumbs?|slices?|loaf|sourdough|buns?|rolls?)\b/, what: 'a bread' },
    { re: /\bpeanut\b/, unless: /\b(peanuts?|groundnuts?|nuts?)\b/, what: 'a peanut product' },
    { re: /\b(feet|giblets|gizzards?|livers?|hearts?|necks?|tongue|brains?)\b/, unless: /\b(feet|foot|giblets|gizzards?|livers?|kaleji|hearts?|necks?|tongue|brains?|maghaz|pota|paye|artichoke)\b/, what: 'offal' },
    // The app's cached "milk solids" search returns "Cheese, cotija, solid" — the likely
    // route by which Cotija landed inside gulab jamun on 18 Aug and 5 Oct (review 2026-10-17).
    { re: /\bcheese\b/, unless: /\b(cheese|paneer|cheddar|mozzarella|cotija|feta|parmesan|ricotta|halloumi)\b/, what: 'a cheese' }
  ];
  // Words that describe preparation or portion, not which food it is.
  const PREP_WORDS = new Set(('cooked raw boiled fried deep shallow pan plain homemade home made fresh frozen ' +
    'cooking small large medium piece pieces slice slices sliced chopped grilled roasted baked steamed ' +
    'stewed mashed dry dried with without and the added salt nfs style ground minced mince seed seeds').split(' '));
  // Regional and spelling variants: a query word may be satisfied by any of these.
  const FOOD_SYNONYMS = {
    dal: ['lentil'], daal: ['lentil'], dhal: ['lentil'], ghee: ['ghee', 'butter'],
    curd: ['yogurt'], dahi: ['yogurt'], yoghurt: ['yogurt'], atta: ['wheat', 'flour'], maida: ['wheat', 'flour'],
    chawal: ['rice'], aloo: ['potato'], anda: ['egg'], paneer: ['paneer', 'cheese'], chana: ['chickpea'],
    roti: ['roti', 'chapati', 'chappatti', 'chapatti'], chapati: ['chapati', 'chappatti', 'roti'],
    chapatti: ['chapati', 'chappatti', 'roti'], phulka: ['chapati', 'chappatti', 'roti'],
    keema: ['beef', 'lamb', 'mutton', 'chicken', 'ground'], qeema: ['beef', 'lamb', 'mutton', 'chicken', 'ground'],
    mince: ['beef', 'lamb', 'mutton', 'chicken', 'ground'], mutton: ['mutton', 'lamb', 'goat'],
    gosht: ['mutton', 'lamb', 'goat', 'beef'], sabzi: ['vegetable'],
    // Stemming "fries" gives "fri", which matches "Calamari, fried" (app cache, 17 Oct 2026).
    fries: ['fries', 'french fr'], chips: ['chips', 'french fr'],
    salan: ['salan', 'curry'], kabab: ['kabab', 'kebab'], kebab: ['kabab', 'kebab'],
    korma: ['korma', 'qorma'], qorma: ['korma', 'qorma'], oreo: ['oreo', 'sandwich'], chilli: ['chil'], chili: ['chil']
  };
  // Words that only name a broad class. "mascarpone cheese" is not matched by "Cheese,
  // Monterey" just because both are cheese; the specific word has to appear when there is one.
  const CLASS_WORDS = new Set('cheese sauce biscuit biscuits cookie cookies vegetable vegetables mixed sweet food spread filling'.split(' '));
  const DISH_WORDS = new Set('karahi curry salan biryani handi korma qorma nihari haleem kofta kebab kabab tikka'.split(' '));
  const stemWord = w => w.replace(/(es|s)$/, '');
  // A word with listed synonyms matches only itself or those, never a stem of itself.
  const wordForms = w => FOOD_SYNONYMS[w] ? [w].concat(FOOD_SYNONYMS[w]) : [stemWord(w)];
  // '' when the record can plausibly be the food asked for; otherwise a short reason
  // for the review screen. query = the user's / parser's own words, not an alias query.
  function identityIssue(foodName, query) {
    const n = ' ' + String(foodName || '').toLowerCase() + ' ';
    const q = ' ' + String(query || '').toLowerCase() + ' ';
    if (!q.trim()) return '';
    const guard = IDENTITY_GUARDS.find(g => g.re.test(n) && !g.unless.test(q));
    if (guard) return `this is ${guard.what}`;
    const alias = foodAlias(q);
    if (alias) {
      if (alias.avoid && alias.avoid.test(n)) return `not ${alias.label}`;
      return alias.need.test(n.trim()) ? '' : `not ${alias.label}`;
    }
    const all = q.split(/[^a-z]+/).filter(w => w.length > 2 && !PREP_WORDS.has(w));
    if (!all.length) return '';
    // A named dish has to be that dish: "chicken karahi" is not matched by plain chicken.
    const dish = all.find(w => DISH_WORDS.has(w));
    if (dish && !(FOOD_SYNONYMS[dish] || [dish]).some(f => n.includes(f))) return `not a ${dish} record`;
    const specific = all.filter(w => !CLASS_WORDS.has(w));
    const words = specific.length ? specific : all;
    const hit = words.some(w => wordForms(w).some(f => n.includes(f)));
    return hit ? '' : `“${String(query).trim()}” does not appear in this record`;
  }
  // Raw versus cooked, for foods whose weight changes a lot in the pan. Raw mince is 143 kcal
  // and 17 g protein per 100 g, cooked 189 and 23, so the wrong state misses a quarter of the
  // protein. Only a stated raw/dry weight accepts a raw record; unknown is read as cooked, as
  // the aliases and the chicken pin already do. Fruit, vegetables and eggs are left alone:
  // their raw records are close enough to be the right answer.
  const STATE_MATTERS = /\b(chicken|beef|mutton|lamb|goat|gosht|veal|turkey|fish|prawns?|shrimps?|minced?|keema|qeema|lentils?|da?al|dhal|chana|chickpeas?|beans?|rajma|rice|chawal|pasta|macaroni|spaghetti)\b/;
  const COOKED_NAME = /\b(cooked|boiled|steamed)\b/;
  function prepIssue(foodName, query, prep) {
    const n = String(foodName || '').toLowerCase();
    const q = String(query || '').toLowerCase();
    if (!STATE_MATTERS.test(q) || /\b(flour|besan|oil|stock|broth|sauce)\b/.test(q)) return '';
    const state = prep && prep.state;
    // The name wins over the state field: the parser has sent "cooked lentils" marked dry.
    const wantRaw = !COOKED_NAME.test(q) && (state === 'raw' || state === 'dry' || /\b(raw|uncooked|dry|dried)\b/.test(q));
    const cooked = /\b(cooked|boiled|stewed|roasted|grilled|broiled|braised|baked|fried|pan-browned|from raw|canned|sauteed)\b/.test(n);
    const raw = !cooked && /\b(raw|uncooked|dry)\b/.test(n);
    if (raw && !wantRaw) return 'this record is for the raw or dry weight';
    if (cooked && wantRaw) return 'this record is for the cooked weight';
    return '';
  }

  // ---- Local reference records -------------------------------------------------
  // Foods USDA represents badly for a Pakistani kitchen. USDA's "Bread, chappatti or
  // roti" (299 kcal, 9.2 g fat) is identical to its FROZEN COMMERCIAL whole-wheat roti;
  // a plain home roti has about 1 g fat. Values are per 100 g as eaten, transcribed
  // from UK CoFID 2021, sheet "1.3 Proximates" (columns J protein, K fat, L carbohydrate,
  // M kcal, Q total sugars; rows in macros-tracker-review-2026-10-17/cofid-2021.selected.json).
  // NOTE: CoFID carbohydrate is AVAILABLE carbohydrate (no fibre, as monosaccharide
  // equivalents); USDA's is total by difference. cBasis records that, so the two are
  // not silently treated as the same measure.
  const COFID = (code, name, kcal, p, f, c, sug) => ({
    id: 'cofid:' + code, name: `${name} (CoFID ${code})`, src: 'CoFID 2021',
    base: { kcal, p, f, c, sug, cBasis: 'available',
      _known: { kcal: true, p: true, f: true, c: true, sug: true, fsug: true } }
  });
  // Finished desi dishes, for when a dish is logged whole ("biryani") rather than split into
  // ingredients. Pakistan Food Composition Table (revised 2001), printed pages 49-52, per 100 g
  // edible portion. Its chapal kabab (5 g protein), shami kabab (3 g fat) and gajar halwa
  // (410 kcal) are left out: they do not look like the fried or home versions people eat.
  const PKFCT = (no, name, kcal, p, f, c, fib) => ({
    id: 'pkfct:' + no, name: `${name} (Pakistan FCT ${no})`, src: 'Pakistan FCT 2001',
    base: { kcal, p, f, c, fib: fib == null ? 0 : fib, cBasis: 'available',
      _known: { kcal: true, p: true, f: true, c: true, fib: fib != null, sug: false, fsug: false } }
  });
  const LOCAL_FOODS = {
    aloGosht:     PKFCT(3, 'Aloo gosht, potato and meat salan', 120, 7.0, 4.0, 13.0, 2.0),
    pulaoMeat:    PKFCT(6, 'Pulao gosht, rice with beef', 179, 11.0, 6.0, 18.9, 1.1),
    chickenCurry: PKFCT(9, 'Chicken curry (salan)', 167, 9.8, 8.5, 11.7, 0),
    haleem:       PKFCT(10, 'Haleem', 156, 10.2, 2.0, 23.2, 1.0),
    friedFish:    PKFCT(11, 'Machli, fried fish', 237, 23.7, 14.2, 1.8, 0.3),
    biryani:      PKFCT(13, 'Biryani, rice with meat', 197, 9.1, 6.7, 23.8, 0.8),
    halwaSuji:    PKFCT(14, 'Halwa suji (sooji)', 337, 2.9, 12.0, 52.1, null),   // printed fibre, 12 g, is not credible for semolina, sugar and ghee
    zarda:        PKFCT(15, 'Zarda, sweet rice', 246, 4.5, 4.0, 46.5, 0.5),
    kheer:        PKFCT(16, 'Kheer, rice pudding', 125, 3.6, 2.7, 18.2, 0.2),
    pulaoPlain:   COFID('11-968', 'Pulao (pilau rice), plain, homemade', 134, 2.5, 3.7, 24.3, 0.8),
    pakora:       COFID('15-620', 'Pakora, vegetable, takeaway', 293, 8.4, 22.0, 16.5, 1.5),
    raita:        COFID('17-832', 'Raita, homemade', 57, 4.4, 2.4, 5.8, 5.8),
    lassiSweet:   COFID('12-373', 'Lassi, sweetened', 65, 2.6, 0.9, 12.3, 11.9),
    chapatiPlain: COFID('11-459', 'Chapati, made without fat', 202, 7.3, 1.0, 43.7, 1.6),
    chapatiFat:   COFID('11-987', 'Chapati, made with fat', 328, 8.1, 12.8, 48.3, 1.8),
    paratha:      COFID('11-1104', 'Paratha, homemade', 333, 7.8, 14.4, 45.8, 0.7),
    parathaMooli: COFID('11-912', 'Mooli paratha, homemade', 171, 5.9, 2.3, 33.8, 1.8),
    puri:         COFID('11-911', 'Puri, homemade', 366, 7.2, 22.3, 36.5, 1.2),
    gulabHome:    COFID('11-1081', 'Gulab jamun, homemade', 273, 6.5, 6.6, 49.9, 35.6),
    gulabRetail:  COFID('11-1083', 'Gulab jamun, retail', 306, 7.2, 12.8, 43.3, 38.9)
  };
  // Local records offered for a query, best first. prep.addedFat: 'none' | 'some' | 'unknown'.
  // A roti with no stated fat defaults to the no-fat record: a home roti is cooked dry on
  // a tawa unless ghee is added. Say "roti with ghee" and the with-fat record leads.
  function localCandidates(query, prep) {
    const q = ' ' + String(query || '').toLowerCase() + ' ';
    const fat = (prep && prep.addedFat) || 'unknown';
    const L = LOCAL_FOODS;
    if (/\b(roti|chapatt?i|chappatt?i|phulka)s?\b/.test(q)) {
      const withFat = fat === 'some' || /\b(ghee|butter|oil)\b/.test(q);
      return withFat ? [L.chapatiFat, L.chapatiPlain] : [L.chapatiPlain, L.chapatiFat];
    }
    if (/\b(parath?as?|parontha|parata)\b/.test(q))
      return /\b(mooli|radish)\b/.test(q) ? [L.parathaMooli, L.paratha] : [L.paratha];
    if (/\b(puris?|pooris?)\b/.test(q)) return [L.puri];
    if (/\bgulab\s*ja(m|mu)[a-z]*\b/.test(q)) return [L.gulabHome, L.gulabRetail];
    // Whole dishes. A part of a dish ("biryani rice", "curry sauce") is not the dish: it
    // comes from the parser with its meat and oil listed separately, so it stays out.
    if (/\b(masala|spices?|sauce|powder|paste|gravy|leaves|dough|batter|mix)\b/.test(q)) return [];
    const meatless = /\b(veg\w*|aloo|potato|egg|anda|prawn|matar|peas?|chana|plain)\b/.test(q);
    if (/\bbiryani\b/.test(q) && !/\brice\b/.test(q)) return meatless ? [] : [L.biryani];
    if (/\b(pulao|pulav|pilau)\b/.test(q) && !/\brice\b/.test(q))
      return /\b(chicken|beef|mutton|gosht|lamb|meat|yakhni)\b/.test(q) ? [L.pulaoMeat, L.pulaoPlain] : [L.pulaoPlain, L.pulaoMeat];
    if (/\b(aloo|alu)\s+(gosht|ghosht)\b/.test(q)) return [L.aloGosht];
    if (/\bchicken\s+(curry|salan)\b/.test(q) && !/\brice\b/.test(q)) return [L.chickenCurry];
    if (/\bhaleem\b/.test(q)) return [L.haleem];
    if (/\b(fried (fish|machh?li)|(fish|machh?li) fry)\b/.test(q)) return [L.friedFish];
    if (/\b(sooji|suji|semolina)\b.*\bhalwa\b|\bhalwa\b.*\b(sooji|suji)\b/.test(q)) return [L.halwaSuji];
    if (/\bzarda\b/.test(q)) return [L.zarda];
    if (/\bkheer\b/.test(q)) return [L.kheer];
    if (/\bpakor[ai]s?\b/.test(q)) return [L.pakora];
    if (/\braita\b/.test(q)) return [L.raita];
    if (/\blassi\b/.test(q) && !/\b(salt\w*|namkeen|plain|mango)\b/.test(q)) return [L.lassiSweet];
    return [];
  }

  // Given ranked candidates and a trusted AI per-100g calorie prior, decide the DEFAULT
  // pick. USDA sometimes returns the wrong food entirely — a generic "water" at 40 kcal,
  // a cousin ingredient — and ranking alone can still float it to the top. When the best
  // match's energy density is implausibly far from the prior, prefer the highest-ranked
  // candidate that DOES land near it; if none do, trust the AI estimate over a clearly
  // wrong match. Returns 'u<index>' for candidates[index], or 'est' for the AI estimate.
  // pin (optional): when the pinned entry is present it is the answer, full stop — it is
  // a deliberate hardcoding and outranks the estimate-plausibility check.
  // query (optional): what was asked for. A candidate that fails identityIssue or is an
  // incomplete record is never the default, however close its calories are — calories
  // are a sanity check on a match, not evidence of one.
  const SEL_LN_TOL = Math.log(1.8);   // >1.8x or <0.55x off the prior = wrong food, not mere imprecision
  // prep (optional): a record in the wrong state (see prepIssue) is not picked by default either.
  function defaultSelection(ranked, estKcal, pin, query, prep) {
    if (!ranked || !ranked.length) return 'est';
    if (pin) {
      const p = ranked.findIndex(f => pinMatches(f, pin));
      if (p >= 0) return 'u' + p;
    }
    const sound = f => !(f.base && f.base.incomplete) && !(query && identityIssue(f.name, query))
      && !(query && prep && prepIssue(f.name, query, prep));
    if (!(estKcal > 0)) {                               // no prior to judge against
      const j = ranked.findIndex(sound);
      return 'u' + Math.max(0, j);                      // no estimate to fall back to: keep the top match, flagged
    }
    const within = f => { const k = f.base && f.base.kcal; return sound(f) && k > 0 && Math.abs(Math.log(k / estKcal)) <= SEL_LN_TOL; };
    if (within(ranked[0])) return 'u0';                 // best match already plausible
    const i = ranked.findIndex(within);                 // else the best candidate that is plausible
    if (i >= 0) return 'u' + i;
    return 'est';                                       // nothing plausible — estimate beats a wrong match
  }

  // ---- Body-fat change estimate ----------------------------------------------
  // Energy-balance rule of thumb: ~7700 kcal ≈ 1 kg of body fat. Maintenance isn't a
  // single number (activity and metabolism vary), so the caller passes a band and the
  // result is a band too: the LOW maintenance bound produces the largest surplus (most
  // fat gained), the HIGH bound the least. intakes = per-day kcal for days actually
  // logged (untracked days are the caller's job to exclude). Positive kg = gained.
  const KCAL_PER_KG_FAT = 7700;
  function fatEstimate(intakes, maintLow, maintHigh) {
    const n = intakes.length;
    const sum = intakes.reduce((a, b) => a + (+b || 0), 0);
    const lo = Math.min(maintLow, maintHigh), hi = Math.max(maintLow, maintHigh);
    const kcalHigh = sum - lo * n;               // lower maintenance ⇒ bigger surplus
    const kcalLow = sum - hi * n;
    return { n, sum, kcalLow, kcalHigh, kgLow: kcalLow / KCAL_PER_KG_FAT, kgHigh: kcalHigh / KCAL_PER_KG_FAT };
  }


  // ---- Energy balance: intake measured against maintenance, day by day -------
  // The corridor answers "did I hit my goal"; this answers "where did I actually sit
  // relative to maintenance, and what has that added up to". They are different
  // questions, and the second is the one a bulk or a cut is actually made of: a single
  // ceiling breach means nothing, +150 kcal/day for three weeks is a third of a kilo.
  //
  // days = [{date, kcal, tdee, floor, ceil}] — floor/ceil are THAT DAY'S corridor, not
  // today's. With training/rest cycling the bounds swing hundreds of kcal between
  // consecutive days, and judging a whole window against one pair of numbers reads a
  // working schedule as a miss (the same error corridorDrift exists to avoid).
  //
  // `balance` is signed: positive is a surplus, negative a deficit, and neither is good
  // nor bad on its own — the goal decides that. The running `cum` is the point.
  function energyBalance(days, opts) {
    const xs = (days || [])
      .filter(d => d && d.date && +d.kcal > 0 && +d.tdee > 0)
      .slice().sort((a, b) => a.date < b.date ? -1 : 1);
    let cum = 0;
    const points = xs.map(d => {
      const bal = +d.kcal - +d.tdee;
      cum += bal;
      const floor = +d.floor || 0, ceil = +d.ceil || 0;
      const state = ceil > floor
        ? (+d.kcal > ceil ? 'over' : +d.kcal < floor ? 'under' : 'in')
        : 'unknown';
      return { date: d.date, kcal: Math.round(+d.kcal), tdee: Math.round(+d.tdee),
               balance: Math.round(bal), cum: Math.round(cum),
               floor: floor || null, ceil: ceil || null, state: state };
    });
    const n = points.length;
    const sum = n ? points[n - 1].cum : 0;
    const surplusDays = points.filter(p => p.balance > 0).length;
    return { n: n, points: points, sum: sum,
             avg: n ? Math.round(sum / n) : 0,
             predictedKg: n ? +(sum / KCAL_PER_KG_FAT).toFixed(2) : null,
             surplusDays: surplusDays, deficitDays: n - surplusDays,
             over: points.filter(p => p.state === 'over').length,
             under: points.filter(p => p.state === 'under').length,
             inside: points.filter(p => p.state === 'in').length,
             first: n ? points[0].date : null, last: n ? points[n - 1].date : null };
  }

  // Did the scale do what the energy math said it would? This is the only self-check the
  // app has on its own TDEE: predicted kg comes from Σ(intake − TDEE), actual kg from the
  // weigh-in trend over the same days. A persistent gap means the TDEE is wrong — or that
  // intake is being mis-logged, which is indistinguishable from here and is said out loud
  // rather than quietly blamed on the metabolism.
  //
  // IMPORTANT: 7700 kcal/kg is a FAT constant. Lean tissue, and the water and glycogen
  // that ride with it, are far cheaper per kg — so a surplus routinely puts actual ahead
  // of predicted without the TDEE being wrong at all. Hence the wide tolerance, the
  // minimum span, and a verdict that only points at the TDEE when the gap is too large
  // for a body-composition explanation to carry on its own.
  const BALANCE_MIN_DAYS = 14;
  const BALANCE_TOL_KG_PER_MONTH = 0.5;
  function balanceCheck(predictedKg, actualKg, days, opts) {
    const o = opts || {};
    const n = +days || 0;
    const base = { verdict: 'thin', n: n, predictedKg: predictedKg, actualKg: actualKg,
                   diffKg: null, tdeeShift: null, tolKg: null };
    if (predictedKg == null || actualKg == null) return base;
    if (n < (o.minDays > 0 ? o.minDays : BALANCE_MIN_DAYS)) return base;
    // Scale the tolerance to the window: 0.5 kg of drift across a month is noise, across
    // a week it is not, so a fixed kg band would be far too loose on short windows.
    const tol = (o.tolPerMonth > 0 ? o.tolPerMonth : BALANCE_TOL_KG_PER_MONTH) * (n / 30);
    const diff = +(actualKg - predictedKg).toFixed(2);
    // Gained more than predicted ⇒ the real balance ran more positive ⇒ maintenance is
    // LOWER than the estimate. tdeeShift is the correction to apply, in kcal/day.
    const shift = Math.round(-diff * KCAL_PER_KG_FAT / n);
    const verdict = Math.abs(diff) <= tol ? 'aligned' : (diff > 0 ? 'tdee-high' : 'tdee-low');
    return { verdict: verdict, n: n, predictedKg: predictedKg, actualKg: actualKg,
             diffKg: diff, tdeeShift: shift, tolKg: +tol.toFixed(2) };
  }

  // ---- TDEE: resting burn (Mifflin-St Jeor) + adaptive calibration -----------
  // Mifflin-St Jeor BMR (kcal/day), the modern standard. sex 'female' uses the −161
  // constant, anything else the male +5. Multiply by an activity factor for TDEE.
  function bmrMifflin(sex, kg, cm, age) {
    if (!(kg > 0) || !(cm > 0) || !(age > 0)) return 0;
    const s = sex === 'female' ? -161 : 5;
    return 10 * kg + 6.25 * cm - 5 * age + s;
  }
  // Blend the formula TDEE with what the logs actually reveal. Energy balance says a
  // steady weight change at a known average intake pins maintenance directly:
  //   dataTDEE = avgIntake − (weightChange in kcal). ratePerWeek(kg) × 7700 / 7 = kcal/day.
  // Confidence w ramps 0→1 as the sample grows from 7 to 28 days, so the number leans on
  // the formula early and on measured reality as the history accumulates — recalibrating
  // every day. Needs a real weight trend and some logged intake, else it's formula-only.
  function calibrateTDEE(formula, avgIntake, ratePerWeek, sampleDays, opts) {
    const o = opts || {};
    const hasData = avgIntake > 0 && sampleDays >= 7 && ratePerWeek != null;
    const dataTDEE = hasData ? avgIntake - (ratePerWeek / 7) * KCAL_PER_KG_FAT : null;
    let w = hasData ? Math.max(0, Math.min(1, (sampleDays - 7) / 21)) : 0;
    if (hasData && Object.keys(o).length) {
      const coverage = o.coverage == null ? 1 : Math.max(0, Math.min(1, +o.coverage || 0));
      const energySE = o.rateSEPerWeek == null ? 0 : Math.abs(+o.rateSEPerWeek) * KCAL_PER_KG_FAT / 7;
      const precision = energySE > 0 ? Math.max(0.2, Math.min(1, 200 / energySE)) : 1;
      const weighReliability = o.nWeighIns == null ? 1 : Math.max(0.1, Math.min(1, ((+o.nWeighIns||0)-1)/9));
      w *= coverage * precision * weighReliability;
    }
    const formulaN = formula > 0 ? formula : (dataTDEE || 0);
    const blended = dataTDEE != null ? Math.round(w * dataTDEE + (1 - w) * formulaN) : Math.round(formulaN);
    return { formula: Math.round(formulaN), hasFormula: formula > 0, dataTDEE: dataTDEE != null ? Math.round(dataTDEE) : null, blended, w,
             energySE:o.rateSEPerWeek==null?null:Math.round(Math.abs(+o.rateSEPerWeek)*KCAL_PER_KG_FAT/7),
             coverage:o.coverage==null?null:+o.coverage };
  }
  // Derive a calorie corridor from a maintenance (TDEE) number and a goal offset:
  //   cut −500, maintain 0, lean bulk +300, etc. The band is the ± half-width around the
  //   target centre. Rounded to the nearest 25 so the daily targets read cleanly and small
  //   TDEE wobble doesn't reprint the numbers. floor/ceil are what the corridor shows.
  function corridorFromTDEE(tdee, offset, band) {
    const r = x => Math.round(x / 25) * 25;
    const center = tdee + offset;
    return { floor: r(center - band), ceil: r(center + band), center };
  }
  // Bracketed intake pace: expected calories consumed by a given hour-of-day given a meal
  // plan. Each meal ramps over a 1-hour window centred on its time, so the curve sits flat
  // between meals and steps up around each — matching a real eating rhythm instead of a
  // straight line. meals = [{h: hoursOfDay, kcal}]. Returns raw kcal (caller scales it).
  function mealPaceKcal(nowH, meals) {
    let s = 0;
    (meals || []).forEach(m => {
      s += (m.kcal || 0) * Math.max(0, Math.min(1, (nowH - (m.h - 0.5)) / 1));
    });
    return s;
  }
  // Flag a micronutrient total against its daily reference. Nutrients you want to REACH
  // (fiber, potassium…): 'ok' ≥100%, 'low' ≥60%, 'verylow' below. Nutrients that are a
  // LIMIT (sodium, sugar): 'over' >100%, 'near' ≥80%, else 'ok'.
  function microStatus(value, target, isLimit) {
    if (!(target > 0)) return 'na';
    const r = value / target;
    if (isLimit) return r > 1 ? 'over' : (r >= 0.8 ? 'near' : 'ok');
    return r >= 1 ? 'ok' : (r >= 0.6 ? 'low' : 'verylow');
  }

  // ---- Micronutrient registry -----------------------------------------------
  // One canonical list of every micronutrient the panel can show, with a general adult
  // daily reference (m/f) and its unit. `core:true` marks the set USDA foods populate — the
  // panel shows those whenever any food is logged. The rest are supplement-only: the USDA
  // extractor doesn't read them off foods, so they surface only on days a supplement supplies
  // them, which is how a nutrient "not covered yet" gets added to the tab retroactively the
  // moment a label brings it in. `limit:true` is a ceiling (sodium, sugar), not a floor.
  // References are RDA/AI figures — general guidance, not medical advice.
  const MICRO_REF = [
    { key:'fib', name:'Fiber',            unit:'g',  m:38,   f:25,   limit:false, core:true },
    { key:'k',   name:'Potassium',        unit:'mg', m:3400, f:2600, limit:false, core:true, rec:true },
    { key:'mg',  name:'Magnesium',        unit:'mg', m:400,  f:310,  limit:false, core:true, rec:true },
    { key:'ca',  name:'Calcium',          unit:'mg', m:1000, f:1000, limit:false, core:true },
    { key:'fe',  name:'Iron',             unit:'mg', m:8,    f:18,   limit:false, core:true },
    { key:'zn',  name:'Zinc',             unit:'mg', m:11,   f:8,    limit:false, core:true },
    { key:'vc',  name:'Vitamin C',        unit:'mg', m:90,   f:75,   limit:false, core:true, rec:true },
    { key:'vd',  name:'Vitamin D',        unit:'µg', m:15,   f:15,   limit:false, core:true },
    { key:'na',  name:'Sodium',           unit:'mg', m:2300, f:2300, limit:true,  core:true, rec:true },
    // Free sugar (the added/juice/syrup share) is the one to cut — a tighter limit than total,
    // set to the AHA added-sugar guidance (36 g men / 25 g women). Total sugar stays as context.
    { key:'fsug', name:'Free sugar',      unit:'g',  m:36,   f:25,   limit:true,  core:true },
    { key:'sug', name:'Total sugar',      unit:'g',  m:50,   f:50,   limit:true,  core:true },
    // Supplement-sourced extras — shown only on days something actually supplies them.
    { key:'va',  name:'Vitamin A',        unit:'µg', m:900,  f:700,  limit:false },
    { key:'ve',  name:'Vitamin E',        unit:'mg', m:15,   f:15,   limit:false },
    { key:'vk',  name:'Vitamin K',        unit:'µg', m:120,  f:90,   limit:false },
    { key:'b1',  name:'Thiamin (B1)',     unit:'mg', m:1.2,  f:1.1,  limit:false },
    { key:'b2',  name:'Riboflavin (B2)',  unit:'mg', m:1.3,  f:1.1,  limit:false },
    { key:'b3',  name:'Niacin (B3)',      unit:'mg', m:16,   f:14,   limit:false },
    { key:'b5',  name:'Pantothenic (B5)', unit:'mg', m:5,    f:5,    limit:false },
    { key:'b6',  name:'Vitamin B6',       unit:'mg', m:1.3,  f:1.3,  limit:false },
    { key:'b7',  name:'Biotin (B7)',      unit:'µg', m:30,   f:30,   limit:false },
    { key:'b9',  name:'Folate (B9)',      unit:'µg', m:400,  f:400,  limit:false },
    { key:'b12', name:'Vitamin B12',      unit:'µg', m:2.4,  f:2.4,  limit:false },
    { key:'cho', name:'Choline',          unit:'mg', m:550,  f:425,  limit:false },
    { key:'cu',  name:'Copper',           unit:'mg', m:0.9,  f:0.9,  limit:false },
    { key:'se',  name:'Selenium',         unit:'µg', m:55,   f:55,   limit:false },
    { key:'mn',  name:'Manganese',        unit:'mg', m:2.3,  f:1.8,  limit:false },
    { key:'io',  name:'Iodine',           unit:'µg', m:150,  f:150,  limit:false },
    { key:'cr',  name:'Chromium',         unit:'µg', m:35,   f:25,   limit:false },
    { key:'mo',  name:'Molybdenum',       unit:'µg', m:45,   f:45,   limit:false }
  ];
  const MICRO_KEYS = MICRO_REF.map(m => m.key);
  function microRef(key) { return MICRO_REF.filter(m => m.key === key)[0] || null; }

  // Sum the per-dose micronutrient content of the supplements taken on a day. supps is the
  // protocol list, takenIds that day's dose log (the ids ticked). A protocol with no `.micros`
  // adds nothing; only registry keys with a positive value are counted, so an unknown or
  // zeroed field can never leak an untracked total into the panel.
  function sumSuppMicros(supps, takenIds) {
    const ids = takenIds || [];
    const out = {};
    (supps || []).forEach(s => {
      if (!s || !s.micros || ids.indexOf(s.id) < 0) return;
      MICRO_KEYS.forEach(k => {
        const v = +s.micros[k];
        if (v > 0) out[k] = (out[k] || 0) + v;
      });
    });
    return out;
  }

  // Rolling per-micronutrient averages over a trailing window. `days` is a list of
  // { date:'YYYY-MM-DD', micros:{key:val,…} } — each day's food+supplement totals — endDate the
  // last day to include (inclusive), windowDays the span. A day the user never logged is not a
  // zero-intake day, so only days that appear in `days` count: the average divides each
  // nutrient's total by the number of LOGGED days in the window, not the calendar span. That is
  // deliberately how a rarely-taken supplement reads as a low average (a B12 pill on 2 of 7 days
  // averages its dose over 7), which is the whole point — telling a nutrient that is consistently
  // short from one that was a single good/bad day. `n` reports how many days actually supplied
  // the nutrient, for a "on X of Y days" note. Returns
  // { window, loggedDays, byKey:{ key:{avg, sum, n, days} } }.
  function microAverages(days, endDate, windowDays, keys) {
    const endN = isoDay(endDate);
    const startN = endN - (Math.max(1, windowDays) - 1);
    const inWin = (days || []).filter(d => {
      if (!d || !d.date) return false;
      const n = isoDay(d.date);
      return n >= startN && n <= endN;
    });
    const denom = inWin.length;
    const byKey = {};
    (keys || []).forEach(k => {
      let sum = 0, n = 0, knownKcal = 0, totalKcal = 0;
      inWin.forEach(d => {
        const v = d.micros ? +d.micros[k] : 0;
        if (v > 0) { sum += v; n++; }
        const cv = d.coverage && d.coverage[k];
        if (cv) { knownKcal += +cv.knownKcal || 0; totalKcal += +cv.totalKcal || 0; }
      });
      byKey[k] = { avg: denom ? sum / denom : 0, sum: sum, n: n, days: denom,
                   coverage: totalKcal > 0 ? knownKcal / totalKcal : null,
                   knownKcal, totalKcal };
    });
    return { window: windowDays, loggedDays: denom, byKey: byKey };
  }

  // ---- Elemental mineral content --------------------------------------------
  // A mineral supplement's label weight is the whole salt, but only the mineral ION counts
  // toward intake: 1200 mg of calcium citrate is ~250 mg of elemental calcium, and it is the
  // 250 a tracker should add — not the 1200. These are the elemental mass fractions of the
  // common salts (mineral mass ÷ salt mass). Approximate — salts ship in varying hydrate
  // states — but close enough to turn a compound weight into the number that matters.
  const ELEMENTAL_FRACTION = {
    ca: { carbonate:0.40, phosphate:0.29, 'citrate malate':0.25, acetate:0.25, citrate:0.21, lactate:0.13, ascorbate:0.10, gluconate:0.09 },
    mg: { oxide:0.60, hydroxide:0.42, carbonate:0.29, malate:0.15, citrate:0.16, glycinate:0.14, bisglycinate:0.14, chloride:0.12, lactate:0.12, sulfate:0.10, taurate:0.09, threonate:0.072, gluconate:0.058 },
    fe: { fumarate:0.33, 'ferrous fumarate':0.33, sulfate:0.20, 'ferrous sulfate':0.20, bisglycinate:0.20, gluconate:0.12, 'ferrous gluconate':0.12 },
    zn: { oxide:0.80, citrate:0.31, acetate:0.30, sulfate:0.23, monomethionine:0.21, picolinate:0.20, gluconate:0.14 },
    k:  { chloride:0.52, bicarbonate:0.39, citrate:0.38, gluconate:0.17 }
  };
  // Elemental mg of `mineralKey` in `mgSalt` of the named salt form. Returns null when the
  // mineral or salt form isn't known, so a caller falls back to the label value rather than
  // silently multiplying by a guess. A salt name is matched exactly first, then loosely
  // (any known form named inside the string — "calcium citrate" finds "citrate").
  function elementalMg(mineralKey, saltForm, mgSalt) {
    const forms = ELEMENTAL_FRACTION[mineralKey];
    if (!forms || !(mgSalt > 0)) return null;
    const key = String(saltForm || '').trim().toLowerCase();
    let frac = forms[key];
    if (frac == null) {
      const hit = Object.keys(forms).find(f => key.indexOf(f) >= 0);
      frac = hit ? forms[hit] : null;
    }
    return frac == null ? null : Math.round(mgSalt * frac);
  }

  // ---- Protein fix: cheapest way to close a protein gap ----------------------
  // foods = [[name, {kcal,p}], ...] per-100g. Returns single-food options that
  // deliver pGap grams of protein, sorted by calorie cost, filtered to what fits
  // the remaining kcal budget and a plausible single serving. The 9pm question:
  // "I still need 30g protein and only have 250 kcal of ceiling left — what works?"
  function proteinFix(foods, pGap, kcalBudget) {
    if (!(pGap > 0)) return [];
    return foods.map(([name, f]) => {
      if (!(f.p > 1)) return null;                        // not a protein source
      const grams = pGap / f.p * 100;
      const kcal = grams * f.kcal / 100;
      return { name, grams: Math.round(grams), kcal: Math.round(kcal),
               density: f.kcal > 0 ? f.p / f.kcal : Infinity };  // g protein per kcal
      })
      .filter(o => o && o.kcal <= kcalBudget + 0.5 && o.grams <= 700)
      .sort((a, b) => a.kcal - b.kcal);
  }

  // ---- Weight trend: kg/week from dated weigh-ins ----------------------------
  // entries = [{date:'YYYY-MM-DD', kg}] in ascending date order (gaps fine).
  // Least-squares slope over days ×7 → kg/week; the corridor's outcome check.
  // Null when there's nothing to fit (fewer than 2 points, or a single day).
  function weightTrend(entries) {
    if (!entries || entries.length < 2) return null;
    const t0 = Date.parse(entries[0].date + 'T00:00:00Z');
    const fit = linearTrend(entries.map(e =>
      ({ x: (Date.parse(e.date + 'T00:00:00Z') - t0) / 86400000, y: e.kg })));
    if (!fit) return null;
    return { ratePerWeek: fit.slope * 7, latest: entries[entries.length - 1].kg };
  }

  // Robust scale trend. The median pairwise slope keeps a single water-weight outlier
  // from moving maintenance by hundreds of calories; MAD supplies a conservative error.
  function robustWeightTrend(entries) {
    const xs = (entries || []).filter(e => e && e.date && +e.kg > 0).slice()
      .sort((a, b) => a.date < b.date ? -1 : 1);
    if (xs.length < 2) return null;
    const t0 = Date.parse(xs[0].date + 'T00:00:00Z');
    const pts = xs.map(e => ({ x:(Date.parse(e.date + 'T00:00:00Z') - t0) / 86400000, y:+e.kg }));
    const slopes = [];
    for (let i=0; i<pts.length; i++) for (let j=i+1; j<pts.length; j++) {
      const dx = pts[j].x - pts[i].x;
      if (dx > 0) slopes.push((pts[j].y - pts[i].y) / dx);
    }
    if (!slopes.length) return null;
    const slope = median(slopes);
    const intercept = median(pts.map(p => p.y - slope * p.x));
    const residuals = pts.map(p => p.y - (intercept + slope * p.x));
    const centre = median(residuals), mad = median(residuals.map(r => Math.abs(r - centre))) || 0;
    const mx = pts.reduce((s,p)=>s+p.x,0)/pts.length;
    const sxx = pts.reduce((s,p)=>s+(p.x-mx)*(p.x-mx),0);
    const seDay = pts.length > 2 && sxx > 0 ? 1.4826 * mad / Math.sqrt(sxx) : null;
    return { ratePerWeek:slope*7, sePerWeek:seDay==null?null:seDay*7,
             latest:xs[xs.length-1].kg, n:xs.length,
             spanDays:pts[pts.length-1].x-pts[0].x, slope, intercept, residualMAD:mad };
  }


  // ---- Goal projection: when does this trend reach that number? ---------------
  // Dividing a gap by a rate is arithmetic. The reason this is a function is the error
  // bar: a projection quoted as a date is a lie when the rate is barely distinguishable
  // from zero, and the app's own weigh-in trends routinely are. So the answer is an
  // INTERVAL, and when the rate's confidence interval straddles zero the honest output
  // is "your data cannot answer this yet" — which is itself the useful reading, because
  // it says the trend has not separated from noise.
  //
  // rate/se are per week in the value's own unit (kg for weight, cm for a tape site).
  const PROJ_Z = 1.96;                 // 95% interval on the slope
  const PROJ_MAX_WEEKS = 260;          // 5 years — past this the projection is a formality
  function projectGoal(o) {
    o = o || {};
    const cur = +o.current, tgt = +o.target;
    const base = { verdict: 'thin', delta: null, weeks: null, loWeeks: null, hiWeeks: null,
                   unbounded: false, confidence: 'none', ratePerWeek: null };
    if (!isFinite(cur) || !isFinite(tgt)) return base;
    const delta = +(tgt - cur).toFixed(3);
    const tol = o.tol > 0 ? o.tol : 0;
    if (Math.abs(delta) <= tol) return Object.assign(base, { verdict: 'arrived', delta: delta });
    const rate = o.ratePerWeek;
    if (rate == null || !isFinite(rate)) return Object.assign(base, { delta: delta });
    if (o.reliable === false) return Object.assign(base, { delta: delta, ratePerWeek: rate, verdict: 'thin' });
    const se = o.sePerWeek != null && isFinite(o.sePerWeek) ? Math.abs(o.sePerWeek) : null;

    // Moving away from the target is not a slow arrival, it is the wrong direction, and
    // saying "in 300 weeks" would dress that up as progress.
    if (Math.abs(rate) < 1e-6)
      return Object.assign(base, { delta: delta, ratePerWeek: rate, verdict: 'unbounded', unbounded: true });
    const towards = delta > 0 ? rate > 0 : rate < 0;
    const rawWeeks = delta / rate;
    if (!towards)
      return Object.assign(base, { delta: delta, ratePerWeek: rate, verdict: 'wrong-way' });
    const weeks = rawWeeks > PROJ_MAX_WEEKS ? null : rawWeeks;

    // The interval on time is the gap divided by each end of the interval on rate. The
    // slow end is what can run away: if rate − z·se reaches zero or flips sign, arrival
    // is unbounded and no upper date exists.
    let lo = null, hi = null, unbounded = rawWeeks > PROJ_MAX_WEEKS;
    if (se != null && se > 0) {
      const fast = rate + (delta > 0 ? PROJ_Z * se : -PROJ_Z * se);
      const slow = rate - (delta > 0 ? PROJ_Z * se : -PROJ_Z * se);
      const rawLo = delta / fast;
      lo = rawLo > PROJ_MAX_WEEKS ? null : rawLo;
      if ((delta > 0 && slow > 0) || (delta < 0 && slow < 0)) {
        hi = delta / slow;
        if (hi > PROJ_MAX_WEEKS) { hi = null; unbounded = true; }
      } else unbounded = true;
    }
    // Confidence is earned from how well the RATE is pinned down, not from how neat the
    // date looks. A relative half-width over ~two thirds means the interval is wider than
    // the estimate itself, which is 'low' however confident the arithmetic feels.
    let confidence = 'low';
    if (se == null || se === 0) confidence = 'low';
    else if (unbounded) confidence = 'none';
    else {
      const rel = PROJ_Z * se / Math.abs(rate);
      confidence = rel < 0.33 ? 'high' : rel < 0.66 ? 'medium' : 'low';
    }
    return { verdict: unbounded ? 'unbounded' : 'ok', delta: delta,
             weeks: weeks != null ? +weeks.toFixed(2) : null,
             loWeeks: lo != null ? +lo.toFixed(2) : null,
             hiWeeks: hi != null ? +hi.toFixed(2) : null,
             unbounded: unbounded, confidence: confidence, ratePerWeek: rate };
  }

  // The inverse, and the more actionable half: not "when will I get there" but "what
  // would it take to get there by then". This works on the very first day, when no trend
  // exists yet and projectGoal can say nothing at all.
  //
  // For bodyweight the required rate converts straight into a daily energy figure, which
  // is the number the corridor is actually made of. kcalPerDay is only returned when the
  // caller says the unit is kg — a centimetre of arm has no calorie equivalent, and
  // inventing one would be the most confident-sounding wrong number in the app.
  function requiredRate(current, target, days, opts) {
    const o = opts || {};
    const cur = +current, tgt = +target, n = +days;
    if (!isFinite(cur) || !isFinite(tgt) || !(n > 0)) return { ratePerWeek: null, kcalPerDay: null, days: n || 0 };
    const perWeek = (tgt - cur) / (n / 7);
    const kcal = o.unit === 'kg' ? Math.round(perWeek / 7 * KCAL_PER_KG_FAT) : null;
    return { ratePerWeek: +perWeek.toFixed(3), kcalPerDay: kcal, days: n,
             delta: +(tgt - cur).toFixed(3) };
  }

  // How much to believe a projection, all in. The rate's own interval is one half; the
  // other is whether the TDEE the intake advice rests on has been earned — a required
  // surplus quoted off a formula-only TDEE is a guess wearing a number's clothes.
  // Never resolves ABOVE the weaker of the two: a well-fitted trend cannot rescue an
  // unknown maintenance, and a well-known maintenance cannot rescue a noisy trend.
  const CONF_RANK = { none: 0, low: 1, medium: 2, high: 3 };
  const CONF_NAME = ['none', 'low', 'medium', 'high'];
  function projectionConfidence(projConf, tdeeConf, opts) {
    const o = opts || {};
    const a = CONF_RANK[projConf] != null ? CONF_RANK[projConf] : 0;
    // Intake advice leans on the TDEE; a pure tape projection does not, so the caller
    // can opt out of that half rather than have it drag an honest reading down.
    if (o.ignoreTDEE) return CONF_NAME[a];
    const b = CONF_RANK[tdeeConf] != null ? CONF_RANK[tdeeConf] : 0;
    return CONF_NAME[Math.min(a, b)];
  }

  // ---- Body-fat % from a tape measure (U.S. Navy circumference method) --------
  // The only field estimate that needs no calipers and no scale — just a tape, and
  // measurements the app already asks for (height) plus two it can: waist and neck
  // (women also add the hip). Accurate to ~3-4% against a DEXA for most people, which
  // is close enough to TREND, and trend is the whole point: the absolute number matters
  // far less than whether it is moving. All lengths in centimetres.
  //   men:   %BF = 495 / (1.0324 − 0.19077·log10(waist−neck) + 0.15456·log10(height)) − 450
  //   women: %BF = 495 / (1.29579 − 0.35004·log10(waist+hip−neck) + 0.22100·log10(height)) − 450
  // Returns null when an input is missing or the log argument is non-positive (waist
  // must exceed neck; for women waist+hip must exceed neck) — a body that thin does not
  // exist, so the reading is a mistyped tape, not a number worth showing.
  function navyBodyFat(sex, heightCm, waistCm, neckCm, hipCm) {
    const h = +heightCm, w = +waistCm, n = +neckCm, hip = +hipCm;
    if (!(h > 0) || !(w > 0) || !(n > 0)) return null;
    let bf;
    if (sex === 'female') {
      if (!(hip > 0)) return null;
      const g = w + hip - n;
      if (!(g > 0)) return null;
      bf = 495 / (1.29579 - 0.35004 * Math.log10(g) + 0.22100 * Math.log10(h)) - 450;
    } else {
      const g = w - n;
      if (!(g > 0)) return null;
      bf = 495 / (1.0324 - 0.19077 * Math.log10(g) + 0.15456 * Math.log10(h)) - 450;
    }
    if (!isFinite(bf)) return null;
    // Clamp to the plausible human range — outside it the circumference model has broken
    // down (bad tape reading), and a negative or 60% figure is worse than an honest floor.
    return Math.max(2, Math.min(60, Math.round(bf * 10) / 10));
  }
  // Split a bodyweight into fat and lean mass given a body-fat percentage. Lean mass is
  // the number that actually answers "is the cut costing me muscle?", which the scale alone
  // never can. Returns null unless both a weight and a percentage are in hand.
  function bodyComposition(weightKg, bfPct) {
    const kg = +weightKg, pct = +bfPct;
    if (!(kg > 0) || !(pct >= 0)) return null;
    const fatKg = kg * pct / 100;
    return { bfPct: Math.round(pct * 10) / 10,
             fatKg: Math.round(fatKg * 10) / 10,
             leanKg: Math.round((kg - fatKg) * 10) / 10 };
  }
  // Trend of a single dated measurement (waist, a body-fat series, anything one-dimensional).
  // entries = [{date:'YYYY-MM-DD', v}] ascending. Least-squares slope → per-week and
  // per-month rate, plus the standard error so a caller can tell a real move from noise.
  // Null when there is nothing to fit. Deliberately parallel to weightTrend so both read
  // the same way at the call site.
  // A tape has roughly half a centimetre of placement noise in it, and real tissue moves
  // a quarter-centimetre a month. So a slope fitted across a few DAYS, then multiplied out
  // to a month, is placement noise wearing a growth rate: six readings over five days
  // produced "+30 cm/month" of thigh on real data. `reliable` says whether the baseline is
  // long enough to carry a monthly figure at all; callers must not quote perMonth without
  // checking it. The fit is still returned — the caller decides what to say, not this.
  const MEASURE_MIN_SPAN = 21;        // days of baseline before a monthly rate means anything
  const MEASURE_MIN_N = 3;            // and enough readings to have a residual
  function measureTrend(entries) {
    if (!entries || entries.length < 2) return null;
    const t0 = Date.parse(entries[0].date + 'T00:00:00Z');
    const fit = linearTrend(entries.map(e =>
      ({ x: (Date.parse(e.date + 'T00:00:00Z') - t0) / 86400000, y: +e.v })));
    if (!fit) return null;
    const spanDays = Math.round(
      (Date.parse(entries[entries.length - 1].date + 'T00:00:00Z') - t0) / 86400000);
    return { perWeek: fit.slope * 7, perMonth: fit.slope * 30,
             sePerWeek: fit.se != null ? fit.se * 7 : null,
             latest: +entries[entries.length - 1].v, first: +entries[0].v, n: fit.n,
             spanDays: spanDays,
             reliable: fit.n >= MEASURE_MIN_N && spanDays >= MEASURE_MIN_SPAN };
  }


  // ---- Tape measurements read against training -------------------------------
  // The app collects nine circumferences but has only ever read three (waist, neck, hip,
  // for the Navy estimate). The other six are trained sites, and a trained site measured
  // against the WAIST is the closest thing to a recomposition read available without a
  // DEXA: during a surplus everything grows, so the absolute centimetre is not the
  // signal — the site's size RELATIVE to the waist is.
  //
  // Waist is the reference and is deliberately not a site. Neck and hip are Navy inputs.
  const MEASURE_SITES = {
    chest:    { label: 'Chest',     muscles: ['chest', 'lats', 'upperBack'] },
    shoulder: { label: 'Shoulders', muscles: ['sideDelts', 'frontDelts', 'rearDelts', 'traps'] },
    arm:      { label: 'Upper arm', muscles: ['biceps', 'triceps'] },
    forearm:  { label: 'Forearm',   muscles: ['forearms'] },
    thigh:    { label: 'Thigh',     muscles: ['quads', 'hamstrings', 'glutes'] },
    calf:     { label: 'Calf',      muscles: ['calves'] }
  };
  const MEASURE_SITE_KEYS = Object.keys(MEASURE_SITES);
  // A tape re-sited by a centimetre reads as a centimetre of tissue, so nothing under
  // this is called a change. Real limb growth is slow: a quarter-centimetre a month is
  // already a good rate, which is exactly why the ratio matters more than the raw move.
  const SITE_FLAT_CM = 0.25;          // cm/month
  const SITE_RATIO_FLAT = 0.5;        // %/month of the site:waist ratio
  const SITE_MIN_SETS = 6;            // weekly working sets below which a site is undertrained

  // Site size as a percentage of waist, on the dates BOTH were measured. Pairing by date
  // is what makes the ratio meaningful — a limb read in March against a waist read in June
  // is not a ratio, it is two numbers.
  function ratioSeries(siteEntries, waistEntries) {
    const waist = {};
    (waistEntries || []).forEach(e => { if (e && e.date && +e.v > 0) waist[e.date] = +e.v; });
    return (siteEntries || [])
      .filter(e => e && e.date && +e.v > 0 && waist[e.date] > 0)
      .map(e => ({ date: e.date, v: +e.v / waist[e.date] * 100 }))
      .sort((a, b) => a.date < b.date ? -1 : 1);
  }

  // One row per measured site: how it moved, how it moved against the waist, how much it
  // was trained, and whether its strength trend agrees. series = {waist:[{date,v}], arm:[…]}.
  // volume = {muscle: weeklySets} from weeklyVolumeByMuscle; prog = {muscle:{pctPerMonth,
  // confidence}} from muscleProgress. Both are optional — the tape read stands without them.
  function siteProgress(series, volume, prog, opts) {
    const o = opts || {};
    const flatCm = o.flatCm > 0 ? o.flatCm : SITE_FLAT_CM;
    const flatRatio = o.flatRatio > 0 ? o.flatRatio : SITE_RATIO_FLAT;
    const s = series || {};
    const waistTr = measureTrend(s.waist || []);
    const rows = [];
    MEASURE_SITE_KEYS.forEach(key => {
      const entries = (s[key] || []).filter(e => e && e.date && +e.v > 0)
        .slice().sort((a, b) => a.date < b.date ? -1 : 1);
      const def = MEASURE_SITES[key];
      const tr = measureTrend(entries);
      const rt = measureTrend(ratioSeries(entries, s.waist || []));
      // The ratio slope is cm-per-month of a percentage; express it as %/month of itself
      // so sites of very different girths are comparable.
      const ratioPct = rt && rt.reliable && rt.first > 0 ? rt.perMonth / rt.first * 100 : null;

      // Trained volume and pooled strength for the muscles under this site.
      let sets = 0, swp = 0, sw = 0, weakest = null;
      const RANK = { none: 0, low: 1, medium: 2, high: 3 };
      const votes = [];
      def.muscles.forEach(m => {
        const v = +(volume && volume[m]) || 0;
        sets += v;
        const p = prog && prog[m];
        if (p && p.pctPerMonth != null) {
          const w = v > 0 ? v : 0.5;         // an untrained-this-week muscle still votes, faintly
          sw += w; swp += w * p.pctPerMonth;
          votes.push(p.pctPerMonth);
          // The WEAKEST contributor sets the confidence, never the strongest. Taking the
          // best let a site pooling biceps (−15%, low) with triceps (+89%, high) report
          // its +35% average as "high" — a number no contributor supports.
          if (weakest == null || (RANK[p.confidence] || 0) < RANK[weakest]) weakest = p.confidence;
        }
      });
      const strengthPct = sw > 0 ? +(swp / sw).toFixed(1) : null;
      // Muscles under one site pulling opposite ways cannot produce a confident average,
      // however well-fitted either of them is on its own.
      const split = votes.length > 1 && votes.some(v => v > 0) && votes.some(v => v < 0);
      if (split && RANK[weakest] > 1) weakest = 'low';

      // A slope is only a slope once the baseline can carry one. Below that the honest
      // output is "not yet", not a monthly rate computed from tape placement noise.
      const usable = !!(tr && tr.reliable);
      let verdict = 'thin', reason = null;
      if (tr && !usable)
        reason = tr.spanDays < MEASURE_MIN_SPAN
          ? `${tr.spanDays} day${tr.spanDays === 1 ? '' : 's'} between the first and last reading — a tape needs about ${MEASURE_MIN_SPAN}`
          : `${tr.n} readings — needs at least ${MEASURE_MIN_N}`;
      if (usable) {
        const up = tr.perMonth > flatCm, down = tr.perMonth < -flatCm;
        const rUp = ratioPct != null && ratioPct > flatRatio;
        const rDown = ratioPct != null && ratioPct < -flatRatio;
        if (ratioPct == null) verdict = up ? 'growing' : down ? 'shrinking' : 'holding';
        else if (up && rUp) verdict = 'building';
        else if (up && rDown) verdict = 'fat-leading';
        else if (up) verdict = 'proportional';
        else if (rUp) verdict = 'leaning';
        else if (rDown) verdict = 'fat-gaining';
        else verdict = down ? 'shrinking' : 'holding';
      }

      // Does the tape agree with the barbell? Disagreement is informative, not an error:
      // strength climbing on a site that will not grow is the classic sign of neural gain
      // (or a mis-sited tape); a site growing while strength sits flat during a surplus is
      // as likely to be fat and water as tissue.
      let signal = 'none';
      const grew = usable && tr.perMonth > flatCm;
      if (usable) {
        if (!grew && sets < SITE_MIN_SETS) signal = 'undertrained';
        else if (grew && strengthPct != null && strengthPct > 0) signal = 'confirmed';
        else if (grew && strengthPct != null && strengthPct <= 0) signal = 'unconfirmed';
        else if (!grew && strengthPct != null && strengthPct > 0 && sets >= SITE_MIN_SETS) signal = 'strength-only';
      }

      rows.push({ site: key, label: def.label, muscles: def.muscles,
                  n: entries.length,
                  latest: entries.length ? +entries[entries.length - 1].v : null,
                  spanDays: tr ? tr.spanDays : 0, reliable: usable, reason: reason,
                  cmPerMonth: usable ? +tr.perMonth.toFixed(2) : null,
                  waistPerMonth: waistTr && waistTr.reliable ? +waistTr.perMonth.toFixed(2) : null,
                  ratioPctPerMonth: ratioPct != null ? +ratioPct.toFixed(1) : null,
                  ratioN: rt ? rt.n : 0,
                  sets: +sets.toFixed(1), strengthPct: strengthPct,
                  strengthConfidence: weakest, verdict: verdict, signal: signal });
    });
    return rows.filter(r => r.n > 0);
  }

  // ---- Salvage a truncated / unbalanced JSON reply --------------------------
  // Models do not always honour a strict-JSON response mode. Measured on this app's own
  // prompt: gemini-3.5-flash closes the items array but omits the outer brace, leaving
  //   {"items":[ {...} ]          ← no final }
  // with finishReason STOP — it is NOT length truncation, so raising maxOutputTokens does
  // not help. A first-brace-to-last-bracket regex can't fix it either: the slice ends at
  // ']' and is still invalid. So balance the brackets instead — walk the text tracking
  // string literals, then close whatever is still open. Also drops prose that trails a
  // complete object, and a dangling comma left by a cut-off item.
  // Returns the parsed value, or null when nothing salvageable is in there.
  function repairJson(s) {
    if (typeof s !== 'string') return null;
    const start = s.search(/[[{]/);
    if (start < 0) return null;
    const stack = [];
    let inStr = false, esc = false, end = -1;
    for (let i = start; i < s.length; i++) {
      const ch = s[i];
      if (esc) { esc = false; continue; }
      if (inStr && ch === '\\') { esc = true; continue; }
      if (ch === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
      else if (ch === '}' || ch === ']') { stack.pop(); if (!stack.length) { end = i; break; } }
    }
    let out;
    if (!stack.length && end >= 0) {
      out = s.slice(start, end + 1);                   // balanced already; trailing prose dropped
    } else {
      out = s.slice(start).replace(/[,\s]+$/, '');     // unbalanced: close what's still open
      if (inStr) out += '"';                           // reply cut mid-string
      while (stack.length) out += stack.pop();
    }
    try { return JSON.parse(out); } catch (e) { return null; }
  }

  // ---- Supplement cycles: which days a protocol is ON ------------------------
  // A protocol is either "every N days" or "these weekdays". Every-other-day (N=2) is the
  // one nobody can hold in their head, so the ON/OFF parity is made a property of the
  // calendar rather than of memory: pin an anchor date and the grid answers for any day,
  // past or future. sched = {every, anchor, mode} or {days:[0..6]}, Monday=0 to match the
  // training split. Two ways to run an every-N cycle, because they genuinely differ:
  //   'fixed'   — ON days are the calendar grid: (date − anchor) % N === 0. A missed dose
  //               does NOT shift the pattern; tomorrow is still whatever the grid says.
  //   'rolling' — the cycle re-anchors on the last dose actually taken: due once N days
  //               have passed since it. Taking one a day late pushes the next one out a
  //               day too, which is what a true "one every 48h" protocol wants.
  const DAY_MS = 86400000;
  function isoDay(iso) { return Math.floor(Date.parse(iso + 'T00:00:00Z') / DAY_MS); }
  function dayIso(n) { return new Date(n * DAY_MS).toISOString().slice(0, 10); }
  // Epoch day 0 (1970-01-01) was a Thursday, which is index 3 in a Monday-first week.
  function isoWeekdayMon(iso) { return ((isoDay(iso) + 3) % 7 + 7) % 7; }
  function supplementDue(sched, dateISO, lastTakenISO) {
    if (!sched) return false;
    if (Array.isArray(sched.days) && sched.days.length) return sched.days.indexOf(isoWeekdayMon(dateISO)) >= 0;
    const n = Math.max(1, Math.round(sched.every || 1));
    if (n === 1) return true;                                  // daily — every day is ON
    if (sched.mode === 'rolling') {
      if (!lastTakenISO) return true;                          // never dosed — start today
      return isoDay(dateISO) - isoDay(lastTakenISO) >= n;
    }
    if (!sched.anchor) return true;                            // no anchor to phase against
    const d = isoDay(dateISO) - isoDay(sched.anchor);
    return d >= 0 && d % n === 0;                              // before the anchor = not started
  }
  // First ON day at or after fromISO — the "next dose" line on an OFF day. Null if the
  // schedule has no ON day within the horizon (only possible for an empty weekday set).
  function supplementNextDue(sched, fromISO, lastTakenISO, horizon) {
    const h = horizon > 0 ? horizon : 60;
    for (let i = 0; i <= h; i++) {
      const d = dayIso(isoDay(fromISO) + i);
      if (supplementDue(sched, d, lastTakenISO)) return d;
    }
    return null;
  }
  // The day-strip: for each of the last `days` days ending at endISO, was the protocol ON
  // and was a dose logged. taken = {'YYYY-MM-DD': true}. A rolling schedule depends on
  // dosing history, so the walk carries lastTaken forward and seeds it from the most
  // recent dose BEFORE the window — that keeps the strip in the right phase at its left edge.
  function supplementWindow(sched, taken, endISO, days) {
    const n = days > 0 ? days : 7;
    const end = isoDay(endISO), start = end - (n - 1);
    let last = null;
    Object.keys(taken || {}).forEach(d => {
      if (taken[d] && isoDay(d) < start && (last === null || d > last)) last = d;
    });
    const cells = [];
    for (let i = start; i <= end; i++) {
      const date = dayIso(i);
      const due = supplementDue(sched, date, last);
      const got = !!(taken && taken[date]);
      cells.push({ date: date, due: due, taken: got });
      if (got) last = date;
    }
    return cells;
  }
  // Score a strip. streak = the run of ON days met, counted back from the end; OFF days are
  // skipped over, an unmet ON day breaks it. The final cell is the day on screen and is
  // still open, so an un-taken ON day there can't break the streak — it just hasn't
  // happened yet. Doses on OFF days count as `extra`, never as adherence.
  function supplementStats(cells) {
    let due = 0, hit = 0, extra = 0;
    cells.forEach(c => { if (c.due) { due++; if (c.taken) hit++; } else if (c.taken) extra++; });
    let i = cells.length - 1;
    if (i >= 0 && cells[i].due && !cells[i].taken) i--;         // open day: pending, not missed
    let streak = 0;
    for (; i >= 0; i--) {
      if (!cells[i].due) continue;
      if (!cells[i].taken) break;
      streak++;
    }
    return { due: due, taken: hit, missed: due - hit, extra: extra, streak: streak,
             rate: due ? hit / due : null };
  }

  // ---- Workout window: when the app should open on Lift ----------------------
  // Opening a logging app on the food view during a training session is a tab-tap of
  // friction on every set. The training schedule already knows which days are training
  // days and when the session runs, so the launch tab can just follow it.
  //
  // The window is the user's own start→end, widened slightly at both ends: you reach for
  // the phone before the first warm-up set and again after racking the last one, and
  // neither moment is inside a literal start/end reading.
  const LIFT_OPEN_LEAD_MIN = 15;      // turning up early still counts as workout time
  const LIFT_OPEN_TAIL_MIN = 30;      // and so does logging the last set on the way out
  // 'HH:MM' → minutes past midnight, or null when it isn't a time.
  function hhmmMinutes(hhmm) {
    const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(String(hhmm == null ? '' : hhmm));
    if (!m) return null;
    const h = +m[1], mi = +m[2];
    if (h > 23 || mi > 59) return null;
    return h * 60 + mi;
  }
  function isTrainingSplit(s) {
    return !!s && String(s).trim() !== '' && String(s).trim().toLowerCase() !== 'rest';
  }
  // train = {split:[7 Mon-first labels], start:'HH:MM', end:'HH:MM'}. weekdayMon/minutesOfDay
  // describe "now" on the same clock the rest of the app uses. Pure: the caller owns both
  // the clock and the user's opt-in.
  function liftWindowOpen(train, weekdayMon, minutesOfDay) {
    if (!train || !Array.isArray(train.split) || train.split.length !== 7) return false;
    if (!(minutesOfDay >= 0)) return false;
    const start = hhmmMinutes(train.start);
    if (start == null) return false;
    let end = hhmmMinutes(train.end);
    if (end == null || end === start) end = start + 60;   // no usable end → assume an hour
    if (end < start) end += 1440;                         // session runs past midnight
    const from = start - LIFT_OPEN_LEAD_MIN, to = end + LIFT_OPEN_TAIL_MIN;
    // A session anchored on yesterday can still be open (late workout, or the tail past
    // midnight); one anchored on tomorrow can already be open when the lead-in crosses
    // midnight backwards. back = how many days ago the session started.
    for (let back = -1; back <= 1; back++) {
      const day = ((weekdayMon - back) % 7 + 7) % 7;
      if (!isTrainingSplit(train.split[day])) continue;
      const t = minutesOfDay + back * 1440;               // now, in that session's day-frame
      if (t >= from && t <= to) return true;
    }
    return false;
  }

  // ---- Lifting: progression, stalling, and the recomp check ------------------
  // The question this answers is "am I still growing, or just getting heavier?", so
  // every number here is computed from the logs and nothing is asked of a model.
  //
  // Above this many effective reps an estimated 1RM is fantasy: Epley is calibrated on
  // low-rep work and inflates badly out at 20+. High-rep exercises get a different
  // metric entirely rather than a bad e1RM (see classifyExercise).
  const LIFT_REP_CAP = 12;
  // The first point a slope means anything. At exactly 2 sessions the fit is a line through
  // two dots (df=0) — pure noise — so 3 is the floor: the first n where the scatter off the
  // line can even be measured. A 3-session read is deliberately shown as LOW confidence with
  // its margin of error attached, and sharpens toward high as sessions accumulate, the same
  // way the TDEE estimate leans on the formula early and on measured reality later.
  const LIFT_MIN_SESSIONS = 3;
  // The margin of error (1σ of the %/month slope) has to fall under this to earn each tier.
  const LIFT_SE_HIGH = 2.0;           // %/month — tight enough to trust the direction
  const LIFT_SE_MED  = 5.0;           // %/month — usable, but still provisional
  // Dead band: a trend inside ±this is "flat". Session-to-session output swings ~5% on
  // sleep, food and how warm you were, so only a sustained move outside the band counts.
  const LIFT_FLAT_PCT = 1.5;          // % per month
  // A month-over-month change in reported RIR this large is effort drift, not a strength
  // change. Only the CHANGE is ever read — a constant personal bias (calling it 3 when
  // it is really 1) cancels out of a slope, which is what makes a guessed RIR usable.
  const LIFT_RIR_DRIFT = 1.0;         // RIR per month
  const LIFT_WINDOW_DAYS = 56;        // 8 weeks of history feed a trend
  const LIFT_MAX_SESSIONS = 12;
  const LIFT_WEIGHT_FLAT = 0.1;       // kg/week dead band on bodyweight

  function median(xs) {
    if (!xs || !xs.length) return null;
    const a = xs.slice().sort((p, q) => p - q), m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  // Least-squares slope of y over x. Shared by the weight trend and every lift trend so
  // "is this going up" is answered the same way everywhere. Null when nothing can be fit.
  // `se` is the standard error of the slope — how much the line could wobble given how far
  // the points scatter off it. It needs a residual to measure, so it is null at n=2 (two
  // points fit perfectly, df=0: no way to tell signal from noise) and tightens as points are
  // added and as they hug the line, which is what lets a trend advertise its own confidence.
  function linearTrend(pts) {
    const n = (pts || []).length;
    if (n < 2) return null;
    const mx = pts.reduce((s, p) => s + p.x, 0) / n;
    const my = pts.reduce((s, p) => s + p.y, 0) / n;
    const sxx = pts.reduce((s, p) => s + (p.x - mx) * (p.x - mx), 0);
    if (sxx === 0) return null;
    const slope = pts.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0) / sxx;
    const intercept = my - slope * mx;
    let se = null;
    if (n > 2) {
      let sse = 0;
      pts.forEach(p => { const r = p.y - (intercept + slope * p.x); sse += r * r; });
      se = Math.sqrt(Math.max(0, sse) / (n - 2) / sxx);   // SE(slope) = √(residual variance / Sxx)
    }
    return { slope: slope, intercept: intercept, mean: my, n: n, se: se, sxx: sxx };
  }
  // Epley, extended by reps-in-reserve: a set stopped n reps short of failure is treated
  // as a set of (reps + n) taken to failure. Returns null when the effective rep count is
  // too high for the formula to mean anything — the caller must not substitute a guess.
  function e1RM(kg, reps, rir) {
    if (!(kg > 0) || !(reps > 0)) return null;
    const eff = reps + Math.max(0, +rir || 0);
    if (eff > LIFT_REP_CAP) return null;
    return kg * (1 + eff / 30);
  }
  // What the body actually moved. For a bodyweight movement `kg` is ADDED load, so the
  // real load needs the day's bodyweight; without one the set is unmeasurable and the
  // honest answer is null, not zero (zero would quietly erase real work from the trend).
  function setLoad(set, bodyweightKg) {
    const added = +(set && set.kg) || 0;
    if (!(set && set.bw)) return added;
    return bodyweightKg > 0 ? bodyweightKg + added : null;
  }
  // Bodyweight on a given date: the most recent weigh-in at or before it. Before the first
  // weigh-in, that first value is the closest thing to the truth available.
  function weightAt(entries, dateISO) {
    if (!entries || !entries.length) return null;
    let best = null, earliest = null;
    entries.forEach(e => {
      if (!e || !e.date || !(e.kg > 0)) return;
      if (!earliest || e.date < earliest.date) earliest = e;
      if (e.date <= dateISO && (!best || e.date > best.date)) best = e;
    });
    return best ? best.kg : (earliest ? earliest.kg : null);
  }
  // Which metric an exercise can honestly be judged on, decided by its own history rather
  // than by asking the user to classify anything. Median working reps at or under the cap
  // means e1RM is meaningful ('strength'); above it the exercise is high-rep isolation
  // ('volume') where e1RM would be invented and capacity is tracked instead.
  function classifyExercise(sessions) {
    const reps = [];
    (sessions || []).forEach(s => (s.sets || []).forEach(t => { if (t && !t.warmup && +t.reps > 0) reps.push(+t.reps); }));
    const m = median(reps);
    return m != null && m > LIFT_REP_CAP ? 'volume' : 'strength';
  }
  // One session of one exercise, reduced to comparable numbers.
  //   bestE1RM     — strength signal. Best SET, so adding junk sets cannot inflate it.
  //   bestCapacity — load × (reps + RIR) of the best set: the high-rep equivalent, up when
  //                  you add reps, add load, or finish further from failure.
  //   volume       — Σ load × reps. Total work; rises with set count, so it is read only
  //                  alongside the best-set metric, never on its own.
  // opts.rir is the exercise-level RIR for the session. It is applied to every set: that
  // overstates the easier sets, but it overstates them the same way every session, and
  // only the slope is ever read.
  function sessionMetrics(sets, opts) {
    const o = opts || {};
    let volume = 0, topLoad = 0, best = null, cap = 0, counted = 0, skipped = 0, reps = 0, capped = 0;
    const rirs = [];
    (sets || []).forEach(s => {
      // Warmups are ramp-up, not work — excluded from every metric so they never inflate
      // volume, drag a top set, or feed a trend. Old data has no `warmup` key and is unaffected.
      if (s && s.warmup) return;
      const load = setLoad(s, o.bodyweightKg);
      const r = +s.reps || 0;
      if (load == null || !(load > 0) || !(r > 0)) { skipped++; return; }
      counted++; reps += r; volume += load * r;
      if (load > topLoad) topLoad = load;
      const rir = s.rir != null ? +s.rir : (o.rir != null ? +o.rir : null);
      if (rir != null && isFinite(rir)) rirs.push(rir);
      const one = e1RM(load, r, rir);
      // A set past the effective-rep cap yields no e1RM at all. Counting those is what
      // lets the app say WHY an exercise is being judged on capacity instead of strength,
      // rather than silently switching metric behind the user's back.
      if (one == null) capped++;
      if (one != null && (best == null || one > best)) best = one;
      const c = load * (r + Math.max(0, rir || 0));
      if (c > cap) cap = c;
    });
    return { sets: counted, skipped: skipped, reps: reps, volume: volume, topLoad: topLoad,
             bestE1RM: best, bestCapacity: counted ? cap : null, cappedSets: capped,
             medianRir: median(rirs), hasRir: rirs.length > 0, incomplete: skipped > 0 };
  }
  // Is this exercise still moving? sessions = [{date, sets:[{kg,reps,bw,rir}], rir}] in any
  // order. opts.weights = [{date,kg}] so bodyweight movements resolve their real load.
  // Verdicts are deliberately few and mean one thing each:
  //   thin         — not enough sessions yet; the app says how many more rather than
  //                  drawing a confident line through three points.
  //   progressing  — the metric is climbing beyond the noise band.
  //   regressing   — it is falling beyond it.
  //   effort-drift — flat, but you are stopping further from failure than you were, so
  //                  this is not evidence of a plateau.
  //   grinding     — flat while volume climbs or RIR falls: more work for the same output.
  //   stalled      — flat, with effort and volume steady. The real thing.
  function exerciseTrend(sessions, opts) {
    const o = opts || {};
    const minN = o.minSessions > 0 ? o.minSessions : LIFT_MIN_SESSIONS;
    const all = (sessions || []).filter(s => s && s.date).slice().sort((a, b) => a.date < b.date ? -1 : 1);
    const empty = { name: o.name || '', cls: 'strength', metric: 'e1RM', n: 0, sessions: 0,
                    first: null, last: null, pctPerMonth: null, pctSE: null, separable: false,
                    volPctPerMonth: null, rirPerMonth: null, verdict: 'thin', confidence: 'none',
                    sessionsNeeded: minN, spanDays: 0, latest: null,
                    setsTotal: 0, setsCapped: 0 };
    if (!all.length) return empty;
    const end = isoDay(all[all.length - 1].date);
    const windowDays = o.windowDays > 0 ? o.windowDays : LIFT_WINDOW_DAYS;
    let win = all.filter(s => end - isoDay(s.date) <= windowDays);
    if (win.length > LIFT_MAX_SESSIONS) win = win.slice(win.length - LIFT_MAX_SESSIONS);
    if (!win.length) return empty;
    const t0 = isoDay(win[0].date);

    // A session flagged deload is a deliberate light week; counting it in the fit would draw
    // a false "regressing" through a planned back-off. It is dropped from the slope but still
    // provides `latest` (it is what you last did), unless disabled with opts.skipDeload=false.
    const skipDeload = o.skipDeload !== false;
    const build = cls => {
      const pts = [], vol = [], rir = [];
      let last = null, setsTotal = 0, setsCapped = 0;
      win.forEach(s => {
        const m = sessionMetrics(s.sets, {
          bodyweightKg: o.weights ? weightAt(o.weights, s.date) : o.bodyweightKg, rir: s.rir });
        last = m;                                    // latest reflects the true last session
        if (skipDeload && s.deload) return;          // …but a deload does not shape the trend
        setsTotal += m.sets; setsCapped += m.cappedSets;
        const x = isoDay(s.date) - t0;
        const y = cls === 'volume' ? m.bestCapacity : m.bestE1RM;
        if (y != null && y > 0) pts.push({ x: x, y: y });
        if (m.volume > 0) vol.push({ x: x, y: m.volume });
        if (m.hasRir) rir.push({ x: x, y: m.medianRir });
      });
      return { pts: pts, vol: vol, rir: rir, latest: last, setsTotal: setsTotal, setsCapped: setsCapped };
    };
    // A 'strength' exercise whose sessions mostly sit above the rep cap yields too few
    // e1RM points to fit. Rather than mixing units or inventing values, judge it as a
    // volume exercise — the classification is a means to a metric, not a label to defend.
    let cls = o.cls || classifyExercise(win);
    let b = build(cls);
    if (cls === 'strength' && b.pts.length < Math.min(minN, win.length)) { cls = 'volume'; b = build(cls); }

    const fit = linearTrend(b.pts), volFit = linearTrend(b.vol), rirFit = linearTrend(b.rir);
    // Expressed as % of the mean so exercises in different units and loads are comparable.
    const pct = fit && fit.mean > 0 ? fit.slope * 30 / fit.mean * 100 : null;
    const volPct = volFit && volFit.mean > 0 ? volFit.slope * 30 / volFit.mean * 100 : null;
    const rirPm = rirFit ? rirFit.slope * 30 : null;
    const n = b.pts.length;
    // The margin of error on the trend itself, in the same %/month units — 1σ of the slope.
    // Null at n<3 (no residual to measure). This is what the readout shows as "±x.x".
    const pctSE = fit && fit.se != null && fit.mean > 0 ? fit.se * 30 / fit.mean * 100 : null;

    let verdict;
    if (n < minN || pct == null) verdict = 'thin';
    else if (pct > LIFT_FLAT_PCT) verdict = 'progressing';
    else if (pct < -LIFT_FLAT_PCT) verdict = 'regressing';
    else if (rirPm != null && rirPm >= LIFT_RIR_DRIFT) verdict = 'effort-drift';
    else if ((volPct != null && volPct > LIFT_FLAT_PCT) || (rirPm != null && rirPm <= -LIFT_RIR_DRIFT)) verdict = 'grinding';
    else verdict = 'stalled';
    // Confidence is earned from the data, not the session count alone: the margin of error has
    // to be tight (and enough sessions logged) to reach each tier. So a noisy six-session lift
    // can read low while a clean four-session one reads medium — and every lift climbs the
    // tiers as it is logged. Volume/strength-endurance work is treated the same; it is kept out
    // of the recomp verdict elsewhere, so it no longer needs an artificial confidence ceiling.
    // `separable` is the honest headline test: is the move bigger than its own error bar?
    const separable = pctSE != null && pct != null && Math.abs(pct) > pctSE + LIFT_FLAT_PCT;
    const directional = verdict === 'progressing' || verdict === 'regressing';
    let confidence;
    if (verdict === 'thin') confidence = 'none';
    else if (pctSE == null) confidence = 'low';
    // A claimed direction you can't separate from flat is not something to be confident about,
    // no matter how tidy the fit — so a directional call that sits inside its own error bar is
    // capped at low until the move outgrows the noise.
    else if (directional && !separable) confidence = 'low';
    else if (n >= 5 && pctSE <= LIFT_SE_HIGH) confidence = 'high';
    else if (n >= 4 && pctSE <= LIFT_SE_MED) confidence = 'medium';
    else confidence = 'low';

    return { name: o.name || '', cls: cls, metric: cls === 'volume' ? 'capacity' : 'e1RM',
             n: n, sessions: win.length,
             first: n ? b.pts[0].y : null, last: n ? b.pts[n - 1].y : null,
             pctPerMonth: pct, pctSE: pctSE, separable: separable,
             volPctPerMonth: volPct, rirPerMonth: rirPm,
             verdict: verdict, confidence: confidence,
             sessionsNeeded: Math.max(0, minN - n),
             spanDays: end - t0, latest: b.latest,
             setsTotal: b.setsTotal, setsCapped: b.setsCapped };
  }

  // Compare one performance with what that exercise's own prior trajectory predicted.
  // The current point never helps fit its expectation, avoiding a circular "actual vs itself".
  function exercisePerformance(history, current, opts) {
    const o = opts || {}, cur = current || {};
    const prior = (history || []).filter(s => s && s.date && s.date < cur.date && !s.deload)
      .slice().sort((a,b)=>a.date<b.date?-1:1).slice(-10);
    const base = {status:'thin', actual:null, expected:null, residualPct:null,
                  metric:null, priorSessions:prior.length, confidence:'none'};
    if (prior.length < 2 || !cur.date) return base;
    let cls = classifyExercise(prior.concat([cur]));
    const t0 = isoDay(prior[0].date);
    const points = prior.map(s => {
      const m = sessionMetrics(s.sets, {bodyweightKg:o.weights?weightAt(o.weights,s.date):null, rir:s.rir});
      return {x:isoDay(s.date)-t0, y:cls==='volume'?m.bestCapacity:m.bestE1RM};
    }).filter(p=>p.y!=null&&p.y>0);
    if (cls==='strength' && points.length < 2) {
      cls='volume'; points.length=0;
      prior.forEach(s=>{ const m=sessionMetrics(s.sets,{bodyweightKg:o.weights?weightAt(o.weights,s.date):null,rir:s.rir});
        if (m.bestCapacity>0) points.push({x:isoDay(s.date)-t0,y:m.bestCapacity}); });
    }
    const fit = linearTrend(points);
    if (!fit || points.length < 2) return base;
    const cm = sessionMetrics(cur.sets, {bodyweightKg:o.weights?weightAt(o.weights,cur.date):null, rir:cur.rir});
    const actual = cls==='volume'?cm.bestCapacity:cm.bestE1RM;
    const expected = fit.intercept + fit.slope*(isoDay(cur.date)-t0);
    if (!(actual>0) || !(expected>0)) return base;
    const residual = (actual-expected)/expected*100;
    const noisePct = fit.se!=null && fit.mean>0 ? fit.se*30/fit.mean*100 : null;
    const confidence = points.length>=5&&noisePct!=null&&noisePct<=5?'high':points.length>=3?'medium':'low';
    return {status:'ok', actual, expected, residualPct:+residual.toFixed(1),
            metric:cls==='volume'?'capacity':'e1RM', priorSessions:points.length,
            confidence, noisePct:noisePct==null?null:+noisePct.toFixed(1)};
  }

  // One comparable score for a mixed session: the median exercise residual resists one odd
  // lift, while the detail rows retain exactly which movements drove the result.
  function sessionPerformance(session, sessions, opts) {
    const s = session || {}, all = sessions || [], details=[];
    (s.exercises||[]).forEach(ex=>{
      const key = ex.equipment ? ex.id+'@'+ex.equipment : ex.id;
      const hist=[];
      all.forEach(w=>(w.exercises||[]).forEach(h=>{
        const hk=h.equipment?h.id+'@'+h.equipment:h.id;
        if (hk===key && w.date<s.date) hist.push({date:w.date,sets:h.sets||[],rir:h.rir,deload:!!w.deload});
      }));
      const p=exercisePerformance(hist,{date:s.date,sets:ex.sets||[],rir:ex.rir},{weights:opts&&opts.weights});
      if(p.status==='ok') details.push(Object.assign({id:ex.id,name:ex.name||ex.id},p));
    });
    if(!details.length) return {status:'thin',scorePct:null,n:0,details:[]};
    const score=median(details.map(d=>d.residualPct));
    const confidence=details.length>=4&&details.filter(d=>d.confidence==='low').length===0?'high':details.length>=2?'medium':'low';
    return {status:'ok',scorePct:+score.toFixed(1),n:details.length,confidence,details};
  }

  // Frequency without a fixed programme: compare the latest rolling seven days with the
  // person's own preceding six seven-day blocks. Changing split names do not matter.
  function frequencyConsistency(sessions, asOf) {
    const end=isoDay(asOf), dates=(sessions||[]).filter(s=>s&&s.date&&(s.exercises||[]).length)
      .map(s=>isoDay(s.date));
    const count=(lo,hi)=>dates.filter(d=>d>=lo&&d<=hi).length;
    const current=count(end-6,end), prior=[];
    for(let i=1;i<=6;i++) prior.push(count(end-6-i*7,end-i*7));
    const usable=prior.filter(n=>n>0), expected=usable.length?median(usable):null;
    const last=dates.filter(d=>d<=end).sort((a,b)=>b-a)[0];
    let status='thin';
    if(expected!=null) status=current>=expected?'on-pace':current>=Math.max(1,expected-1)?'near':'below';
    return {status,current,expected,prior,weeks:usable.length,
            pct:expected>0?+(current/expected*100).toFixed(0):null,
            daysSince:last==null?null:end-last};
  }
  // The reason this lives in a food tracker: cross-reference strength against bodyweight.
  // A surplus that is not buying strength is buying fat, and no lifting app can see that
  // because it does not know what you ate or what you weigh.
  //   building  — gaining weight, strength climbing. The surplus is doing its job.
  //   spinning  — gaining weight, strength flat. The surplus is going somewhere else.
  //   retaining — losing weight, strength held. A well-run cut.
  //   shedding  — losing weight and strength with it.
  //   recomping — weight steady, strength climbing.
  //   holding   — weight steady, strength steady.
  // Only strength-class exercises with a real trend vote, and the median is taken so one
  // odd lift cannot swing the verdict.
  // waistTrend (optional) is the third axis. Weight and strength alone cannot tell a lean
  // gain from a fat gain: both read "weight up". The waist can — it grows with fat and
  // barely moves with muscle — so when a waist trend is supplied it refines the verdict
  // into a lean-mass reading (leanVerdict) without disturbing the weight×strength status
  // any existing caller already relies on.
  const WAIST_FLAT_CM_WK = 0.15;      // dead band on the tape: below this the waist is "steady"
  function liftVsWeight(trends, wTrend, waistTrend) {
    const votes = (trends || []).filter(t =>
      t && t.cls === 'strength' && t.verdict !== 'thin' && t.pctPerMonth != null);
    const kgWk = wTrend && wTrend.ratePerWeek != null ? wTrend.ratePerWeek : null;
    const waistWk = waistTrend && waistTrend.reliable !== false && waistTrend.perWeek != null ? waistTrend.perWeek : null;
    const base = { status: 'thin', n: votes.length, kgPerWeek: kgWk, strengthPctPerMonth: null,
                   progressing: 0, stalled: 0, regressing: 0,
                   waistCmPerWeek: waistWk, leanVerdict: null };
    if (!votes.length || kgWk == null) return base;
    const s = median(votes.map(t => t.pctPerMonth));
    let status;
    if (kgWk > LIFT_WEIGHT_FLAT) status = s > LIFT_FLAT_PCT ? 'building' : 'spinning';
    else if (kgWk < -LIFT_WEIGHT_FLAT) status = s >= -LIFT_FLAT_PCT ? 'retaining' : 'shedding';
    else status = s > LIFT_FLAT_PCT ? 'recomping' : 'holding';
    // The waist reading: what the weight change is actually made of. Waist steady while
    // weight moves is the tell of a recomposition; waist tracking the weight is plain
    // fat on or off. Only meaningful when a waist trend exists.
    let leanVerdict = null;
    if (waistWk != null) {
      const wide = waistWk > WAIST_FLAT_CM_WK, narrow = waistWk < -WAIST_FLAT_CM_WK;
      if (kgWk > LIFT_WEIGHT_FLAT)       leanVerdict = wide ? 'fat-gain' : (s > LIFT_FLAT_PCT ? 'lean-gain' : 'lean-hold');
      else if (kgWk < -LIFT_WEIGHT_FLAT) leanVerdict = narrow ? 'fat-loss' : 'muscle-risk';
      else                                leanVerdict = narrow ? 'recomp' : (wide ? 'skinny-fat' : 'stable');
    }
    return { status: status, n: votes.length, kgPerWeek: kgWk, strengthPctPerMonth: s,
             waistCmPerWeek: waistWk, leanVerdict: leanVerdict,
             progressing: votes.filter(t => t.verdict === 'progressing').length,
             stalled: votes.filter(t => t.verdict === 'stalled' || t.verdict === 'grinding').length,
             regressing: votes.filter(t => t.verdict === 'regressing').length };
  }

  // ---- Lift parsing: text → sets, with no model involved ---------------------
  // Meals need a model because "a bowl of daal" contains no numbers. Lift notation is
  // almost entirely numbers, so a grammar handles it with no latency, no API cost and no
  // network — which matters when you are logging between sets on bad reception. The AI is
  // the fallback for lines this cannot read, never the first resort.
  const LIFT_ABBR = { db: 'dumbbell', bb: 'barbell', kb: 'kettlebell', ez: 'ez bar',
                      ohp: 'overhead press', bp: 'bench press', rdl: 'romanian deadlift',
                      dl: 'deadlift', sldl: 'romanian deadlift' };
  const LIFT_MATCH_MIN = 60;
  // Canonicalisation is what makes the whole feature work: "bicep curls", "db curl" and
  // "dumbbell curls" must land on one exercise or the history fragments into singletons
  // and a trend can never be fit. Expand abbreviations, drop punctuation, singularise.
  // English plurals, only as far as canonicalisation needs. Dropping a lone trailing
  // "s" is right for "curls" and wrong for "crunches", which it turns into "crunche"
  // — a token no singular spelling can ever match, so "Cable Crunch" would start a
  // second exercise beside "Cable Crunches" and split the history in half.
  //   -ies after a consonant -> -y   (flies -> fly)
  //   -es after ch/sh/x/z/ss  -> drop both   (crunches -> crunch, presses -> press)
  //   otherwise               -> drop the s  (curls -> curl, raises -> raise)
  // "-ss" is never a plural marker, so "press" survives intact.
  function singularise(w) {
    if (w.length <= 2 || !/s$/.test(w) || /ss$/.test(w)) return w;
    if (/[^aeiou]ies$/.test(w)) return w.slice(0, -3) + 'y';
    if (/(ch|sh|x|z|ss)es$/.test(w)) return w.slice(0, -2);
    return w.slice(0, -1);
  }
  function normalizeName(s) {
    return String(s || '').toLowerCase()
      .replace(/[^a-z0-9 ]+/g, ' ')
      .split(/\s+/).filter(Boolean)
      .map(w => LIFT_ABBR[w] || w).join(' ')
      .split(/\s+/).filter(Boolean)
      .map(singularise)
      .join(' ').trim();
  }
  function exerciseId(name) { return normalizeName(name).replace(/\s+/g, '-'); }
  // Every word the user typed must appear in the candidate. Extra words in the QUERY are
  // qualifiers that change the movement — "incline bench press" is NOT "bench press" — so
  // a partial match stays unresolved and gets confirmed rather than silently merging two
  // different lifts into one trend line. Fewer spare words in the candidate scores higher.
  function matchExercise(name, known) {
    const q = normalizeName(name);
    if (!q) return null;
    const qt = q.split(' ');
    let best = null, bestScore = 0;
    (known || []).forEach(ex => {
      [ex.name].concat(ex.aliases || []).forEach(c => {
        const nc = normalizeName(c);
        if (!nc) return;
        let sc = 0;
        if (nc === q) sc = 100;
        else {
          const ct = nc.split(' ');
          if (qt.every(t => ct.indexOf(t) >= 0)) sc = 90 - Math.min(25, (ct.length - qt.length) * 5);
        }
        if (sc > bestScore) { bestScore = sc; best = ex; }
      });
    });
    return bestScore >= LIFT_MATCH_MIN ? { exercise: best, score: bestScore } : null;
  }
  const LB_TO_KG = 0.45359237;
  // One line = one exercise. Commas separate SETS, so they can never separate exercises;
  // newlines and semicolons do that. Returns {name, sets, rir, bw, error}.
  function parseWorkoutLine(line) {
    let s = String(line || '').trim();
    if (!s) return null;
    let rir = null, bw = false;
    // "rir 2", "rir:2", "@rir2", "2 rir" — the reversed form is checked first, being the
    // more specific pattern — unless a bare number follows: in "8, 8, 6 rir 2" the 6 is the last
    // set's reps and the 2 is the RIR.
    s = s.replace(/(\d+(?:\.\d+)?)\s*rir\b(?!\s*[:=@]?\s*\d+(?:\.\d+)?(?!\d|\.\d|\s*(?:kg|kilo|lb|pound|[x×*])))/i, (m, d) => { rir = +d; return ' '; });
    if (rir == null) s = s.replace(/\brir\s*[:=@]?\s*(\d+(?:\.\d+)?)/i, (m, d) => { rir = +d; return ' '; });
    // "bw" is usually glued to what follows — "bwx12", "bw+10x6" — so a word boundary
    // cannot find it. Each form is rewritten into the ordinary grammar: an added load
    // becomes a stated weight (so "bw+5x8" is 5kg × 8, not five sets), and "bw×" becomes
    // a zero load in the weight slot (so "bwx12x3" reads like "22.5x10x3").
    if (/\b(?:body\s*weight|bw)(?=$|[^a-z]|x\s*\d)/i.test(s)) {
      bw = true;
      s = s.replace(/\b(?:body\s*weight|bw)\s*\+\s*(\d+(?:\.\d+)?)\s*(kgs?|kilos?|lbs?|pounds?)?/ig,
                    (m, d, unit) => ' ' + d + (unit || 'kg') + ' ')
           .replace(/\b(?:body\s*weight|bw)\s*[x×*]\s*(?=\d)/ig, ' 0x')
           .replace(/\b(?:body\s*weight|bw)\b/ig, ' ');
    }

    // The set list starts at the first digit, or at the word "set" when a line is written
    // out longhand ("bicep curls, set 1 20kg 12 reps").
    const iNum = s.search(/\d/), iSet = s.search(/\bsets?\b/i);
    let cut = iNum;
    if (iSet >= 0 && (cut < 0 || iSet < cut)) cut = iSet;
    const name = cut > 0 ? s.slice(0, cut).replace(/[,:;+\-–—\s]+$/, '').trim() : '';
    if (cut < 0) return { name: s.trim(), sets: [], rir: rir, bw: bw, error: 'no sets found' };
    if (!name) return { name: '', sets: [], rir: rir, bw: bw, error: 'no exercise name' };
    const rest = s.slice(cut);
    // Does the line state a weight anywhere? That decides how a bare "3x12" is read.
    const hasUnit = /\d\s*(?:kgs?|kilos?|lbs?|pounds?)(?=\b|[x×*\d\s]|$)/i.test(rest) || /@\s*\d/.test(rest);

    const sets = [];
    let ctxW = null, ctxR = null, bad = 0, loadFirst = false, partial = false;
    rest.split(/[,;]|\band\b|&/i).map(c => c.trim()).filter(Boolean).forEach(chunk => {
      let c = chunk.replace(/^sets?\s*#?\s*\d+\s*[:.\-]?\s*/i, '');   // "set 1" is a label, not a count
      let w = null, r = null, count = 1, joinedWeightX = false;
      const isJoinedWeightX = tail => /^(?:[x×*]\d+(?:\.\d+)?[x×*]\d+|\s+[x×*]\s+\d+(?:\.\d+)?\s+[x×*]\s+\d+)(?=\b|$)/i.test(tail);
      c = c.replace(/(\d+(?:\.\d+)?)\s*(?:kgs?|kilos?)(?=\b|[x×*\d\s]|$)/i, (m, d, off, str) => {
        w = +d;
        if (isJoinedWeightX(str.slice(off + m.length))) joinedWeightX = true;
        return ' ';
      });
      c = c.replace(/(\d+(?:\.\d+)?)\s*(?:lbs?|pounds?)(?=\b|[x×*\d\s]|$)/i, (m, d, off, str) => {
        if (w == null) {
          w = +d * LB_TO_KG;
          if (isJoinedWeightX(str.slice(off + m.length))) joinedWeightX = true;
        }
        return ' ';
      });
      c = c.replace(/@\s*(\d+(?:\.\d+)?)/, (m, d, off, str) => {
        if (w == null) {
          w = +d;
          if (isJoinedWeightX(str.slice(off + m.length))) joinedWeightX = true;
        }
        return ' ';
      });
      c = c.replace(/(\d+(?:\.\d+)?)\s*reps?\b/i, (m, d) => { r = +d; return ' '; });
      c = c.replace(/(\d+)\s*sets?\b/i, (m, d) => { count = +d; return ' '; });
      // Keep x-joined runs together: "10 3x6" is a 10kg load and a 3×6 structure, which a
      // flat list of numbers would lose.
      const groups = (c.match(/\d+(?:\.\d+)?(?:\s*[x×*]\s*\d+(?:\.\d+)?)*/gi) || [])
        .map(g => g.split(/[x×*]/i).map(v => +v.trim()));
      const multi = groups.filter(g => g.length > 1);
      const singles = groups.filter(g => g.length === 1).map(g => g[0]);
      if (multi.length) {
        const g = multi[0];
        if (bw && g[0] === 0) { w = 0; r = g[1]; if (g.length >= 3) count = g[2]; }      // bwx12, bwx12x3
        else if (g.length >= 3) { if (w == null) w = g[0]; r = g[1]; count = g[2]; }        // 22.5x10x3
        else if (w != null || hasUnit || singles.length) {                             // weight known ⇒ sets × reps (except 60kgx8x3 ⇒ reps × sets)
          if (joinedWeightX && g.length === 2) { r = g[0]; count = g[1]; }
          else { count = g[0]; r = g[1]; }
          if (w == null && singles.length) w = singles[0];
        }
        // No weight anywhere on the line, so A×B is ambiguous. A small first number is a
        // set count ("5x5", "3x12"); anything larger is a load ("20x12", "60x8"). Nobody
        // runs twenty sets, and nobody benches five kilos. But once a pair on this line has
        // read as a load, the rest follow it: "8x13, 6x12, 6x11" is three dumbbell sets,
        // not one set and then twelve more at the carried 8kg. A number far below that load
        // is still a count: "60x8, 3x6" is three more sets at 60, not a 3kg bench.
        else if (!(loadFirst && g[0] >= ctxW * 0.4) && g[0] <= 6 && g[1] >= 5) { count = g[0]; r = g[1]; }
        else { w = g[0]; r = g[1]; loadFirst = true; }
      } else if (singles.length >= 2) {
        // "60kg 8 8 6" has no commas, so only the first count is read. Say so: "8 3" could be two
        // sets or 8 reps for 3 sets, and guessing would put a wrong number in the log.
        if (singles.length > (w == null ? 2 : r == null ? 1 : 0)) partial = true;
        if (w == null) { w = singles[0]; r = singles[1]; } else if (r == null) r = singles[0];
      } else if (singles.length === 1) {
        if (r == null) r = singles[0]; else if (w == null) w = singles[0];
      }
      // "bench 60kg 8, 8, 6" — a bare rep count carries the last stated load forward.
      if (w == null) w = ctxW;
      if (w == null && bw) w = 0;      // a bodyweight set with no added load is a real set
      if (r == null) r = ctxR;
      if (!(r > 0) || (w == null) || (!bw && !(w > 0))) { bad++; return; }
      ctxW = w; ctxR = r;
      const n = Math.max(1, Math.min(20, Math.round(count)));
      for (let i = 0; i < n; i++) sets.push(bw ? { kg: w, reps: r, bw: true } : { kg: w, reps: r });
    });
    return { name: name, sets: sets, rir: rir, bw: bw, partial: partial,
             error: sets.length ? null : (bad ? 'could not read the sets' : 'no sets found') };
  }
  function parseWorkout(text, known) {
    const exercises = [], unresolved = [], errors = [], partial = [];
    String(text || '').split(/[\n;]+/).forEach(line => {
      const p = parseWorkoutLine(line);
      if (!p) return;
      if (!p.name || !p.sets.length) {
        errors.push({ line: String(line).trim(), reason: p.error || 'could not read this line' });
        return;
      }
      const m = matchExercise(p.name, known);
      const ex = { raw: p.name,
                   name: m ? m.exercise.name : p.name.charAt(0).toUpperCase() + p.name.slice(1),
                   id: m ? m.exercise.id : exerciseId(p.name),
                   matched: !!m, score: m ? m.score : 0,
                   sets: p.sets, rir: p.rir, bw: p.bw };
      exercises.push(ex);
      if (p.partial) partial.push(String(line).trim());
      if (!m) unresolved.push(ex.name);
    });
    return { exercises: exercises, unresolved: unresolved, errors: errors, partial: partial };
  }
  // A starting catalogue so the first session parses against something. It is a seed, not
  // a whitelist: anything unrecognised is offered as a new exercise to confirm.
  const SEED_EXERCISES = [
    { id: 'bench-press', name: 'Bench press', aliases: ['bench', 'flat bench', 'barbell bench press'] },
    { id: 'incline-bench-press', name: 'Incline bench press', aliases: ['incline bench', 'incline barbell press'] },
    { id: 'dumbbell-bench-press', name: 'Dumbbell bench press', aliases: ['db bench', 'db press', 'dumbbell press'] },
    { id: 'incline-dumbbell-press', name: 'Incline dumbbell press', aliases: ['incline db press'] },
    { id: 'overhead-press', name: 'Overhead press', aliases: ['ohp', 'military press', 'standing press'] },
    { id: 'dumbbell-shoulder-press', name: 'Dumbbell shoulder press', aliases: ['db shoulder press', 'seated dumbbell press'] },
    { id: 'lateral-raise', name: 'Lateral raise', aliases: ['side raise', 'db lateral raise', 'lat raise'] },
    { id: 'rear-delt-fly', name: 'Rear delt fly', aliases: ['reverse fly', 'rear delt raise'] },
    { id: 'face-pull', name: 'Face pull', aliases: ['facepull', 'facepulls'] },
    { id: 'tricep-pushdown', name: 'Tricep pushdown', aliases: ['pushdown', 'cable pushdown', 'tricep extension'] },
    { id: 'skull-crusher', name: 'Skull crusher', aliases: ['lying tricep extension'] },
    { id: 'dip', name: 'Dip', aliases: ['dips', 'tricep dip'], bw: true },
    { id: 'push-up', name: 'Push-up', aliases: ['pushup', 'press up'], bw: true },
    { id: 'pull-up', name: 'Pull-up', aliases: ['pullup'], bw: true },
    { id: 'chin-up', name: 'Chin-up', aliases: ['chinup'], bw: true },
    { id: 'lat-pulldown', name: 'Lat pulldown', aliases: ['pulldown', 'lat pull down'] },
    { id: 'barbell-row', name: 'Barbell row', aliases: ['bent over row', 'bb row', 'pendlay row'] },
    { id: 'dumbbell-row', name: 'Dumbbell row', aliases: ['db row', 'one arm row', 'single arm row'] },
    { id: 'seated-cable-row', name: 'Seated cable row', aliases: ['cable row'] },
    { id: 'bicep-curl', name: 'Bicep curl', aliases: ['curl', 'db curl', 'dumbbell curl', 'barbell curl'] },
    { id: 'hammer-curl', name: 'Hammer curl', aliases: [] },
    { id: 'preacher-curl', name: 'Preacher curl', aliases: [] },
    { id: 'shrug', name: 'Shrug', aliases: ['barbell shrug', 'db shrug'] },
    { id: 'squat', name: 'Squat', aliases: ['back squat', 'barbell squat'] },
    { id: 'front-squat', name: 'Front squat', aliases: [] },
    { id: 'leg-press', name: 'Leg press', aliases: [] },
    { id: 'lunge', name: 'Lunge', aliases: ['walking lunge', 'db lunge'] },
    { id: 'bulgarian-split-squat', name: 'Bulgarian split squat', aliases: ['split squat'] },
    { id: 'deadlift', name: 'Deadlift', aliases: ['conventional deadlift'] },
    { id: 'romanian-deadlift', name: 'Romanian deadlift', aliases: ['stiff leg deadlift'] },
    { id: 'leg-curl', name: 'Leg curl', aliases: ['hamstring curl', 'lying leg curl'] },
    { id: 'leg-extension', name: 'Leg extension', aliases: ['quad extension'] },
    { id: 'calf-raise', name: 'Calf raise', aliases: ['standing calf raise', 'seated calf raise'] },
    { id: 'hip-thrust', name: 'Hip thrust', aliases: ['glute bridge'] },
    { id: 'plank', name: 'Plank', aliases: [], bw: true },
    { id: 'hanging-leg-raise', name: 'Hanging leg raise', aliases: ['leg raise'], bw: true }
  ];

  // ---- Exercise metadata: muscles, pattern, equipment, loading ---------------
  // muscles: fractional "set credit" per muscle group (a primary mover ~1.0, assistors
  // less). One hard set of an exercise adds its credit to each muscle, so a compound
  // spreads a set across several groups and volume-per-muscle stops being a guess.
  // pattern drives the rest-timer default; equipment segments trend lines; loading is a
  // coarse skeletal-stimulus tag. This is a SEED — a catalogue record may override any
  // field, and an unknown exercise is simply "untagged" (surfaced, never silently dropped).
  const MUSCLE_GROUPS = ['chest','frontDelts','sideDelts','rearDelts','triceps','biceps',
    'forearms','lats','upperBack','traps','lowerBack','quads','hamstrings','glutes','calves','abs'];
  const MUSCLE_LABEL = { chest:'Chest', frontDelts:'Front delts', sideDelts:'Side delts',
    rearDelts:'Rear delts', triceps:'Triceps', biceps:'Biceps', forearms:'Forearms', lats:'Lats',
    upperBack:'Upper back', traps:'Traps', lowerBack:'Lower back', quads:'Quads',
    hamstrings:'Hamstrings', glutes:'Glutes', calves:'Calves', abs:'Abs' };
  const EXERCISE_META = {
    'bench-press':            { muscles:{chest:1,frontDelts:0.3,triceps:0.4}, pattern:'compound', equipment:'barbell', loading:'neither' },
    'incline-bench-press':    { muscles:{chest:0.8,frontDelts:0.5,triceps:0.4}, pattern:'compound', equipment:'barbell', loading:'neither' },
    'dumbbell-bench-press':   { muscles:{chest:1,frontDelts:0.3,triceps:0.4}, pattern:'compound', equipment:'dumbbell', loading:'neither' },
    'incline-dumbbell-press': { muscles:{chest:0.8,frontDelts:0.5,triceps:0.4}, pattern:'compound', equipment:'dumbbell', loading:'neither' },
    'overhead-press':         { muscles:{frontDelts:1,sideDelts:0.3,triceps:0.5}, pattern:'compound', equipment:'barbell', loading:'axial' },
    'dumbbell-shoulder-press':{ muscles:{frontDelts:1,sideDelts:0.3,triceps:0.5}, pattern:'compound', equipment:'dumbbell', loading:'axial' },
    'lateral-raise':          { muscles:{sideDelts:1}, pattern:'isolation', equipment:'dumbbell', loading:'neither' },
    'rear-delt-fly':          { muscles:{rearDelts:1}, pattern:'isolation', equipment:'dumbbell', loading:'neither' },
    'face-pull':              { muscles:{rearDelts:0.8,traps:0.3,upperBack:0.3}, pattern:'isolation', equipment:'cable', loading:'neither' },
    'tricep-pushdown':        { muscles:{triceps:1}, pattern:'isolation', equipment:'cable', loading:'neither' },
    'skull-crusher':          { muscles:{triceps:1}, pattern:'isolation', equipment:'barbell', loading:'neither' },
    'dip':                    { muscles:{chest:0.6,triceps:0.6,frontDelts:0.3}, pattern:'compound', equipment:'bodyweight', loading:'neither' },
    'push-up':                { muscles:{chest:1,triceps:0.4,frontDelts:0.3}, pattern:'compound', equipment:'bodyweight', loading:'neither' },
    'pull-up':                { muscles:{lats:1,biceps:0.4,upperBack:0.5}, pattern:'compound', equipment:'bodyweight', loading:'neither' },
    'chin-up':                { muscles:{lats:1,biceps:0.6,upperBack:0.4}, pattern:'compound', equipment:'bodyweight', loading:'neither' },
    'lat-pulldown':           { muscles:{lats:1,biceps:0.4,upperBack:0.4}, pattern:'compound', equipment:'cable', loading:'neither' },
    'barbell-row':            { muscles:{upperBack:1,lats:0.7,biceps:0.4,lowerBack:0.3}, pattern:'compound', equipment:'barbell', loading:'neither' },
    'dumbbell-row':           { muscles:{upperBack:1,lats:0.7,biceps:0.4}, pattern:'compound', equipment:'dumbbell', loading:'neither' },
    'seated-cable-row':       { muscles:{upperBack:1,lats:0.6,biceps:0.4}, pattern:'compound', equipment:'cable', loading:'neither' },
    'bicep-curl':             { muscles:{biceps:1,forearms:0.3}, pattern:'isolation', equipment:'dumbbell', loading:'neither' },
    'hammer-curl':            { muscles:{biceps:0.8,forearms:0.6}, pattern:'isolation', equipment:'dumbbell', loading:'neither' },
    'preacher-curl':          { muscles:{biceps:1}, pattern:'isolation', equipment:'barbell', loading:'neither' },
    'shrug':                  { muscles:{traps:1}, pattern:'isolation', equipment:'barbell', loading:'neither' },
    'squat':                  { muscles:{quads:1,glutes:0.6,hamstrings:0.3,lowerBack:0.3}, pattern:'compound', equipment:'barbell', loading:'axial' },
    'front-squat':            { muscles:{quads:1,glutes:0.5,upperBack:0.2}, pattern:'compound', equipment:'barbell', loading:'axial' },
    'leg-press':              { muscles:{quads:1,glutes:0.5,hamstrings:0.3}, pattern:'compound', equipment:'machine', loading:'neither' },
    'lunge':                  { muscles:{quads:0.8,glutes:0.7,hamstrings:0.3}, pattern:'compound', equipment:'dumbbell', loading:'axial' },
    'bulgarian-split-squat':  { muscles:{quads:0.8,glutes:0.8,hamstrings:0.3}, pattern:'compound', equipment:'dumbbell', loading:'axial' },
    'deadlift':               { muscles:{lowerBack:1,hamstrings:0.8,glutes:0.8,upperBack:0.4,quads:0.3}, pattern:'compound', equipment:'barbell', loading:'axial' },
    'romanian-deadlift':      { muscles:{hamstrings:1,glutes:0.7,lowerBack:0.5}, pattern:'compound', equipment:'barbell', loading:'axial' },
    'leg-curl':               { muscles:{hamstrings:1}, pattern:'isolation', equipment:'machine', loading:'neither' },
    'leg-extension':          { muscles:{quads:1}, pattern:'isolation', equipment:'machine', loading:'neither' },
    'calf-raise':             { muscles:{calves:1}, pattern:'isolation', equipment:'machine', loading:'neither' },
    'hip-thrust':             { muscles:{glutes:1,hamstrings:0.4}, pattern:'compound', equipment:'barbell', loading:'neither' },
    'plank':                  { muscles:{abs:1}, pattern:'isolation', equipment:'bodyweight', loading:'neither' },
    'hanging-leg-raise':      { muscles:{abs:1,forearms:0.2}, pattern:'isolation', equipment:'bodyweight', loading:'neither' }
  };
  // Accept both the map form {chest:1} and the array form [{group,weight}] a catalogue
  // record might store; always return a clean {group:weight} map (positive weights only).
  function normalizeMuscles(m) {
    if (!m) return null;
    const out = {};
    if (Array.isArray(m)) m.forEach(x => { if (x && x.group && +x.weight > 0) out[x.group] = +x.weight; });
    else Object.keys(m).forEach(g => { if (+m[g] > 0) out[g] = +m[g]; });
    return Object.keys(out).length ? out : null;
  }
  // Resolve an exercise's metadata: explicit fields on the catalogue record win, then the
  // seed table, then untagged. `tagged` is false only when nothing at all is known — that
  // is the signal the UI uses to prompt for tagging rather than dropping the exercise.
  function exerciseMeta(entry) {
    const e = entry || {};
    const seed = e.id ? EXERCISE_META[e.id] : null;
    const own = normalizeMuscles(e.muscles);           // an explicit tag on the record
    const muscles = own || (seed ? seed.muscles : null);
    return {
      muscles: muscles || null,
      pattern: e.pattern || (seed && seed.pattern) || null,
      equipment: e.equipment || (seed && seed.equipment) || null,
      loading: e.loading || (seed && seed.loading) || 'neither',
      tagged: !!(muscles || seed),
      // `explicit` is true only when the muscle map lives on the record itself; false when it
      // is coming from the seed table (or is missing). The catalogue uses this to tell a
      // hand/AI-set tag from a built-in one, and to know a seed lift can still be enriched.
      explicit: !!own,
      fromSeed: !own && !!seed
    };
  }
  // Validate a categorisation (from the AI, or anywhere) against the app's own muscle
  // vocabulary. Off-list groups are dropped, weights clamped to 0.1–1, duplicates collapsed
  // to their max, the list capped and sorted primary-first. Returns {muscles, pattern} or null
  // when nothing usable survives — so a bad model reply can never inject an unknown group into
  // the volume math. This is the guard that keeps AICategorisation a resolver, not an oracle.
  function cleanCategory(cat) {
    const c = cat || {}, seen = {};
    (Array.isArray(c.muscles) ? c.muscles : []).forEach(m => {
      const g = m && m.group, w = Math.max(0.1, Math.min(1, +((m && m.weight)) || 0));
      if (MUSCLE_GROUPS.indexOf(g) < 0 || !(w > 0)) return;
      if (seen[g] == null || w > seen[g]) seen[g] = w;
    });
    const muscles = Object.keys(seen).sort((a, b) => seen[b] - seen[a]).slice(0, 4)
      .map(g => ({ group: g, weight: +seen[g].toFixed(2) }));
    if (!muscles.length) return null;
    const pattern = c.pattern === 'compound' || c.pattern === 'isolation' ? c.pattern
      : (muscles.length >= 2 ? 'compound' : 'isolation');
    return { muscles: muscles, pattern: pattern };
  }
  function catalogIndex(catalogue) {
    const byId = {};
    (catalogue || []).forEach(c => { if (c && c.id) byId[c.id] = c; });
    return byId;
  }
  const _isoDay = s => isoDay(s);
  function _inRange(date, range) {
    if (!range) return true;
    if (range.from && date < range.from) return false;
    if (range.to && date > range.to) return false;
    return true;
  }
  // How many hard (non-warmup, real-rep) sets an exercise entry contributes.
  function workingSetCount(ex) {
    return (ex && ex.sets || []).filter(s => s && !s.warmup && +s.reps > 0).length;
  }

  // Fractional working-sets per muscle group over a list of sessions. sessions is an array
  // of {date, exercises:[{id,name,sets,muscles?}]}. Untagged exercises are pooled under
  // `__untagged` so nothing is silently uncounted.
  function weeklyVolumeByMuscle(sessions, catalogue, range) {
    const byId = catalogIndex(catalogue), out = {};
    (sessions || []).forEach(s => {
      if (!s || !_inRange(s.date, range)) return;
      (s.exercises || []).forEach(ex => {
        const n = workingSetCount(ex);
        if (!n) return;
        const meta = exerciseMeta(byId[ex.id] || ex);
        if (!meta.muscles) { out.__untagged = (out.__untagged || 0) + n; return; }
        Object.keys(meta.muscles).forEach(g => { out[g] = (out[g] || 0) + n * meta.muscles[g]; });
      });
    });
    return out;
  }
  // Per-muscle training frequency and the GAPS between sessions that hit it — the output
  // that exposes a muscle trained on back-to-back days (gap 1) or only weekly (gap 7).
  // A muscle counts as "hit" on a day only if some exercise gives it >= 0.25 of a set.
  function muscleFrequency(sessions, catalogue, range) {
    const byId = catalogIndex(catalogue), hit = {};
    (sessions || []).slice().filter(s => s && _inRange(s.date, range))
      .sort((a, b) => a.date < b.date ? -1 : 1).forEach(s => {
        const today = {};
        (s.exercises || []).forEach(ex => {
          if (!workingSetCount(ex)) return;
          const meta = exerciseMeta(byId[ex.id] || ex);
          if (!meta.muscles) return;
          Object.keys(meta.muscles).forEach(g => { if (meta.muscles[g] >= 0.25) today[g] = true; });
        });
        Object.keys(today).forEach(g => { (hit[g] = hit[g] || []).push(s.date); });
      });
    const out = {};
    Object.keys(hit).forEach(g => {
      const dates = hit[g], gaps = [];
      for (let i = 1; i < dates.length; i++) gaps.push(isoDay(dates[i]) - isoDay(dates[i - 1]));
      out[g] = { sessions: dates.length, dates: dates, gaps: gaps };
    });
    return out;
  }

  // ---- Per-muscle progression -----------------------------------------------
  // A single lift's trend says little about the muscle behind it: the order it fell in the
  // session, whether its prime mover was already pre-exhausted, which day it landed on — all
  // confound one exercise. But a muscle is trained by several exercises, and if it is genuinely
  // growing they should trend up *together*, even when any one of them is noisy. So this rolls
  // the exercise trends up per muscle, each weighted by how much it involves the muscle and how
  // much it can be trusted, which averages those per-exercise confounders out.
  //
  // For muscle g, over every exercise e that has a real (non-thin) trend and involves g:
  //   inv  — e's mechanical share of g (0.1–1, the same muscle map the volume math uses)
  //   sets — e's working sets inside the trend window
  //   vol  = sets × inv          (the muscle's share of stimulus from that lift)
  //   rel  — trust drawn from e's own trend confidence (high 1 / medium .65 / low .35)
  //   W    = vol × rel
  // The muscle's progression is the W-weighted mean of the exercises' %/month:
  //   P_g = Σ(W·pct) / ΣW
  // and its error bar is the weight-propagated SE, √(Σ(W·SE)²)/ΣW, so a pool of wobbly lifts
  // cannot read as a confident trend. Only exercises whose involvement clears `minInv` vote —
  // a muscle should not be judged by a lift that barely grazes it. Multiple exercises are
  // required to earn medium/high confidence: corroboration is the whole point.
  //
  // `trends` is the list liftTrends() already builds — [{ id, t }, …] where t is an
  // exerciseTrend result. Returns a map g -> { pctPerMonth, se, separable, verdict, confidence,
  // nExercises, sets, contributors:[{id,name,pct,inv,weight,confidence}] }; muscles with no
  // non-thin exercise are simply absent.
  function muscleProgress(trends, catalogue, opts) {
    const o = opts || {};
    const minInv = o.minInv > 0 ? o.minInv : 0.15;
    const FLAT = o.flatPct > 0 ? o.flatPct : LIFT_FLAT_PCT;
    const REL = { high: 1, medium: 0.65, low: 0.35 };
    const byId = catalogIndex(catalogue);
    const acc = {};
    (trends || []).forEach(r => {
      const t = r && r.t;
      if (!t || t.pctPerMonth == null || t.verdict === 'thin') return;
      const rel = REL[t.confidence];
      if (!(rel > 0)) return;
      const meta = exerciseMeta(byId[r.id] || { id: r.id });
      if (!meta.muscles) return;
      const sets = t.setsTotal > 0 ? t.setsTotal : t.n;      // working sets in the window
      // A null SE (too few points for a residual) falls back to the move's own magnitude, so a
      // thin fit can add signal to the weighted mean but can never sharpen the error bar.
      const se = t.pctSE != null ? t.pctSE : Math.abs(t.pctPerMonth);
      Object.keys(meta.muscles).forEach(g => {
        const inv = meta.muscles[g];
        if (!(inv >= minInv)) return;
        const w = sets * inv * rel;
        if (!(w > 0)) return;
        const a = acc[g] || (acc[g] = { sw: 0, swp: 0, wSE2: 0, sets: 0, contributors: [] });
        a.sw += w;
        a.swp += w * t.pctPerMonth;
        a.wSE2 += (w * se) * (w * se);
        a.sets += sets * inv;
        a.contributors.push({ id: r.id, name: t.name || r.id, pct: t.pctPerMonth,
                              inv: inv, weight: w, confidence: t.confidence });
      });
    });

    const out = {};
    Object.keys(acc).forEach(g => {
      const a = acc[g];
      const pct = a.sw > 0 ? a.swp / a.sw : null;
      // Two sources of uncertainty, combined in quadrature:
      //  within  — each lift's own trend error, propagated through the weights.
      //  between — do the lifts that train this muscle even agree? Two prime movers pulling
      //            opposite ways (a falling isolation, a rising compound) should WIDEN the bar,
      //            not cancel into false confidence. This is the weighted spread of the
      //            contributors around the muscle mean, divided by their effective count (Kish),
      //            so it vanishes for a single lift and for a pool that moves together.
      const within = a.sw > 0 ? Math.sqrt(a.wSE2) / a.sw : null;
      let dvar = 0, sw2 = 0;
      a.contributors.forEach(c => { dvar += c.weight * (c.pct - pct) * (c.pct - pct); sw2 += c.weight * c.weight; });
      dvar = a.sw > 0 ? dvar / a.sw : 0;
      const neff = sw2 > 0 ? (a.sw * a.sw) / sw2 : 1;          // effective # of independent lifts
      const between = neff > 0 ? Math.sqrt(dvar / neff) : 0;
      const se = within != null ? Math.sqrt(within * within + between * between) : null;
      const nEx = a.contributors.length;
      const separable = se != null && pct != null && Math.abs(pct) > se + FLAT;
      const directional = pct != null && Math.abs(pct) > FLAT;
      const verdict = pct == null ? 'thin'
        : pct > FLAT ? 'progressing' : pct < -FLAT ? 'regressing' : 'stalled';
      // Corroboration gates confidence: one lift can never exceed low (it is exactly the
      // confounded case this function exists to escape); ≥2 exercises reach medium, and high
      // only when the pooled move also clears its own error bar. A directional call that sits
      // inside the error bar is pinned to low however many lifts agree.
      let confidence;
      if (nEx < 2) confidence = 'low';
      else if (directional && !separable) confidence = 'low';
      else if (separable) confidence = 'high';
      else confidence = 'medium';
      a.contributors.sort((x, y) => y.weight - x.weight);
      out[g] = { pctPerMonth: pct, se: se, separable: separable, verdict: verdict,
                 confidence: confidence, nExercises: nEx, sets: a.sets,
                 contributors: a.contributors };
    });
    return out;
  }

  // Planned vs executed weekly volume per muscle. planned/executed are {muscle:sets} maps.
  function volumeDrift(planned, executed) {
    const groups = {};
    Object.keys(planned || {}).forEach(g => groups[g] = 1);
    Object.keys(executed || {}).forEach(g => { if (g !== '__untagged') groups[g] = 1; });
    return Object.keys(groups).map(g => {
      const p = +(planned && planned[g]) || 0, e = +(executed && executed[g]) || 0;
      return { muscle: g, planned: p, executed: +e.toFixed(2), delta: +(e - p).toFixed(2),
               pct: p > 0 ? +((e - p) / p * 100).toFixed(1) : null };
    }).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  }

  // Within-exercise rep drop-off at a FIXED load — a fatigue / rest-adequacy signal.
  // Only straight sets at one load are comparable; a mixed-load sequence returns
  // applicable:false rather than a fabricated number. Warmups are excluded. When only a
  // session-level RIR is known it is applied to the last set to estimate capacity loss,
  // and the result is flagged an estimate.
  function fatigueIndex(sets, opts) {
    const o = opts || {};
    const work = (sets || []).filter(s => s && !s.warmup && +s.reps > 0);
    if (work.length < 2) return { applicable: false, reason: 'need two or more working sets' };
    const loadOf = s => s.bw ? 'bw+' + (+s.kg || +s.added || 0) : (+s.kg || 0);
    const load0 = loadOf(work[0]);
    if (!work.every(s => loadOf(s) === load0))
      return { applicable: false, reason: 'sets are at mixed loads' };
    const reps = work.map(s => +s.reps);
    const r1 = reps[0], rLast = reps[reps.length - 1];
    const rawDropoff = r1 > 0 ? (r1 - rLast) / r1 : 0;
    // Effective reps add reps-in-reserve: per-set RIR wins; else the session RIR is charged
    // to the last set only (it describes the hardest set, usually the last).
    const perSet = work.some(s => s.rir != null);
    const sessRir = o.rir != null ? +o.rir : null;
    const eff = work.map((s, i) => {
      if (s.rir != null) return (+s.reps) + Math.max(0, +s.rir || 0);
      if (!perSet && sessRir != null && i === work.length - 1) return (+s.reps) + Math.max(0, sessRir);
      return +s.reps;
    });
    const e1 = eff[0], eLast = eff[eff.length - 1];
    const adjustedDropoff = e1 > 0 ? (e1 - eLast) / e1 : 0;
    const perSetDeltas = [];
    for (let i = 1; i < reps.length; i++) perSetDeltas.push(reps[i] - reps[i - 1]);
    // The flag keys off the RAW, observed rep drop — a concrete number, not an inferred one.
    // adjustedDropoff (capacity, using RIR) rides alongside as context, marked an estimate.
    const flag = rawDropoff > 0.30 ? 'high' : rawDropoff >= 0.20 ? 'elevated' : 'ok';
    return { applicable: true, sets: work.length, load: load0,
             rawDropoff: +rawDropoff.toFixed(3), adjustedDropoff: +adjustedDropoff.toFixed(3),
             perSetDeltas: perSetDeltas, estimate: (!perSet && sessRir != null), flag: flag };
  }

  // Guardrail: is a proposed top-set load a big jump over recent history for this lift?
  // history = [{date, topKg}] (or {date, sets} which we reduce to a top load). Compares
  // against the heaviest top set in the trailing `windowDays` (default 14), normalises to a
  // weekly rate, and grades it. Informs; never blocks. Thresholds differ by equipment class
  // because a machine tolerates faster loading than a free-weight compound.
  const LOADJUMP_THRESH = {
    fixed: { notice: 7, warn: 10 },   // machine / smith / fixed path
    free:  { notice: 5, warn: 7.5 }   // barbell / dumbbell compound
  };
  function loadJumpCheck(proposedTopSetKg, history, opts) {
    const o = opts || {}, none = { severity: 'none', pctChange: null, daysSince: null, priorTopSetKg: null };
    const prop = +proposedTopSetKg;
    if (!(prop > 0)) return none;
    const rows = (history || []).map(h => {
      let top = +h.topKg;
      if (!(top > 0) && h.sets) top = (h.sets || []).reduce((m, s) => {
        const bw = h.bodyweightKg != null ? +h.bodyweightKg : (+o.bodyweightKg || 0);
        const load = s.bw ? bw + (+s.kg || 0) : (+s.kg || 0);
        return !s.warmup && +s.reps > 0 && load > m ? load : m;
      }, 0);
      return { date: h.date, top: top };
    }).filter(h => h.date && h.top > 0);
    if (!rows.length) return none;
    const asOf = o.asOf || rows.map(r => r.date).sort().pop();
    const win = +o.windowDays > 0 ? +o.windowDays : 14;
    const recent = rows.filter(r => { const dd = isoDay(asOf) - isoDay(r.date); return dd >= 0 && dd <= win; });
    if (!recent.length) return none;
    const prior = recent.reduce((a, b) => b.top > a.top ? b : a);
    const daysSince = Math.max(1, isoDay(asOf) - isoDay(prior.date));
    const pctChange = (prop - prior.top) / prior.top * 100;
    const pctPerWeek = pctChange * 7 / daysSince;
    const cls = (o.equipment === 'machine' || o.equipment === 'smith' || o.pattern === 'isolation') ? 'fixed' : 'free';
    const th = LOADJUMP_THRESH[cls];
    let severity = 'none';
    if (pctPerWeek > th.warn) severity = 'warn';
    else if (pctPerWeek > th.notice) severity = 'notice';
    return { severity: severity, pctChange: +pctChange.toFixed(1), daysSince: daysSince,
             priorTopSetKg: +prior.top.toFixed(1), pctPerWeek: +pctPerWeek.toFixed(1),
             cls: cls, message: severity === 'none' ? '' :
               `+${pctChange.toFixed(1)}% vs ${daysSince} day${daysSince === 1 ? '' : 's'} ago` +
               ` — ${pctPerWeek.toFixed(1)}%/wk. Typical safe loading is under ${th.warn}%/wk.` };
  }

  // ---- set-count guardrail -----------------------------------------------------
  // The parse most likely to be wrong is the one that invents sets: "8×13, 6x12, 6x11"
  // once read as thirteen. A count well past what this lift usually gets is flagged at
  // review time. Like the load-jump check it informs and never gates. History is
  // [{sets:[...]}] from earlier sessions; with none, more than 8 is flagged on its own.
  const SET_COUNT_CEIL = 8;
  function setCountCheck(proposedSets, history) {
    const n = (proposedSets || []).length;
    const counts = (history || []).map(h => (h && h.sets || []).length).filter(c => c > 0).slice(-5);
    const usual = counts.length ? Math.max.apply(null, counts) : null;
    const limit = usual == null ? SET_COUNT_CEIL : Math.max(SET_COUNT_CEIL, Math.ceil(usual * 1.5));
    if (n <= limit) return { flag: false, sets: n, usual: usual, message: '' };
    return { flag: true, sets: n, usual: usual,
             message: (usual == null ? `${n} sets` : `${n} sets, against at most ${usual} in recent sessions`) +
                      ' — check the line was read the way you meant' };
  }

  // ---- data-quality: intake variability and TDEE confidence ------------------
  // Coefficient of variation of daily intake — the cheapest data-quality signal there is,
  // and the gate on whether an adaptive TDEE means anything. A 4,900 kcal day next to a
  // 1,600 makes the average unreadable however many days you log.
  function intakeStats(intakes) {
    const xs = (intakes || []).map(Number).filter(v => v > 0);
    if (!xs.length) return { n: 0, mean: 0, sd: 0, cv: null };
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((s, v) => s + (v - mean) * (v - mean), 0) / xs.length);
    return { n: xs.length, mean: Math.round(mean), sd: Math.round(sd), cv: mean > 0 ? +(sd / mean * 100).toFixed(1) : null };
  }
  // Confidence is about matched data and a precise scale trend. Day-to-day intake
  // variation is behavioural context, not evidence that accurately logged data is bad.
  function tdeeConfidence(o) {
    o = o || {};
    const nI = +o.nIntakeDays || 0, nW = +o.nWeighIns || 0;
    const coverage = o.coverage == null ? 1 : +o.coverage;
    const span = +o.spanDays || 0, se = o.energySE;
    if (nI < 7 || nW < 2 || coverage < 0.5) return 'none';
    if (nI < 14 || nW < 7 || span < 14 || coverage < 0.8) return 'low';
    if (nI >= 21 && nW >= 12 && span >= 21 && coverage >= 0.9 && (se == null || se <= 175)) return 'high';
    if (se == null || se <= 300) return 'medium';
    return 'low';
  }
  // A TDEE readout that surfaces its own uncertainty: a point estimate, an interval, the two
  // methods that disagree (weight-trend regression vs Mifflin×activity) and their gap, plus
  // the earned confidence. Composes the existing calibrateTDEE — it does not replace it.
  function tdeeReadout(o) {
    o = o || {};
    const formula = +o.formula || 0;
    const stats = intakeStats(o.intakes || []);
    const avgIntake = o.avgIntake != null ? +o.avgIntake : stats.mean;
    const rate = o.ratePerWeek;
    const cal = calibrateTDEE(formula, avgIntake, rate == null ? null : rate, +o.sampleDays || 0,
      {coverage:o.coverage, rateSEPerWeek:o.rateSEPerWeek, nWeighIns:o.nWeighIns});
    const regression = cal.dataTDEE;                 // weight-trend implied
    const predictive = cal.hasFormula ? cal.formula : 0;   // Mifflin × activity implied (0 if no profile)
    const confidence = tdeeConfidence({ nIntakeDays: stats.n, nWeighIns: +o.nWeighIns || 0,
      coverage:o.coverage, spanDays:+o.sampleDays||0, energySE:cal.energySE });
    const gapKcal = (regression != null && predictive > 0) ? Math.abs(regression - predictive) : null;
    // Interval: the span between the two methods when both exist and disagree; otherwise a
    // ±band that tightens as confidence rises.
    let lo, hi;
    if (regression != null && predictive > 0) {
      lo = Math.min(regression, predictive); hi = Math.max(regression, predictive);
    } else {
      const band = confidence === 'high' ? 0.05 : confidence === 'medium' ? 0.08 : 0.12;
      lo = Math.round(cal.blended * (1 - band)); hi = Math.round(cal.blended * (1 + band));
    }
    const warnings = [];
    if (o.coverage != null && +o.coverage < 0.9) warnings.push(`intake logged on ${Math.round(+o.coverage*100)}% of matched days`);
    if (cal.energySE != null && cal.energySE > 300) warnings.push('weight trend is still noisy');
    if ((+o.nWeighIns || 0) < 10) warnings.push('fewer than 10 valid weigh-ins');
    if (stats.n < 14) warnings.push('fewer than 14 logged intake days');
    return { pointEstimate: cal.blended, interval: [lo, hi], modelRange:[lo,hi], method: cal.w >= 0.66 ? 'regression' : cal.w <= 0.34 ? 'predictive' : 'blended',
             confidence: confidence, cv: stats.cv, nIntakeDays: stats.n, nWeighIns: +o.nWeighIns || 0,
             coverage:o.coverage==null?null:+o.coverage, energySE:cal.energySE,
             disagreement: { regression: regression, predictive: predictive, gapKcal: gapKcal }, warnings: warnings };
  }
  // A single "how much should I trust the app's reads right now" score from the input
  // signals it already has. Not a verdict about the body — a verdict about the data.
  function dataTrust(o) {
    o = o || {};
    const cv = o.intakeCV, nI = +o.nIntakeDays || 0, nW = +o.nWeighIns || 0, span = +o.spanDays || 0;
    const coverage = o.coverage == null ? 1 : +o.coverage;
    const items = [];
    items.push({ key: 'intakeDays', ok: nI >= 14, label: `${nI} intake day${nI === 1 ? '' : 's'} logged`, want: '14+' });
    items.push({ key: 'coverage', ok: coverage >= 0.9, warn: coverage >= 0.8,
                 label:`matched-day coverage ${Math.round(coverage*100)}%`, want:'90%+' });
    items.push({ key: 'weighIns', ok: nW >= 10, label: `${nW} weigh-in${nW === 1 ? '' : 's'}`, want: '10+' });
    items.push({ key: 'history', ok: span >= 42, label: `${span} days of history`, want: '42+' });
    const score = items.filter(i => i.ok).length / items.length;
    const tier = score >= 0.75 ? 'high' : score >= 0.5 ? 'medium' : 'low';
    return { tier: tier, score: +score.toFixed(2), items: items,
             consistency:cv==null?null:(cv<10?'steady':cv<20?'varied':'highly varied') };
  }

  // A deliberately lighter week reads as "regressing" unless it is recognised as a deload.
  // Heuristic: the session's median top-load, relative to each exercise's trailing max, has
  // dropped by at least `drop` (default 12%). Used to auto-suggest the deload flag; the user
  // still confirms it. priorMax: {exerciseId: kg} of recent maxima before this session.
  function deloadRatio(session, priorMax, opts) {
    const o = opts || {}, ratios = [];
    (session && session.exercises || []).forEach(ex => {
      const pm = +(priorMax && priorMax[ex.id]) || 0;
      if (!(pm > 0)) return;
      const top = (ex.sets || []).reduce((m, s) => !s.warmup && +s.reps > 0 && +s.kg > m ? +s.kg : m, 0);
      if (top > 0) ratios.push(top / pm);
    });
    if (!ratios.length) return { deload: false, ratio: null, n: 0 };
    const med = median(ratios), drop = +o.drop > 0 ? +o.drop : 0.12;
    return { deload: med <= 1 - drop, ratio: +med.toFixed(3), n: ratios.length };
  }

  // ---- Service-worker update policy ------------------------------------------
  // When a new worker takes control, the page in front of the user is still running the
  // OLD script and stylesheet — only a reload swaps it. Deciding WHEN to reload is a
  // policy with real consequences (a reload discards anything typed but not committed),
  // so it lives here as a pure function rather than as branches tangled into a listener.
  //
  //   trigger 'activated' — a new worker just claimed the page.
  //   trigger 'reopened'  — the app became visible again.
  //
  //   'reload' — take the update now; nothing is in flight.
  //   'offer'  — show the toast and let the user pick the moment.
  //   'wait'   — a new worker is ready but the app is not on screen; act on return.
  //   'check'  — nothing pending; poll the server for a new worker.
  //   'none'   — do nothing.
  //
  // The rule that matters: never reload while the app is being looked at (that yanks the
  // page away mid-thought) and never reload while work is in progress (that destroys it).
  // Reopening an idle app is the one moment where a swap costs the user nothing.
  function swUpdateAction(o) {
    o = o || {};
    if (!o.hadController || o.reloading) return 'none';   // first install controls nothing yet
    if (o.trigger === 'activated')
      return !o.visible ? 'wait' : (o.offered ? 'none' : 'offer');
    // 'reopened'
    if (!o.pending) return 'check';
    if (!o.visible) return 'none';
    if (o.busy) return o.offered ? 'none' : 'offer';
    return 'reload';
  }

  // ---- Sync merge -----------------------------------------------------------
  const recordStamp = (r, fallback) => (r && (r.updatedAt || r.loggedAt || r.at)) || fallback || '';
  function tombMap(list) {
    const out={};
    (list||[]).forEach(t=>{ if(t&&t.id&&(!out[t.id]||String(t.deletedAt||'')>out[t.id])) out[t.id]=String(t.deletedAt||''); });
    return out;
  }
  // Entry-level merge for food days. Stable ids and deletion tombstones let two devices add
  // different meals to the same date without either whole-day edit erasing the other.
  function mergeRecordStates(local, remote) {
    local=local||{}; remote=remote||{};
    const days={},meta={},tombstones={},clears={};
    const dates=new Set(Object.keys(local.days||{}).concat(Object.keys(remote.days||{}),
      Object.keys(local.tombstones||{}),Object.keys(remote.tombstones||{}),Object.keys(local.clears||{}),Object.keys(remote.clears||{})));
    dates.forEach(d=>{
      const la=(local.days||{})[d], ra=(remote.days||{})[d];
      const lm=(local.meta||{})[d]||'', rm=(remote.meta||{})[d]||'';
      const lclear=(local.clears||{})[d]||'', rclear=(remote.clears||{})[d]||'', clear=lclear>rclear?lclear:rclear;
      const lt=tombMap((local.tombstones||{})[d]), rt=tombMap((remote.tombstones||{})[d]), tm={};
      Object.keys(Object.assign({},lt,rt)).forEach(id=>tm[id]=(lt[id]||'')>(rt[id]||'')?lt[id]:rt[id]);
      const both=[].concat(Array.isArray(la)?la:[],Array.isArray(ra)?ra:[]);
      // Legacy un-keyed arrays cannot be safely unioned. Keep the established day-LWW rule;
      // the boot migration keys every local record before the next sync.
      if(both.some(x=>!x||!x._id)) {
        const win=rm>lm?ra:la;
        days[d]=Array.isArray(win)?win.slice():Array.isArray(la)?la.slice():Array.isArray(ra)?ra.slice():[];
      } else {
        const by={};
        const take=(x,fallback)=>{
          const old=by[x._id];
          if(!old||recordStamp(x,fallback)>recordStamp(old.item,old.fallback)) by[x._id]={item:x,fallback};
        };
        (la||[]).forEach(x=>take(x,lm)); (ra||[]).forEach(x=>take(x,rm));
        days[d]=Object.keys(by).map(id=>by[id]).filter(x=>{
          const st=recordStamp(x.item,x.fallback);
          return !(clear&&clear>=st)&&!(tm[x.item._id]&&tm[x.item._id]>=st);
        }).map(x=>x.item).sort((a,b)=>{
          const aa=a.eatenAt||a.at||a.loggedAt||'', bb=b.eatenAt||b.at||b.loggedAt||'';
          return aa===bb?String(a._id).localeCompare(String(b._id)):aa<bb?-1:1;
        });
      }
      meta[d]=lm>rm?lm:rm;
      if(clear) clears[d]=clear;
      const tl=Object.keys(tm).map(id=>({id,deletedAt:tm[id]})); if(tl.length)tombstones[d]=tl;
    });
    return {days,meta,tombstones,clears};
  }

  const workoutExerciseKey = ex => {
    const id=String((ex&&(ex.id||ex.name))||'').trim().toLowerCase();
    const equipment=String((ex&&ex.equipment)||'').trim().toLowerCase();
    return id+(equipment?'@'+equipment:'');
  };
  const workoutSetShape = s => JSON.stringify({
    kg:+(s&&s.kg)||0,reps:+(s&&s.reps)||0,bw:!!(s&&s.bw),
    added:+(s&&s.added)||0,warmup:!!(s&&s.warmup)
  });
  // Merge set records by stable id first. When two legacy exercise copies have different
  // ids, their sets also have different ids; cap each identical set shape at the larger
  // multiplicity on either side. That collapses a copied 3-set block to 3 sets while still
  // preserving genuine repeated sets and any extra/different work logged on one device.
  function mergeWorkoutSets(xs,ys,tm,preferY) {
    const a=(xs||[]).map((s,i)=>({s,id:s&&s._id||`anon:a:${i}:${workoutSetShape(s)}`}));
    const b=(ys||[]).map((s,i)=>({s,id:s&&s._id||`anon:b:${i}:${workoutSetShape(s)}`}));
    const by={};
    a.concat(b).forEach(x=>{
      if(!x.s)return;const old=by[x.id];
      if(!old||recordStamp(x.s)>recordStamp(old.s))by[x.id]=x;
    });
    const live=x=>x&&x.s&&!(x.s._id&&tm[x.s._id]&&tm[x.s._id]>=recordStamp(x.s));
    const count=arr=>{const out={};arr.forEach(x=>{
      if(!live(x))return;const winner=by[x.id];
      // An edited stable-id set only counts in its winning shape.
      if(winner&&winner.s!==x.s)return;
      const k=workoutSetShape(x.s);out[k]=(out[k]||0)+1;
    });return out;};
    const ca=count(a),cb=count(b),target={};
    Object.keys(Object.assign({},ca,cb)).forEach(k=>target[k]=Math.max(ca[k]||0,cb[k]||0));
    const order=(preferY?b.concat(a):a.concat(b)).concat(Object.keys(by).map(id=>by[id]));
    const used={},emitted={},out=[];
    order.forEach(x=>{
      const winner=by[x.id];if(!live(winner)||used[x.id])return;
      const k=workoutSetShape(winner.s);
      if((emitted[k]||0)>=(target[k]||0))return;
      used[x.id]=true;emitted[k]=(emitted[k]||0)+1;out.push(winner.s);
    });
    return out;
  }

  function mergeWorkoutDay(a,b,aStamp,bStamp) {
    if(!a)return b; if(!b)return a;
    const newer=bStamp>aStamp?b:a, older=newer===a?b:a;
    const out=Object.assign({},older,newer), tm=Object.assign({},older._tombstones||{},newer._tombstones||{});
    Object.keys(older._tombstones||{}).forEach(id=>{
      if(String(older._tombstones[id])>String(tm[id]||''))tm[id]=older._tombstones[id];
    });
    const exBy={};
    [].concat(a.exercises||[],b.exercises||[]).forEach(ex=>{
      if(!ex)return;
      const recordId=ex._id||ex.id;
      if(recordId&&tm[recordId]&&tm[recordId]>=recordStamp(ex))return;
      const key=workoutExerciseKey(ex)||String(recordId||'');
      const old=exBy[key];
      if(!old)exBy[key]=Object.assign({},ex,{sets:mergeWorkoutSets(ex.sets,[],tm,false)});
      else {
        const es=recordStamp(ex),os=recordStamp(old);
        const win=es>os?ex:es<os?old:String(ex._id||'')<String(old._id||'')?ex:old;
        exBy[key]=Object.assign({},old,ex,win,{sets:mergeWorkoutSets(old.sets,ex.sets,tm,win===ex)});
      }
    });
    out.exercises=Object.keys(exBy).map(id=>exBy[id]);
    out._tombstones=tm;
    return out;
  }

  // Repair one stored session using the same semantic merge as sync. This is deliberately
  // idempotent and runs during migration, so sessions already doubled by an older client are
  // fixed locally and the cleaned shape is what the next sync uploads.
  function normalizeWorkoutDay(w) {
    if(!w||typeof w!=='object')return w;
    const empty={date:w.date,exercises:[],_tombstones:w._tombstones||{}};
    return mergeWorkoutDay(w,empty,w.updatedAt||'',w.updatedAt||'');
  }

  function mergeWorkoutStates(local,remote){
    local=local||{};remote=remote||{};const days={},meta={};
    const dates=new Set(Object.keys(local.days||{}).concat(Object.keys(remote.days||{})));
    dates.forEach(d=>{const lm=(local.meta||{})[d]||'',rm=(remote.meta||{})[d]||'';
      days[d]=mergeWorkoutDay((local.days||{})[d],(remote.days||{})[d],lm,rm);meta[d]=lm>rm?lm:rm;});
    return {days,meta};
  }

  // Legacy last-write-wins per day remains for scalar per-day maps (weight, tape, doses).
  // A sync state is {days:{'YYYY-MM-DD':[entries]}, meta:{'YYYY-MM-DD':isoStamp}}.
  // Per-day (not per-blob) LWW makes "phone logs lunch, PC logs dinner on another
  // day" trivially safe; a same-day conflict resolves to the most recent editor.
  // Days with no meta stamp count as oldest, and a day deleted on one side but
  // edited later on the other survives. Returns fresh objects; inputs untouched.
  function mergeSyncStates(local, remote) {
    const days = {}, meta = {};
    const stamp = (s, d) => (s.meta && s.meta[d]) || '';
    const dates = new Set(
      Object.keys((local && local.days) || {}).concat(Object.keys((remote && remote.days) || {})));
    dates.forEach(d => {
      let win = stamp(remote, d) > stamp(local, d) ? remote : local;
      if (!(win.days && win.days[d] !== undefined)) win = win === remote ? local : remote;  // stale stamp without data
      if (win.days && win.days[d] !== undefined) { days[d] = win.days[d]; meta[d] = stamp(win, d); }
    });
    return { days, meta };
  }

  // ---- Ternary meal engineering (barycentric) ------------------------------
  // Three foods balanced against a strict calorie target. A point in the triangle
  // has barycentric weights w=[wA,wB,wC], w>=0, sum 1 — the fraction of the calorie
  // budget spent on each food. Vertices = 100% of one food; centre = equal thirds.
  const ternary = {
    // Cartesian <-> barycentric for a triangle V = [[x,y],[x,y],[x,y]].
    cartesianFromBary(w, V) {
      return [
        w[0] * V[0][0] + w[1] * V[1][0] + w[2] * V[2][0],
        w[0] * V[0][1] + w[1] * V[1][1] + w[2] * V[2][1]
      ];
    },
    baryFromCartesian(px, py, V) {
      const [x1, y1] = V[0], [x2, y2] = V[1], [x3, y3] = V[2];
      const det = (y2 - y3) * (x1 - x3) + (x3 - x2) * (y1 - y3);
      const w1 = ((y2 - y3) * (px - x3) + (x3 - x2) * (py - y3)) / det;
      const w2 = ((y3 - y1) * (px - x3) + (x1 - x3) * (py - y3)) / det;
      return [w1, w2, 1 - w1 - w2];
    },
    // Project an arbitrary weight vector back into the valid simplex: clamp negative
    // weights (dragged outside the triangle) to 0 and renormalise.
    clampBary(w) {
      const c = w.map(v => Math.max(0, v));
      const sum = c[0] + c[1] + c[2];
      return sum > 0 ? c.map(v => v / sum) : [1 / 3, 1 / 3, 1 / 3];
    },
    // Grams of each food for weights w at a calorie target. g_i = w_i*target*100/kcal_i.
    baryToGrams(w, foods, targetKcal) {
      return foods.map((f, i) => f.kcal > 0 ? w[i] * targetKcal * 100 / f.kcal : 0);
    },
    // Nutrient totals for a grams triple. kcal always ~= targetKcal by construction.
    totalsForGrams(grams, foods) {
      return grams.reduce((t, g, i) => {
        const s = g / 100, f = foods[i];
        t.kcal += (f.kcal || 0) * s; t.p += (f.p || 0) * s;
        t.f += (f.f || 0) * s; t.c += (f.c || 0) * s;
        return t;
      }, { kcal: 0, p: 0, f: 0, c: 0 });
    },
    // Protein at each pure vertex: all budget on food i -> target*p_i/kcal_i grams * ...
    vertexProteins(foods, targetKcal) {
      return foods.map(f => f.kcal > 0 ? targetKcal * f.p / f.kcal : 0);
    },
    // The iso-protein contour (combo protein == pNeed) is a straight line; return the
    // (<=2) points where it crosses the triangle edges, or [] if it misses entirely.
    isoProteinCrossings(foods, targetKcal, pNeed, V) {
      const P = this.vertexProteins(foods, targetKcal);
      const edges = [[0, 1], [1, 2], [2, 0]];
      const pts = [];
      edges.forEach(([i, j]) => {
        const denom = P[j] - P[i];
        if (Math.abs(denom) < 1e-9) return;             // edge is level in protein
        const t = (pNeed - P[i]) / denom;
        if (t < -1e-9 || t > 1 + 1e-9) return;          // crossing lies outside the edge
        const pt = [
          V[i][0] + t * (V[j][0] - V[i][0]),
          V[i][1] + t * (V[j][1] - V[i][1])
        ];
        if (!pts.some(q => Math.hypot(q[0] - pt[0], q[1] - pt[1]) < 1e-6)) pts.push(pt);
      });
      return pts.slice(0, 2);
    },
    // The "green zone" polygon (protein >= pNeed), ordered for SVG fill. Empty if the
    // whole triangle is short; the full triangle if every vertex already clears pNeed.
    greenPolygon(foods, targetKcal, pNeed, V) {
      const P = this.vertexProteins(foods, targetKcal);
      const green = [0, 1, 2].filter(i => P[i] >= pNeed - 1e-9);
      if (green.length === 3) return V.slice();
      if (green.length === 0) return [];
      const pts = green.map(i => V[i]).concat(this.isoProteinCrossings(foods, targetKcal, pNeed, V));
      // Order by angle around the centroid so the polygon is non-self-intersecting.
      const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
      const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      return pts.slice().sort((a, b) =>
        Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
    }
  };

  // ---- Future-date lock & sync-safe date shifting / gap collapsing ----------
  function addDaysISO(iso, delta) { return dayIso(isoDay(iso) + delta); }
  function daysBetween(a, b) { return isoDay(b) - isoDay(a); }
  function shiftIsoDate(str, deltaDays) {
    if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(str)) return str;
    return addDaysISO(str.slice(0, 10), -deltaDays) + str.slice(10);
  }
  // The plate step for one lift: the smallest gap between loads actually used for it, so a cable
  // stack that moves in 5s steps by 5. 2.5 kg until there is something to go on.
  function loadStep(loads) {
    const xs = Array.from(new Set((loads || []).map(x => Math.round(+x * 100) / 100).filter(x => x > 0))).sort((a, b) => a - b);
    let gap = Infinity;
    for (let i = 1; i < xs.length; i++) gap = Math.min(gap, xs[i] - xs[i - 1]);
    return xs.length >= 3 && gap >= 1 && gap <= 5 ? gap : 2.5;
  }
  // The weigh-in card's reading. series = [{date, kg}] oldest first; one number a day is mostly
  // water, so the comparison is this week's average against the week before.
  function weighInSummary(series, date) {
    const past = (series || []).filter(p => p.date <= date && +p.kg > 0);
    if (!past.length) return null;
    const at = p => (Date.parse(date) - Date.parse(p.date)) / 86400000;
    const mean = xs => xs.length ? xs.reduce((a, p) => a + p.kg, 0) / xs.length : null;
    const wk = past.filter(p => at(p) < 7), before = past.filter(p => at(p) >= 7 && at(p) < 14);
    const before1 = past.filter(p => p.date < date);
    const avg = mean(wk), prevAvg = mean(before);
    return { last: before1.length ? before1[before1.length - 1] : null, today: past[past.length - 1].date === date ? past[past.length - 1].kg : null,
             avg, n: wk.length, prevAvg, change: wk.length >= 2 && before.length >= 2 ? avg - prevAvg : null,
             recent: past.filter(p => at(p) < 30) };
  }

  // How full the browser's store is. Chromium allows 5,242,880 characters of keys plus values
  // per site (measured, Edge, Dec 2026). Past the cap every write fails, so say so well before it.
  const STORAGE_CAP_CHARS = 5242880, STORAGE_WARN_AT = 0.8;
  function storageLevel(usedChars) {
    const pct = Math.max(0, +usedChars || 0) / STORAGE_CAP_CHARS;
    return { pct, warn: pct >= STORAGE_WARN_AT };
  }

  // Restoring a backup's exercise list. The app starts with SEED_EXERCISES, so "skip any id that is
  // already here" threw away every muscle map and alias saved on a built-in lift. A record still
  // identical to its seed holds no local work, so the backup's version fills it; an edited one wins.
  function mergeCatalogBackup(local, backup) {
    const seed = {}, out = (local || []).slice(), at = {};
    SEED_EXERCISES.forEach(s => { seed[s.id] = JSON.stringify(s); });
    out.forEach((c, i) => { if (c && c.id) at[c.id] = i; });
    let changed = 0;
    (backup || []).forEach(c => {
      if (!c || !c.id || !c.name) return;
      const i = at[c.id];
      if (i == null) { at[c.id] = out.push(c) - 1; changed++; }
      else if (JSON.stringify(out[i]) === seed[c.id] && JSON.stringify(c) !== seed[c.id]) { out[i] = c; changed++; }
    });
    return { list: out, changed };
  }

  function canCloseDay(activeDate, wallDate) {
    if (!activeDate || !wallDate || !/^\d{4}-\d{2}-\d{2}$/.test(activeDate) || !/^\d{4}-\d{2}-\d{2}$/.test(wallDate))
      return { allowed: false, nextDate: null, reason: 'invalid' };
    if (activeDate > wallDate) return { allowed: false, nextDate: null, reason: 'ahead' };
    if (activeDate === wallDate) return { allowed: false, nextDate: null, reason: 'today' };
    const next = addDaysISO(activeDate, 1);
    return { allowed: true, nextDate: wallDate > next ? wallDate : next, reason: 'ok' };
  }
  function dayRecordCounts(snapshot, d) {
    const s = snapshot || {};
    const food = Array.isArray(s.days && s.days[d]) ? s.days[d].length : 0;
    const workout = (s.workouts && s.workouts[d] && Array.isArray(s.workouts[d].exercises)) ? s.workouts[d].exercises.length : 0;
    const weight = (s.weights && +(s.weights[d]) > 0) ? 1 : 0;
    const measures = (s.measures && s.measures[d] && typeof s.measures[d] === 'object') ? Object.keys(s.measures[d]).length : 0;
    const supps = Array.isArray(s.suppLog && s.suppLog[d]) ? s.suppLog[d].length : 0;
    return { food, workout, weight, measures, supps, total: food + workout + weight + measures + supps };
  }
  function dayHasUserData(snapshot, d) {
    return dayRecordCounts(snapshot, d).total > 0;
  }
  function allSnapshotDates(snapshot) {
    const s = snapshot || {}, set = {};
    ['days', 'workouts', 'weights', 'measures', 'suppLog', 'nudges'].forEach(k => {
      Object.keys(s[k] || {}).forEach(d => { if (/^\d{4}-\d{2}-\d{2}$/.test(d)) set[d] = true; });
    });
    return Object.keys(set).sort();
  }
  function detectDateShift(snapshot, activeDate, wallDate) {
    const s = snapshot || {};
    const loggedDates = allSnapshotDates(s).filter(d => dayHasUserData(s, d));
    const maxLogged = loggedDates.length ? loggedDates[loggedDates.length - 1] : null;
    const endDate = [activeDate, maxLogged].filter(Boolean).sort().pop() || wallDate;
    const aheadDays = (activeDate && wallDate && activeDate > wallDate) ? daysBetween(wallDate, activeDate) : 0;
    // Walk backward up to 30 days from endDate to locate empty gaps preceding trailing logged days.
    let nearestGap = null, earliestGapStart = null, emptyDaysInWindow = 0;
    let seenLogged = false;
    for (let i = 0; i <= 30; i++) {
      const d = addDaysISO(endDate, -i);
      const has = dayHasUserData(s, d);
      if (has) { seenLogged = true; continue; }
      if (!seenLogged) continue;
      // Found an empty day before a logged day.
      if (!nearestGap) {
        let gapStart = d;
        while (i + 1 <= 30 && !dayHasUserData(s, addDaysISO(endDate, -(i + 1)))) {
          i++;
          gapStart = addDaysISO(endDate, -i);
        }
        nearestGap = { gapStart, gapEnd: d, gapDays: daysBetween(gapStart, d) + 1 };
        earliestGapStart = gapStart;
        if (i <= 14) emptyDaysInWindow += nearestGap.gapDays;
      } else if (i <= 14) {
        earliestGapStart = d;
        emptyDaysInWindow++;
      }
    }
    const suggestedShift = aheadDays || (nearestGap ? nearestGap.gapDays : 1);
    const suggestedFrom = nearestGap
      ? addDaysISO(nearestGap.gapEnd, 1)
      : addDaysISO(endDate, -Math.max(1, aheadDays));
    return { aheadDays, activeDate, wallDate, maxLogged, endDate, nearestGap, earliestGapStart, emptyDaysInWindow, suggestedShift, suggestedFrom };
  }
  function finalizeShiftPlan(snapshot, opts, movesRaw, mode, activeAfter) {
    const s = snapshot || {};
    const moves = movesRaw.filter(m => m.from !== m.to);
    const sourceSet = new Set(moves.map(m => m.from));
    const destSet = new Set(moves.map(m => m.to));
    let hasCollisions = false, totalRecords = 0;
    const enriched = moves.map(m => {
      const counts = dayRecordCounts(s, m.from);
      const collision = !sourceSet.has(m.to) && dayHasUserData(s, m.to);
      if (collision) hasCollisions = true;
      totalRecords += counts.total;
      return { from: m.from, to: m.to, counts, collision };
    });
    const vacated = moves.map(m => m.from).filter(d => !destSet.has(d));
    return {
      mode, fromDate: opts.fromDate, toDate: opts.toDate, shiftDays: opts.shiftDays || 0,
      moves: enriched, vacated, activeBefore: opts.activeDate, activeAfter,
      hasCollisions, totalRecords
    };
  }
  function buildShiftPlan(snapshot, opts) {
    const o = opts || {};
    const fromDate = o.fromDate, toDate = o.toDate;
    const shiftDays = Math.floor(+o.shiftDays || 0);
    if (!fromDate || !toDate || fromDate > toDate || shiftDays < 1) {
      return { mode: 'shift', fromDate, toDate, shiftDays, moves: [], vacated: [], activeBefore: o.activeDate, activeAfter: o.activeDate, hasCollisions: false, totalRecords: 0 };
    }
    const movesRaw = [];
    for (let d = fromDate; d <= toDate; d = addDaysISO(d, 1)) {
      if (dayHasUserData(snapshot, d) || (snapshot && snapshot.nudges && snapshot.nudges[d])) {
        movesRaw.push({ from: d, to: addDaysISO(d, -shiftDays) });
      }
    }
    let activeAfter = o.activeDate;
    if (o.activeDate && o.activeDate >= fromDate && o.activeDate <= toDate) {
      activeAfter = addDaysISO(o.activeDate, -shiftDays);
    } else if (o.wallDate && o.activeDate && o.activeDate > o.wallDate) {
      activeAfter = addDaysISO(o.activeDate, -Math.min(shiftDays, daysBetween(o.wallDate, o.activeDate)));
    }
    return finalizeShiftPlan(snapshot, Object.assign({}, o, { shiftDays }), movesRaw, 'shift', activeAfter);
  }
  function buildCompactPlan(snapshot, opts) {
    const o = opts || {};
    const fromDate = o.fromDate, toDate = o.toDate;
    const targetEndDate = o.targetEndDate || o.wallDate || toDate;
    if (!fromDate || !toDate || fromDate > toDate) {
      return { mode: 'compact', fromDate, toDate, shiftDays: 0, moves: [], vacated: [], activeBefore: o.activeDate, activeAfter: o.activeDate, hasCollisions: false, totalRecords: 0 };
    }
    const logged = [];
    let hasEmpty = false;
    for (let d = fromDate; d <= toDate; d = addDaysISO(d, 1)) {
      if (dayHasUserData(snapshot, d)) logged.push(d);
      else hasEmpty = true;
    }
    if (!logged.length || !hasEmpty) {
      const aa = (o.activeDate && targetEndDate && o.activeDate > targetEndDate) ? targetEndDate : o.activeDate;
      return { mode: 'compact', fromDate, toDate, shiftDays: 0, moves: [], vacated: [], activeBefore: o.activeDate, activeAfter: aa, hasCollisions: false, totalRecords: 0 };
    }
    // Pack logged days backward right-to-left ending no later than min(targetEndDate, last logged).
    // Never moves a day forward (to <= from for every day).
    const maxLast = logged[logged.length - 1];
    let cursor = targetEndDate && targetEndDate < maxLast ? targetEndDate : maxLast;
    const movesRaw = [];
    const map = {};
    for (let i = logged.length - 1; i >= 0; i--) {
      const from = logged[i];
      const to = cursor < from ? cursor : from;
      map[from] = to;
      movesRaw.unshift({ from, to });
      cursor = addDaysISO(to, -1);
    }
    let activeAfter = o.activeDate;
    if (o.activeDate && targetEndDate && o.activeDate > targetEndDate) activeAfter = targetEndDate;
    else if (o.activeDate && map[o.activeDate]) activeAfter = map[o.activeDate];
    return finalizeShiftPlan(snapshot, o, movesRaw, 'compact', activeAfter);
  }
  function applyDateShift(snapshot, plan, nowIso) {
    const clone = x => JSON.parse(JSON.stringify(x || {}));
    const now = nowIso || new Date().toISOString();
    const nowMs = Number.isFinite(Date.parse(now)) ? Date.parse(now) : Date.now();
    const out = {
      days: clone(snapshot.days),
      meta: clone(snapshot.meta),
      tombstones: clone(snapshot.tombstones),
      clears: clone(snapshot.clears),
      workouts: clone(snapshot.workouts),
      wkMeta: clone(snapshot.wkMeta),
      weights: clone(snapshot.weights),
      wMeta: clone(snapshot.wMeta),
      measures: clone(snapshot.measures),
      mMeta: clone(snapshot.mMeta),
      suppLog: clone(snapshot.suppLog),
      sMeta: clone(snapshot.sMeta),
      nudges: clone(snapshot.nudges),
      nMeta: clone(snapshot.nMeta),
      activeDate: (plan && plan.activeAfter) || snapshot.activeDate
    };
    if (!plan || !Array.isArray(plan.moves) || !plan.moves.length) return out;
    const sourceSet = new Set(plan.moves.map(m => m.from));
    const destSet = new Set(plan.moves.map(m => m.to));
    const orig = {
      days: clone(snapshot.days),
      workouts: clone(snapshot.workouts),
      weights: clone(snapshot.weights),
      measures: clone(snapshot.measures),
      suppLog: clone(snapshot.suppLog),
      nudges: clone(snapshot.nudges)
    };
    const maxStampOn = d => {
      let mx = 0;
      const bump = v => { const t = typeof v === 'string' ? Date.parse(v) : NaN; if (Number.isFinite(t) && t > mx) mx = t; };
      bump(out.meta[d]); bump(out.clears[d]); bump(out.wkMeta[d]);
      bump(out.wMeta[d]); bump(out.mMeta[d]); bump(out.sMeta[d]); bump(out.nMeta[d]);
      if (Array.isArray(orig.days[d])) orig.days[d].forEach(e => bump(recordStamp(e, out.meta[d])));
      if (Array.isArray(out.tombstones[d])) out.tombstones[d].forEach(t => bump(t && t.deletedAt));
      const ow = orig.workouts[d];
      if (ow) {
        bump(ow.updatedAt); bump(ow.endedAt); bump(ow.startedAt);
        Object.values(ow._tombstones || {}).forEach(bump);
        (ow.exercises || []).forEach(ex => {
          if (!ex) return;
          bump(recordStamp(ex, out.wkMeta[d]));
          (ex.sets || []).forEach(st => { if (st) bump(recordStamp(st, out.wkMeta[d])); });
        });
      }
      return mx;
    };
    // Strictly ordered clearAt < writeAt (> every prior stamp on date d) so sync merges
    // kill replaced remote entries <= clearAt while keeping newly shifted entries at writeAt.
    const stampPairFor = d => {
      const oldMax = maxStampOn(d);
      const clearMs = Math.max(nowMs - 1, oldMax);
      const writeMs = Math.max(nowMs, clearMs + 1);
      return { clearAt: new Date(clearMs).toISOString(), writeAt: new Date(writeMs).toISOString() };
    };
    const mergeTombList = (existing, items, stamp) => {
      const by = tombMap(existing);
      (items || []).forEach(e => {
        if (e && e._id && (!by[e._id] || stamp > by[e._id])) by[e._id] = stamp;
      });
      return Object.keys(by).map(id => ({ id, deletedAt: by[id] }));
    };
    // Vacated dates: clear with tombstones/sentinels so sync propagates the removal cleanly.
    sourceSet.forEach(from => {
      if (destSet.has(from)) return;
      const { writeAt } = stampPairFor(from);
      if (Array.isArray(orig.days[from]) && orig.days[from].length) {
        out.tombstones[from] = mergeTombList(out.tombstones[from], orig.days[from], writeAt);
        out.clears[from] = writeAt;
        out.days[from] = [];
        out.meta[from] = writeAt;
      }
      if (orig.workouts[from]) {
        const ow = orig.workouts[from];
        const tm = Object.assign({}, ow._tombstones || {});
        (ow.exercises || []).forEach(ex => {
          const eid = ex && (ex._id || ex.id);
          if (eid) tm[eid] = writeAt;
          (ex && ex.sets || []).forEach(st => { if (st && st._id) tm[st._id] = writeAt; });
        });
        out.workouts[from] = { date: from, _id: 'workout_' + from, exercises: [], _tombstones: tm, updatedAt: writeAt };
        out.wkMeta[from] = writeAt;
      }
      if (orig.weights[from] != null) { out.weights[from] = null; out.wMeta[from] = writeAt; }
      if (orig.measures[from] && Object.keys(orig.measures[from]).length) { out.measures[from] = {}; out.mMeta[from] = writeAt; }
      if (Array.isArray(orig.suppLog[from]) && orig.suppLog[from].length) { out.suppLog[from] = []; out.sMeta[from] = writeAt; }
      if (orig.nudges[from] != null) { out.nudges[from] = null; out.nMeta[from] = writeAt; }
    });
    // Destination dates: replace with clearAt<writeAt tombstones if also a source; merge if unshifted data.
    plan.moves.forEach(m => {
      const { from, to } = m;
      const delta = daysBetween(to, from);
      const keepDest = !sourceSet.has(to);
      const { clearAt, writeAt } = stampPairFor(to);
      // Food
      if (Array.isArray(orig.days[from]) && orig.days[from].length) {
        const moved = orig.days[from].map(e => {
          const ne = Object.assign({}, e);
          if (ne.at) ne.at = shiftIsoDate(ne.at, delta);
          if (ne.eatenAt) ne.eatenAt = shiftIsoDate(ne.eatenAt, delta);
          if (ne.loggedAt) ne.loggedAt = shiftIsoDate(ne.loggedAt, delta);
          ne.updatedAt = writeAt;
          return ne;
        });
        const movedIds = new Set(moved.map(e => e._id).filter(Boolean));
        if (!keepDest) {
          const oldDest = Array.isArray(orig.days[to]) ? orig.days[to] : [];
          const tl = mergeTombList(out.tombstones[to], oldDest, clearAt).filter(t => !movedIds.has(t.id));
          if (tl.length) out.tombstones[to] = tl; else delete out.tombstones[to];
          out.clears[to] = clearAt;
          out.days[to] = moved;
        } else {
          if (out.clears[to]) delete out.clears[to];
          if (Array.isArray(out.tombstones[to])) {
            const left = out.tombstones[to].filter(t => !movedIds.has(t.id));
            if (left.length) out.tombstones[to] = left; else delete out.tombstones[to];
          }
          out.days[to] = (Array.isArray(out.days[to]) && out.days[to].length)
            ? out.days[to].concat(moved)
            : moved;
        }
        out.meta[to] = writeAt;
      } else if (!keepDest && orig.days[to]) {
        if (Array.isArray(orig.days[to]) && orig.days[to].length) {
          out.tombstones[to] = mergeTombList(out.tombstones[to], orig.days[to], writeAt);
        }
        out.days[to] = []; out.clears[to] = writeAt; out.meta[to] = writeAt;
      }
      // Workout
      const buildReplacedWkTm = stamp => {
        const ow = orig.workouts[to];
        const tm = Object.assign({}, (ow && ow._tombstones) || {});
        if (ow) {
          (ow.exercises || []).forEach(ex => {
            const eid = ex && (ex._id || ex.id);
            if (eid) tm[eid] = stamp;
            (ex && ex.sets || []).forEach(st => { if (st && st._id) tm[st._id] = stamp; });
          });
        }
        return tm;
      };
      if (orig.workouts[from] && Array.isArray(orig.workouts[from].exercises) && orig.workouts[from].exercises.length) {
        const mw = clone(orig.workouts[from]);
        mw.date = to;
        mw._id = 'workout_' + to;
        if (mw.startedAt) mw.startedAt = shiftIsoDate(mw.startedAt, delta);
        if (mw.endedAt) mw.endedAt = shiftIsoDate(mw.endedAt, delta);
        mw.updatedAt = writeAt;
        const incomingTm = keepDest ? {} : buildReplacedWkTm(clearAt);
        (mw.exercises || []).forEach(ex => {
          if (!ex) return;
          ex.updatedAt = writeAt;
          if (ex.loggedAt) ex.loggedAt = shiftIsoDate(ex.loggedAt, delta);
          const eid = ex._id || ex.id;
          if (eid) delete incomingTm[eid];
          (ex.sets || []).forEach(st => {
            if (!st) return;
            st.updatedAt = writeAt;
            if (st.loggedAt) st.loggedAt = shiftIsoDate(st.loggedAt, delta);
            if (st._id) delete incomingTm[st._id];
          });
        });
        mw._tombstones = incomingTm;
        out.workouts[to] = (keepDest && out.workouts[to] && Array.isArray(out.workouts[to].exercises) && out.workouts[to].exercises.length)
          ? mergeWorkoutDay(out.workouts[to], mw, out.wkMeta[to] || '', writeAt)
          : mw;
        out.wkMeta[to] = writeAt;
      } else if (!keepDest && orig.workouts[to]) {
        out.workouts[to] = { date: to, _id: 'workout_' + to, exercises: [], _tombstones: buildReplacedWkTm(writeAt), updatedAt: writeAt };
        out.wkMeta[to] = writeAt;
      }
      // Weight
      if (+(orig.weights[from]) > 0) {
        out.weights[to] = orig.weights[from];
        out.wMeta[to] = writeAt;
      } else if (!keepDest && orig.weights[to] != null) {
        out.weights[to] = null; out.wMeta[to] = writeAt;
      }
      // Measures
      if (orig.measures[from] && typeof orig.measures[from] === 'object' && Object.keys(orig.measures[from]).length) {
        out.measures[to] = (keepDest && out.measures[to] && typeof out.measures[to] === 'object')
          ? Object.assign({}, out.measures[to], orig.measures[from])
          : clone(orig.measures[from]);
        out.mMeta[to] = writeAt;
      } else if (!keepDest && orig.measures[to] && Object.keys(orig.measures[to]).length) {
        out.measures[to] = {}; out.mMeta[to] = writeAt;
      }
      // SuppLog
      if (Array.isArray(orig.suppLog[from]) && orig.suppLog[from].length) {
        out.suppLog[to] = (keepDest && Array.isArray(out.suppLog[to]) && out.suppLog[to].length)
          ? Array.from(new Set(out.suppLog[to].concat(orig.suppLog[from])))
          : orig.suppLog[from].slice();
        out.sMeta[to] = writeAt;
      } else if (!keepDest && Array.isArray(orig.suppLog[to]) && orig.suppLog[to].length) {
        out.suppLog[to] = []; out.sMeta[to] = writeAt;
      }
      // Nudges
      if (orig.nudges[from] != null) {
        out.nudges[to] = clone(orig.nudges[from]);
        out.nMeta[to] = writeAt;
      } else if (!keepDest && orig.nudges[to] != null) {
        out.nudges[to] = null; out.nMeta[to] = writeAt;
      }
    });
    return out;
  }

  return {
    addDaysISO, daysBetween, storageLevel, mergeCatalogBackup, canCloseDay, dayHasUserData, dayRecordCounts, detectDateShift, buildShiftPlan, buildCompactPlan, applyDateShift,
    nutrientsFrom, resolvePTarget, capGrams, computeEntry, mineRepeats, mealUnits, rankMeals, topGramsFor, frequentFoods, parseQuickFoodSegment, parseLocalMeal, loadStep, weighInSummary, gaugeGeometry, gaugeFrac, gaugePoint, gaugeArc, gaugePaceTick, GAUGE_HEADROOM, groupMeals, mealRows, mealTimeLabel, shortFoodName, MEAL_GAP_MIN, macrosComplete,
    corridorDrift, DRIFT_MIN_DAYS, singularise,
    completeMacros, macroKcal, KCAL_PER_G,
    solveFridge, budgetCombos, scoreFood, rankFoods, defaultSelection, proteinFix, weightTrend, robustWeightTrend,
    FOOD_PINS, foodPin, pinMatches, applyPin,
    FOOD_ALIASES, foodAlias, aliasQuery, identityIssue, prepIssue, LOCAL_FOODS, localCandidates, LIFT_ABBR,
    fatEstimate, bmrMifflin, calibrateTDEE, corridorFromTDEE, mealPaceKcal, microStatus,
    energyBalance, balanceCheck, BALANCE_MIN_DAYS,
    projectGoal, requiredRate, projectionConfidence, PROJ_Z,
    navyBodyFat, bodyComposition, measureTrend,
    MEASURE_SITES, MEASURE_SITE_KEYS, ratioSeries, siteProgress,
    MEASURE_MIN_SPAN, MEASURE_MIN_N,
    freeSugarFraction, SUGAR_INTRINSIC, SUGAR_FREE,
    MICRO_REF, MICRO_KEYS, microRef, sumSuppMicros, microAverages, ELEMENTAL_FRACTION, elementalMg,
    supplementDue, supplementNextDue, supplementWindow, supplementStats, isoWeekdayMon,
    repairJson, median, linearTrend,
    e1RM, setLoad, weightAt, classifyExercise, sessionMetrics, exerciseTrend,
    exercisePerformance, sessionPerformance, frequencyConsistency, liftVsWeight,
    normalizeName, exerciseId, matchExercise, parseWorkoutLine, parseWorkout, SEED_EXERCISES,
    MUSCLE_GROUPS, MUSCLE_LABEL, EXERCISE_META, exerciseMeta, normalizeMuscles, cleanCategory, workingSetCount,
    weeklyVolumeByMuscle, muscleFrequency, muscleProgress, volumeDrift, fatigueIndex, loadJumpCheck, setCountCheck,
    intakeStats, tdeeConfidence, tdeeReadout, dataTrust, deloadRatio,
    LIFT_REP_CAP, LIFT_MIN_SESSIONS, LIFT_FLAT_PCT, LIFT_RIR_DRIFT, LIFT_WINDOW_DAYS,
    LIFT_SE_HIGH, LIFT_SE_MED,
    liftWindowOpen, hhmmMinutes, isTrainingSplit, LIFT_OPEN_LEAD_MIN, LIFT_OPEN_TAIL_MIN,
    KCAL_PER_KG_FAT, mergeSyncStates, mergeRecordStates, mergeWorkoutStates, normalizeWorkoutDay,
    normalizeDishComponents, ternary, swUpdateAction
  };
});
