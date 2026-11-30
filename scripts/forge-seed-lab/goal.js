// Goal search: walk the future forges from the recovered seed and find, for each wanted slot, the forges whose
// item fits. Selling or keeping items does not move the sequence: the game adds 1 to ForgeSeed for every
// forged item (ForgeAction.Execute), whatever happens to the item afterwards.
//
// goal = { ageSpan, priority: 'age'|'soonest', limit, perSlot,
//          slots: [{ type, weapon: 'any'|'ranged'|'melee', allowed: [k], required: [k], perfection, perfectionBy: {k: p} }] }
// ageSpan: 1 = only the highest age this forge level can drop, 2 = the top two ages, ..., 0 = any age.
// perfection (0 to 99, perfectionBy per substat overrides it): the lowest perfection each substat may have, as the app
// counts it (getStatPerfection: the value over the stat's upper range).
// An item fits a slot when it has its full substat count, every substat is in `allowed`, every stat in
// `required` is present, and each substat reaches the perfection. For weapons only the variants of the wanted
// kind count; a forge whose possible variants (hidden item rotation) mix kinds is "possible", not certain.
/** Perfection as the app shows it (getStatPerfection): the value over the stat's upper range, in %. */
function goalPerfection(s) { return s.percent / PRED_CONFIG.statRanges[s.k].upper; }
function goalVariantFits(stats, slot, age) {
 if (stats.length !== PRED_CONFIG.statCounts[age]) return false;
 const allowed = new Set(slot.allowed), have = new Set(stats.map(s => s.k));
 if (!stats.every(s => allowed.has(s.k))) return false;
 if (!slot.required.every(k => have.has(k))) return false;
 return stats.every(s => goalPerfection(s) + 1e-9 >= (slot.perfectionBy[s.k] ?? slot.perfection));
}
function goalRowFit(row, slot) {
 if (row.type !== slot.type) return null;
 const kindOf = v => row.type === 5 ? PRED_CONFIG.weapons[row.age + ':' + v.idx] : null;
 const wantKind = v => slot.weapon === 'any' || row.type !== 5 || kindOf(v) === (slot.weapon === 'ranged');
 const fitting = row.variants.filter(v => wantKind(v) && goalVariantFits(v.stats, slot, row.age));
 if (!fitting.length) return null;
 return { certain: fitting.length === row.variants.length, variants: fitting, others: row.variants.length - fitting.length };
}
/** Highest age the forecast forge level can drop (its probability row, futureLevel(job) as used by drawVisible). */
function goalTopAge(job) {
 const row = PRED_CONFIG.probabilities[futureLevel(job)];
 let top = 0;
 for (let a = 0; a < AGES.length; a++) if ((row['Age' + a] ?? 0) > 0 && (PRED_CONFIG.ageUnlockAscension?.[a] ?? 0) <= activeModel.ascension) top = a;
 return top;
}
async function scanGoal(data) {
 const goal = data.goal, started = performance.now();
 if (!goal || !Array.isArray(goal.slots) || !goal.slots.length) throw Error('Choose at least one slot.');
 const slots = goal.slots.map(s => ({ type: integer(Number(s.type), 0, 7, 'Slot'), weapon: ['ranged', 'melee'].includes(s.weapon) ? s.weapon : 'any', allowed: (s.allowed ?? []).map(Number), required: (s.required ?? []).map(Number), perfection: Math.min(99, Math.max(0, Number(s.perfection) || 0)), perfectionBy: Object.fromEntries(Object.entries(s.perfectionBy ?? {}).filter(([, v]) => v !== '' && v != null && Number.isFinite(Number(v))).map(([k, v]) => [Number(k), Math.min(99, Math.max(0, Number(v)))])) }));
 for (const s of slots) if (!s.allowed.length) throw Error('Choose the substats you want on ' + ['Helmet','Armour','Gloves','Necklace','Ring','Weapon','Shoes','Belt'][s.type] + '.');
 const limit = integer(Number(goal.limit ?? 1000000), 1, 10000000, 'Forges to search'), perSlot = integer(Number(goal.perSlot ?? 3), 1, 20, 'Options per slot');
 const span = integer(Number(goal.ageSpan ?? 0), 0, AGES.length, 'Ages'), topAge = goalTopAge(data.job), minAge = span ? Math.max(0, topAge - span + 1) : 0;
 const priority = goal.priority === 'soonest' ? 'soonest' : 'age';
 const seq = futureSequence(data.startSeed, data.job, limit);
 // Per slot and age: the first perSlot matches, plus the first certain one if none of those is certain.
 const byAge = slots.map(() => ({})), certainAt = slots.map(() => ({}));
 let scanned = 0, last = started;
 // The chosen step: a certain match by priority; without any, the best "possible" one (flagged by certain: false).
 const pick = i => {
  const choose = table => {
   const ages = Object.keys(table).map(Number);
   if (!ages.length) return null;
   const age = priority === 'age' ? Math.max(...ages) : ages.reduce((best, a) => table[a].roll < table[best].roll ? a : best);
   return table[age];
  };
  return choose(certainAt[i]) ?? choose(Object.fromEntries(Object.entries(byAge[i]).map(([a, l]) => [a, l[0]])));
 };
 // Done for a slot: with age priority once the top accepted age has a certain match; otherwise at the first certain match.
 const settled = i => priority === 'age' ? certainAt[i][topAge] != null && (byAge[i][topAge]?.length ?? 0) >= perSlot : Object.keys(certainAt[i]).length > 0 && Object.values(byAge[i]).some(l => l.length >= perSlot);
 const snapshot = kind => ({ kind, scanned, limit, topAge, minAge, priority, elapsed: performance.now() - started, currentSeed: seq.currentSeed,
  slots: slots.map((s, i) => ({ type: s.type, weapon: s.weapon, pick: pick(i), byAge: byAge[i] })) });
 while (scanned < limit) {
  const row = seq.next(); if (!row) break; scanned++;
  if (row.age >= minAge) for (let i = 0; i < slots.length; i++) {
   const fit = goalRowFit(row, slots[i]); if (!fit) continue;
   const list = byAge[i][row.age] ??= [], hadCertain = certainAt[i][row.age] != null;
   const match = { roll: row.roll, forgesBefore: row.forgesBefore, age: row.age, type: row.type, certain: fit.certain, others: fit.others, variants: fit.variants };
   if (list.length < perSlot || (!hadCertain && fit.certain)) list.push(match);
   if (fit.certain && !hadCertain) certainAt[i][row.age] = match;
  }
  if (slots.every((_, i) => settled(i))) break;
  if (scanned % 2048 === 0) { if (performance.now() - last > 200) { postMessage(snapshot('goal-progress')); last = performance.now(); } await new Promise(r => setTimeout(r, 0)); }
 }
 return snapshot('goal-done');
}

// Build by substat counts: goal.counts = {k: n} says how many items must carry substat k (one per item at most),
// and the counts fill every substat place of the chosen slots (statCount per item x slots). The scan keeps, per slot and
// per substat pair, the best forge (priority 'age': highest accepted age, then earliest; 'soonest': earliest), then a
// search picks one pair per slot so every count is met exactly, with the highest ages and the fewest forges.
async function scanCounts(data) {
 const goal = data.goal, started = performance.now();
 const types = [...new Set((goal.slots ?? []).map(s => integer(Number(s.type), 0, 7, 'Slot')))];
 if (!types.length) throw Error('Choose at least one slot.');
 const counts = Object.fromEntries(Object.entries(goal.counts ?? {}).map(([k, n]) => [Number(k), Number(n)]).filter(([, n]) => n > 0));
 const keys = Object.keys(counts).map(Number), weapon = ['ranged', 'melee'].includes(goal.weapon) ? goal.weapon : 'any';
 const perfection = Math.min(99, Math.max(0, Number(goal.perfection) || 0)), perfectionBy = Object.fromEntries(Object.entries(goal.perfectionBy ?? {}).map(([k, v]) => [Number(k), Math.min(99, Math.max(0, Number(v)))]));
 const limit = integer(Number(goal.limit ?? 1000000), 1, 10000000, 'Forges to search');
 const span = integer(Number(goal.ageSpan ?? 0), 0, AGES.length, 'Ages'), topAge = goalTopAge(data.job), minAge = span ? Math.max(0, topAge - span + 1) : 0;
 const priority = goal.priority === 'soonest' ? 'soonest' : 'age', per = PRED_CONFIG.statCounts[topAge];
 const total = keys.reduce((n, k) => n + counts[k], 0);
 if (total !== per * types.length) throw Error(`Place exactly ${per * types.length} substats (${per} per item); now ${total}.`);
 if (keys.some(k => counts[k] > types.length)) throw Error('A substat can be on each item only once.');
 const better = (a, b) => !b || (a.certain !== b.certain ? a.certain : priority === 'age' && a.age !== b.age ? a.age > b.age : a.roll < b.roll);
 const best = Object.fromEntries(types.map(t => [t, {}])), slotOf = { type: 0, weapon, allowed: keys, required: [], perfection, perfectionBy };
 const seq = futureSequence(data.startSeed, data.job, limit);
 let scanned = 0, last = started;
 const snapshot = (kind, extra = {}) => ({ kind, mode: 'counts', scanned, limit, topAge, minAge, priority, elapsed: performance.now() - started, currentSeed: seq.currentSeed, ...extra });
 while (scanned < limit) {
  const row = seq.next(); if (!row) break; scanned++;
  if (row.age < minAge || !best[row.type]) continue;
  const fit = goalRowFit(row, { ...slotOf, type: row.type }); if (!fit) continue;
  // Fitting variants can roll different pairs (ranged and melee weapons): one candidate per pair.
  const byPair = new Map();
  for (const v of fit.variants) { const pair = v.stats.map(s => s.k).sort((a, b) => a - b).join(','); if (!byPair.has(pair)) byPair.set(pair, []); byPair.get(pair).push(v); }
  for (const [pair, variants] of byPair) {
   const cand = { roll: row.roll, forgesBefore: row.forgesBefore, age: row.age, type: row.type, certain: variants.length === row.variants.length, others: row.variants.length - variants.length, variants };
   if (better(cand, best[row.type][pair])) best[row.type][pair] = cand;
  }
  if (scanned % 2048 === 0) { if (performance.now() - last > 200) { postMessage(snapshot('goal-progress')); last = performance.now(); } await new Promise(r => setTimeout(r, 0)); }
 }
 // Start from your gear (goal.owned: {type: {age, idx, name, stats}}): an item you wear is a candidate at forge 0 for
 // its own pair. It counts when it fits like a forged one (full substat count, allowed substats, perfection, weapon
 // kind) and its age is among the accepted ages. Keeping it costs no forge, so it wins over forged items of that pair.
 const kept = {};
 for (const t of types) {
  const own = goal.owned?.[t]; if (!own) continue;
  const age = Number(own.age), stats = (own.stats ?? []).map(x => ({ k: Number(x.k), percent: Math.abs(Number(x.percent)) }));
  if (!(age >= minAge) || stats.length !== per || !stats.every(x => Number.isFinite(x.percent))) continue;
  if (t === 5 && weapon !== 'any' && PRED_CONFIG.weapons[age + ':' + own.idx] !== (weapon === 'ranged')) continue;
  if (!goalVariantFits(stats, { ...slotOf, type: t }, age)) continue;
  const pair = stats.map(x => x.k).sort((a, b) => a - b).join(',');
  kept[t] = best[t][pair] = { keep: true, roll: 0, forgesBefore: 0, age, type: t, certain: true, others: 0, variants: [{ idx: own.idx, name: own.name, stats }] };
 }
 // Choose one pair per slot: counts met exactly; best = most certain, then highest ages (age priority), then fewest forges.
 const order = [...types].sort((a, b) => Object.keys(best[a]).length - Object.keys(best[b]).length);
 const left = { ...counts }, chosen = {}; let winner = null, steps = 0;
 const score = picks => { const list = Object.values(picks); return [list.filter(c => !c.certain).length, priority === 'age' ? list.reduce((n, c) => n + (c.keep ? 0 : topAge - c.age), 0) : 0, Math.max(...list.map(c => c.roll)), list.reduce((n, c) => n + c.roll, 0)]; };
 const less = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };
 (function dfs(i) {
  if (++steps > 2000000) return;
  if (i === order.length) { const s = score(chosen); if (!winner || less(s, winner.score)) winner = { score: s, picks: { ...chosen } }; return; }
  const t = order[i], remaining = order.length - i;
  for (const [pair, cand] of Object.entries(best[t])) {
   const ks = pair.split(',').map(Number);
   if (ks.some(k => !(left[k] > 0))) continue;
   if (winner && priority === 'soonest' && cand.roll > winner.score[2]) continue;
   ks.forEach(k => left[k]--);
   if (keys.every(k => left[k] <= remaining - 1)) { chosen[t] = cand; dfs(i + 1); delete chosen[t]; }
   ks.forEach(k => left[k]++);
  }
 })(0);
 const slots = types.map(t => ({ type: t, weapon: t === 5 ? weapon : 'any', pick: winner?.picks[t] ?? null, byAge: {} }));
 return snapshot('goal-done', { slots, found: !!winner, owned: Object.keys(kept).map(Number), options: Object.fromEntries(types.map(t => [t, Object.keys(best[t]).length])) });
}

/**
 * Improve your gear: for each wanted slot, the future forges that could beat the item you wear. A forge stays a
 * candidate unless an earlier kept forge of the same slot, age and item (idx: base stats are not assumed equal across
 * items) has the same substats, each at least as high (that earlier one is as good and comes sooner). The page scores the candidates with the stat engine.
 * data.goal = { slots: [type], ageSpan, limit }
 */
async function scanImprove(data) {
 const goal = data.goal, started = performance.now();
 const types = new Set((goal.slots ?? []).map(t => integer(Number(t), 0, 7, 'Slot')));
 if (!types.size) throw Error('Choose at least one slot.');
 const limit = integer(Number(goal.limit ?? 1000000), 1, 10000000, 'Forges to search');
 const span = integer(Number(goal.ageSpan ?? 0), 0, AGES.length, 'Ages'), topAge = goalTopAge(data.job), minAge = span ? Math.max(0, topAge - span + 1) : 0;
 const kept = {}, candidates = [], seq = futureSequence(data.startSeed, data.job, limit);
 const keyOf = stats => stats.map(s => s.k).sort((a, b) => a - b).join(',');
 const dominated = (t, age, v) => (kept[t + ':' + age + ':' + v.idx + ':' + keyOf(v.stats)] ?? []).some(o => v.stats.every(s => o.some(x => x.k === s.k && x.percent >= s.percent - 1e-9)));
 let scanned = 0, last = started;
 const snapshot = (kind, extra = {}) => ({ kind, mode: 'improve', scanned, limit, topAge, minAge, elapsed: performance.now() - started, currentSeed: seq.currentSeed, ...extra });
 while (scanned < limit) {
  const row = seq.next(); if (!row) break; scanned++;
  if (row.age < minAge || !types.has(row.type) || !row.variants.length) continue;
  if (row.variants.every(v => dominated(row.type, row.age, v))) continue;
  for (const v of row.variants) { const key = row.type + ':' + row.age + ':' + v.idx + ':' + keyOf(v.stats); (kept[key] ??= []).push(v.stats); }
  candidates.push({ roll: row.roll, age: row.age, type: row.type, variants: row.variants });
  if (scanned % 2048 === 0) { if (performance.now() - last > 200) { postMessage(snapshot('goal-progress', { found: candidates.length })); last = performance.now(); } await new Promise(r => setTimeout(r, 0)); }
 }
 return snapshot('improve-done', { candidates });
}
