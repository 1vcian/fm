// Pets (binary 2.12.1). EggSummonFinalizedAction.Execute: per egg, RandomPCG.CreateFromSeed(SummonModel.Seed); a paid egg
// first rolls the free summon (StatHelper.RollStat -> RollFromCustomStats, one NextFixedD6), then RollRarity (one NextF64
// against the level's cumulative chances); CreateEggModel(rarity, SummonModel.Seed) stores that same seed in the egg
// (RandomSeed); IncrementSummonCount adds 1 to the seed. Free eggs are appended after the paid ones and skip the free roll.
// PetEggHatchFinalizedAction.Execute: RandomPCG.CreateFromSeed(egg.RandomSeed), then PetExtensions.CreatePet:
// RandomPCG.Choice(IList) over the PetLibrary ids of the egg's rarity (config order): one NextInt(count), so one draw
// whatever the list length (Choice<object> RVA 0x4B45B84, NextInt RVA 0x775AD88), then NextGuid (two NextULong, 4 draws), then
// GenerateSecondaryStats(count) with no excluded types. count = SecondaryStatPetUnlockLibrary[rarity].NumberOfSecondStats,
// or the library's last entry once PetsAscensionLevel >= 1.
//
// Mounts (binary 2.12.1). MountSummonFinalizedAction.Execute: the same summon loop and seed, but the mount is rolled on the
// summon's own generator: [free summon roll, paid mounts only], RollRarity, then MountExtensions.CreateMount: Choice over
// the MountLibrary keys of that rarity (config order), NextGuid, GenerateSecondaryStats(count). CreateMount reads the count
// from SecondaryStatPetUnlockLibrary too (GameConfig + 0x170), the last entry once MountsAscensionLevel >= 1.
// So the draws of a mount start 2 later (paid) or 1 later (free extra mount) than a hatched pet's: unitPrefix.
//
// Skills (binary 2.12.1). SkillSummonFinalizedAction.Execute (RVA 0x7CF21EC): the same summon loop and seed. Per skill,
// RandomPCG.CreateFromSeed(SummonModel.Seed); a paid skill first rolls the free summon (RollFromCustomStats), then
// RollRarity on the level's chances (the same SummonLevelConfig.RollRarity as eggs and mounts), then
// RandomPCG.Choice<Int32Enum> (RVA 0x4B456D8) over the SkillLibrary keys of that rarity (config order): a reservoir pick,
// NextInt(k) for k = 1..n, keeping the k-th key when it gives 0. Then IncrementSummonCount, as eggs and mounts.
// A skill has no substats: only its rarity and which skill it is tell seeds apart.
//
// cfg (built by the page from the configs) = { kind: 'pet' | 'mount', rarities: [name], lists: [[petId...] per rarity, PetLibrary order],
//   counts: [NumberOfSecondStats per rarity], ascended: collection ascension >= 1, levels: [[chance per rarity] per summon level],
//   required: [SummonsRequired per summon level] }
function petCount(cfg, rarity) { return cfg.ascended ? cfg.counts[cfg.counts.length - 1] : cfg.counts[rarity]; }
function petStats(r, count) {
 let choices = PRED_CONFIG.rollable.slice(); const stats = [];
 for (let n = 0; n < count && choices.length; n++) {
  const k = choices[r.int(choices.length)], v = r.uint() / 4294967296, range = PRED_CONFIG.statRanges[k];
  stats.push({ k, v, percent: 100 * (range.lower + v * (range.upper - range.lower)) });
  choices = choices.filter(t => t !== k && !(k === 7 && t === 8) && !(k === 8 && t === 7));
 }
 return stats;
}
/** Draws before the Choice: none for a hatch; free roll (paid only) and rarity for a mount. */
function unitPrefix(cfg, free) { return cfg.kind === 'mount' || cfg.kind === 'skill' ? (free ? 1 : 2) : 0; }
/** The pet an egg of this rarity hatches into when its RandomSeed is `seed`, or the mount summoned with `seed`. */
function petHatch(seed, cfg, rarity, prefix = 0) {
 const r = new NativePCG(seed);
 for (let i = 0; i < prefix; i++) r.uint();
 if (cfg.kind === 'skill') return { rarity, id: r.reservoir(cfg.lists[rarity]), stats: [] };
 const list = cfg.lists[rarity], id = list[r.int(list.length)];
 for (let i = 0; i < 4; i++) r.uint();
 return { rarity, id, stats: petStats(r, petCount(cfg, rarity)) };
}
/** The rarity an egg summoned with this seed gets: paid eggs draw the free summon first. */
function eggRarity(seed, cfg, level, paid) {
 const r = new NativePCG(seed); if (paid) r.uint();
 const raw = r.uint(), row = cfg.levels[level]; let total = 0;
 for (let a = 0; a < row.length; a++) { total += Math.round(row[a] * 4294967296); if (raw < total) return a; }
 return 0;
}
function petConfig(cfg) {
 if (!cfg || !Array.isArray(cfg.lists) || !cfg.lists.length || cfg.lists.length !== cfg.counts?.length || !cfg.levels?.length) throw Error('Pet tables are missing.');
 return cfg;
}
// eggs = [{ rarity, hatched, id?, stats: [{k, percent}] }] in summon order: egg i used seed start + i.
function preparePetEggs(eggs, cfg) {
 if (!Array.isArray(eggs) || eggs.length > 200) throw Error('Enter up to 200 eggs.');
 return eggs.map((e, i) => {
  try {
   if (e.skip) return { skip: true };
   if (!cfg.lists[Number(e.rarity)]?.length) throw Error('No pets of this rarity.');
   const rarity = integer(Number(e.rarity), 0, cfg.lists.length - 1, 'Rarity');
   if (!e.hatched) return { rarity, hatched: false };
   const out = { rarity, hatched: true, prefix: unitPrefix(cfg, !!e.free), stats: [] };
   if (e.id !== '' && e.id != null) { out.id = cfg.kind === 'skill' ? String(e.id) : Number(e.id); if (!cfg.lists[rarity].includes(out.id)) throw Error('This ' + unitWord(cfg) + ' is not of that rarity.'); }
   if (cfg.kind === 'skill') return out;
   for (const s of e.stats ?? []) {
    if (s.k === '' || s.k == null || String(s.percent ?? '').trim() === '') continue;
    const k = Number(s.k); if (!PRED_CONFIG.rollable.includes(k)) throw Error('Unknown substat.');
    out.stats.push({ k, ...percentInterval(String(s.percent).replace(',', '.')) });
   }
   if (new Set(out.stats.map(s => s.k)).size !== out.stats.length) throw Error('The same substat twice.');
   if (out.stats.some(s => s.k === 7) && out.stats.some(s => s.k === 8)) throw Error('Melee Damage and Ranged Damage cannot roll together.');
   if (out.stats.length > petCount(cfg, rarity)) throw Error('Too many substats for this pet.');
   return out;
  } catch (err) { throw Error('Egg #' + (i + 1) + ': ' + err.message); }
 });
}
function unitWord(cfg) { return cfg.kind === 'mount' || cfg.kind === 'skill' ? cfg.kind : 'pet'; }
/** The level index of each unit from a start level and progress: every unit adds 1 progress (IncrementSummonCount). */
function levelsFrom(cfg, level, progress, n) {
 const out = new Int32Array(n); let l = level, pr = progress;
 for (let i = 0; i < n; i++) { out[i] = l; pr++; const need = cfg.required?.[l + 1]; if (l + 1 < cfg.levels.length && need && pr >= need) { pr -= need; l++; } }
 return out;
}
function rarityIntervals(row, rarity) {
 let total = 0, low = 0, high = -1;
 for (let a = 0; a < row.length; a++) { const before = total; total += Math.round(row[a] * Q); if (a === rarity) { low = before; high = total - 1; } }
 const v = []; if (low <= high) v.push([low, Math.min(Q - 1, high)]); if (rarity === 0 && total < Q) v.push([total, Q - 1]); return v;
}
// Skills: the rarity draw is the main evidence (one 32-bit output per skill, against that level's chances), the reservoir
// pick adds NextInt(2..n). The anchor is the rarity draw of the paid skills (position 1) or of the free ones (position 0),
// whichever has more. Its top 37 state bits (the ones a PCG output depends on: 5 rotation bits and 32 xorshift bits) are
// searched bit by bit from the top, keeping a prefix only while every skill at that position can still give its rarity;
// the known bits of each output are checked against the rarity interval. The low 27 bits then go through recover()'s
// second phase with every other draw as a filter.
// eggs: prepared entries with lv (level index of each).
function skillPlan(eggs, cfg) {
 const known = eggs.map((o, i) => ({ o, i })).filter(({ o }) => !o.skip && o.hatched);
 if (!known.length) throw Error('Enter at least one skill.');
 const pos0 = o => o.prefix === 1 ? 0 : 1, ints = o => rarityIntervals(cfg.levels[o.lv], o.rarity), width = o => ints(o).reduce((s, [l, h]) => s + h - l + 1, 0);
 const byPos = new Map(); for (const k of known) { const p = pos0(k.o); if (!byPos.has(p)) byPos.set(p, []); byPos.get(p).push(k); }
 const [pa, group] = [...byPos.entries()].sort((a, b) => b[1].length - a[1].length || a[0] - b[0])[0];
 const ai = group.reduce((m, k) => width(k.o) < width(m.o) ? k : m, group[0]).i;
 const { a: K, b: O } = affineAt(pa), inverseK = inverseOdd(K);
 const anchor = { index: ai, intervals: ints(eggs[ai]), width: width(eggs[ai]) };
 const first = group.map(({ o, i }) => { const delta = K * BigInt(i - ai) & MASK64; return { i, hi: Number(delta >> 27n), low: Number(delta & ((1n << 27n) - 1n)), intervals: ints(o), width: width(o) }; }).sort((a, b) => a.width - b.width);
 const filters = []; const add = (pos, i, props) => { const { a, b } = affineAt(pos), m = a * inverseK & MASK64, constant = (b - m * O + a * BigInt(i - ai)) & MASK64; filters.push({ m, constant, ...props }); };
 for (const { o, i } of known) {
  const p = pos0(o), list = cfg.lists[o.rarity], n = list.length;
  if (p !== pa) add(p, i, { intervals: ints(o), weight: width(o) / Q });
  if (o.id == null) continue;
  const idx = list.indexOf(o.id); // NextInt(k) right after the rarity draw, k = 1..n: 0 at k = idx + 1, not 0 after it
  if (idx > 0) add(p + idx + 1, i, { mod: idx + 1, equal: true, weight: 1 / (idx + 1) });
  for (let k = idx + 2; k <= n; k++) add(p + k, i, { mod: k, equal: false, weight: (k - 1) / k });
 }
 filters.sort((a, b) => a.weight - b.weight);
 const cons = group.filter(({ o }) => width(o) < Q).map(({ o, i }) => ({ D: K * BigInt(i - ai) & MASK64, intervals: ints(o), w: width(o) })).sort((a, b) => a.w - b.w);
 if (!cons.length) throw Error('Not enough skills yet to pin down the seed. Add the next summoned skill: the search starts again by itself.');
 const hs = [];
 const ok = (t, X) => {
  if (t < 5) return true;
  const shift = BigInt(64 - t), maskT = (1n << BigInt(t)) - 1n;
  for (const c of cons) {
   let good = false;
   for (let carry = 0n; carry < 2n && !good; carry++) {
    const St = (X + (c.D >> shift) + carry) & maskT, r = Number(St >> BigInt(t - 5));
    const bit = k => Number((St >> BigInt(k - (64 - t))) & 1n);
    let M = 0, V = 0;
    for (let j = 0; j < 32; j++) {
     const k1 = 27 + j, k2 = 45 + j;
     if (k1 < 64 - t || (k2 <= 63 && k2 < 64 - t)) continue;
     const xs = bit(k1) ^ (k2 <= 63 ? bit(k2) : 0);
     // The game rotates with an add (binary: add w10, w10, w12): at r = 0 the output is 2x, bit 0 clear.
     if (r === 0) { if (j === 31) continue; M |= 1 << (j + 1); if (xs) V |= 1 << (j + 1); continue; }
     const q = (j - r + 32) % 32; M |= 1 << q; if (xs) V |= 1 << q;
    }
    if (r === 0) M |= 1;
    if (fitsMasked(c.intervals, M >>> 0, V >>> 0)) good = true;
   }
   if (!good) return false;
  }
  return true;
 };
 (function dfs(t, X) {
  if (t === 37) { hs.push(Number(X)); if (hs.length > 4000000) throw Error('Not enough skills yet to pin down the seed. Add the next summoned skill: the search starts again by itself.'); return; }
  for (const b of [0n, 1n]) { const Y = (X << 1n) | b; if (ok(t + 1, Y)) dfs(t + 1, Y); }
 })(0, 0n);
 return { anchor, K, O, inverseK, first, filters, hs };
}
/** Smallest v >= lo with (v & M) == V, or -1. */
function minFit(lo, M, V) {
 if (((lo & M) >>> 0) === V) return lo;
 let hc = -1; for (let b = 31; b >= 0; b--) if (((M >>> b) & 1) && ((lo >>> b) & 1) !== ((V >>> b) & 1)) { hc = b; break; }
 for (let b = hc; b < 32; b++) {
  const m = (M >>> b) & 1; if ((lo >>> b) & 1) continue; if (m && !((V >>> b) & 1)) continue; if (b === hc && !(m && ((V >>> b) & 1))) continue;
  const above = b === 31 ? 0 : (lo >>> (b + 1)) << (b + 1), below = b === 0 ? 0 : (V & ((1 << b) - 1));
  return (above | (1 << b) | below) >>> 0;
 }
 return -1;
}
function fitsMasked(intervals, M, V) { for (const [lo, hi] of intervals) { const v = minFit(lo, M, V); if (v >= 0 && v <= hi) return true; } return false; }
function petComplete(e, cfg) { return !e.skip && e.hatched && e.stats.length > 0 && e.stats.length === petCount(cfg, e.rarity); }
function petPlan(eggs, cfg) {
 // Each complete pet gives one value draw per substat, at n+5 and n+7 (n = draws before the Choice, plus the Choice's one).
 // The anchor position is the one most of those draws share: they all check each hypothesis at once (plan.first).
 const entries = [];
 eggs.forEach((o, i) => { if (!petComplete(o, cfg)) return; const n = o.prefix + 1, intervals = o.stats.map(numericIntervals), width = intervals.reduce((s, [l, u]) => s + Math.max(0, u - l + 1), 0); for (let j = 0; j < o.stats.length; j++) entries.push({ i, pos: n + 5 + 2 * j, intervals, width }); });
 if (!entries.length) throw Error(cfg.kind === 'mount' ? 'Enter all the substats of at least one mount.' : 'Enter all the substats of at least one hatched pet.');
 const byPos = new Map(); for (const e of entries) { if (!byPos.has(e.pos)) byPos.set(e.pos, []); byPos.get(e.pos).push(e); }
 const group = [...byPos.values()].sort((a, b) => b.length - a.length || Math.min(...a.map(e => e.width)) - Math.min(...b.map(e => e.width)))[0];
 const pa = group[0].pos, a0 = group.reduce((m, e) => e.width < m.width ? e : m), anchor = { index: a0.i, intervals: a0.intervals, width: a0.width };
 const { a: K, b: O } = affineAt(pa), inverseK = inverseOdd(K);
 const first = group.map(e => { const delta = K * BigInt(e.i - anchor.index) & MASK64; return { i: e.i, hi: Number(delta >> 27n), low: Number(delta & ((1n << 27n) - 1n)), intervals: e.intervals, width: e.width }; }).sort((a, b) => a.width - b.width);
 const filters = []; function add(pos, i, props) { const { a, b } = affineAt(pos), m = a * inverseK & MASK64, constant = (b - m * O + a * BigInt(i - anchor.index)) & MASK64; filters.push({ m, constant, ...props }); }
 for (const e of entries) if (e.pos !== pa) add(e.pos, e.i, { intervals: e.intervals, weight: e.width / Q });
 const R = PRED_CONFIG.rollable.length;
 eggs.forEach((o, i) => {
  if (o.skip || !o.hatched) return;
  const n = 1, p = o.prefix, count = cfg.lists[o.rarity].length;
  if (o.id != null && count > 1) add(p, i, { mod: count, set: [cfg.lists[o.rarity].indexOf(o.id)], weight: 1 / count });
  if (petComplete(o, cfg)) { const set = o.stats.map(s => PRED_CONFIG.rollable.indexOf(s.k)); add(p + n + 4, i, { mod: R, set, weight: set.length / R }); }
 });
 filters.sort((a, b) => a.weight - b.weight);
 return { anchor, K, O, inverseK, first, filters };
}
function petMatches(seed, eggs, cfg) {
 for (let i = 0; i < eggs.length; i++) {
  const o = eggs[i]; if (o.skip || !o.hatched) continue;
  const s = BigInt.asUintN(64, seed + BigInt(i));
  if (cfg.kind === 'skill' && eggRarity(s, cfg, o.lv, o.prefix === 2) !== o.rarity) return false;
  const p = petHatch(s, cfg, o.rarity, o.prefix);
  if (o.id != null && p.id !== o.id) return false;
  if (!statsMatch(p.stats, o.stats)) return false;
 }
 return true;
}
// The next summons, exactly as the summon loop runs them (Mount/EggSummonFinalizedAction.Execute): every paid unit draws the
// free roll first, RollFromCustomStats(FreebieChance): RandomPCG.NextFixedD6 = FD6.FromF64(NextF64) = (uint * 1e6) >> 32,
// free when that is below the chance in FD6 (millionths); the free units come after the paid ones of the same summon, skip
// the free roll and never chain. Each unit rolls on the current level, then IncrementSummonCount: Count + 1, and leaving
// level L (0-based) needs levels[L + 1].SummonsRequired, the overflow kept (summonEngine.addSummonProgress).
// o = { level (0-based), progress, chance (fraction), batch, ahead }
function summonForecast(startSeed, cfg, o) {
 let seed = BigInt(startSeed), level = o.level, progress = o.progress, batch = 0;
 const chance = Math.round(o.chance * 1e6), rows = [];
 const unit = free => {
  const rarity = eggRarity(seed, cfg, level, !free);
  rows.push({ n: rows.length + 1, seed: String(seed), batch, free, level: level + 1, ...petHatch(seed, cfg, rarity, unitPrefix(cfg, free)) });
  seed = BigInt.asUintN(64, seed + 1n); progress++;
  const need = cfg.required?.[level + 1];
  if (level + 1 < cfg.levels.length && need && progress >= need) { progress -= need; level++; }
 };
 while (rows.length < o.ahead) {
  batch++; let extra = 0; const size = o.plan?.[batch - 1] ?? o.batch;
  for (let i = 0; i < size && rows.length < o.ahead; i++) { const r = new NativePCG(seed); if (Math.floor(r.uint() * 1000000 / 4294967296) < chance) extra++; unit(false); }
  for (let i = 0; i < extra && rows.length < o.ahead; i++) unit(true);
 }
 return rows;
}
function forecastOptions(data, cfg) {
 return {
  level: integer(Number(data.level), 0, cfg.levels.length - 1, 'Summon level'),
  progress: integer(Number(data.progress ?? 0), 0, 1e9, 'Summon progress'),
  chance: Math.min(1, Math.max(0, Number(data.chance) || 0)),
  batch: integer(Number(data.batch ?? 1), 1, 1000, 'Summon size'),
  ahead: integer(Number(data.ahead ?? 60), 1, 100000, 'Units ahead'),
  plan: Array.isArray(data.plan) ? data.plan.map(n => integer(Number(n), 1, 1000, 'Summon size')) : undefined,
 };
}
/** Every entered unit (the pet inside each egg not hatched yet), then the next summons from the current state. */
function petTimeline(start, eggs, cfg, o) {
 const s = BigInt(start), seedAt = i => BigInt.asUintN(64, s + BigInt(i));
 const entered = eggs.map((e, i) => e.skip ? { egg: i + 1, skip: true } : { egg: i + 1, seed: String(seedAt(i)), hatched: e.hatched, free: e.prefix === 1, ...petHatch(seedAt(i), cfg, e.rarity, e.prefix ?? 0) });
 return { nextSeed: String(seedAt(eggs.length)), entered, future: summonForecast(seedAt(eggs.length), cfg, o) };
}
/** Skills need the level of each entry: from the level and progress before #1 (startLevel, startProgress). */
function withLevels(eggs, cfg, level, progress) {
 if (cfg.kind !== 'skill') return eggs;
 const lv = levelsFrom(cfg, integer(Number(level), 0, cfg.levels.length - 1, 'Summon level'), integer(Number(progress ?? 0), 0, 1e9, 'Summon progress'), eggs.length);
 return eggs.map((o, i) => o.skip ? o : { ...o, lv: lv[i] });
}
async function recoverPets(data, emit) {
 const cfg = petConfig(data.pets), eggs = withLevels(preparePetEggs(data.eggs, cfg), cfg, data.startLevel, data.startProgress);
 if (eggs.some(o => o.hatched && o.stats.some(st => { const [lo, hi] = numericIntervals(st); return lo > hi; }))) return { kind: 'pets-done', complete: true, count: 0, seeds: [], reason: 'A substat is outside the range it can roll.' };
 const options = forecastOptions(data, cfg);
 const result = await recover({}, emit, {
  plan: cfg.kind === 'skill' ? skillPlan(eggs, cfg) : petPlan(eggs, cfg),
  matches: seed => petMatches(seed, eggs, cfg),
  next: () => ({}),
  more: cfg.kind === 'skill' ? 'Not enough skills yet to pin down the seed. Add the next summoned skill: the search starts again by itself.' : cfg.kind === 'mount' ? 'Not enough mounts yet to pin down the seed. Add the next summoned mount: the search starts again by itself.' : 'Not enough pets yet to pin down the seed. Add the next hatched pet: the search starts again by itself.',
 });
 const out = { ...result, kind: 'pets-done', projections: undefined };
 if (result.count === 1) out.timeline = petTimeline(result.seeds[0], eggs, cfg, options);
 return out;
}
function petForecast(data) {
 const cfg = petConfig(data.pets), eggs = withLevels(preparePetEggs(data.eggs, cfg), cfg, data.startLevel, data.startProgress), options = forecastOptions(data, cfg);
 if (!petMatches(BigInt(data.seed), eggs, cfg)) throw Error('The seed no longer matches the entered ' + unitWord(cfg) + 's.');
 return { kind: 'pets-forecast', timeline: petTimeline(data.seed, eggs, cfg, options) };
}

// Update seed: the units summoned since the saved position are unknown in number; the last few entered in summon order are
// searched forward from the saved next seed. The pet or mount of a seed and rarity does not depend on the level, so only
// the id and substats are checked; at least one entry needs all its substats.
function petLocate(data, emit) {
 const cfg = petConfig(data.pets), eggs = preparePetEggs(data.eggs, cfg);
 if (cfg.kind === 'skill') return skillLocate(data, eggs, cfg, emit);
 if (!eggs.some(o => petComplete(o, cfg))) throw Error(cfg.kind === 'mount' ? 'Enter all the substats of at least one mount.' : 'Enter all the substats of at least one hatched pet.');
 const from = BigInt(data.fromSeed), limit = integer(Number(data.limit), 1, 100000000, 'Summons to search'), found = [], t0 = Date.now();
 // The most telling entry first: a complete one rejects almost every position on its own.
 const order = eggs.map((o, i) => i).filter(i => !eggs[i].skip && eggs[i].hatched).sort((a, b) => Number(petComplete(eggs[b], cfg)) - Number(petComplete(eggs[a], cfg)));
 for (let d = 0; d < limit; d++) {
  let ok = true;
  for (const i of order) { const o = eggs[i], p = petHatch(BigInt.asUintN(64, from + BigInt(d + i)), cfg, o.rarity, o.prefix); if ((o.id != null && p.id !== o.id) || !statsMatch(p.stats, o.stats)) { ok = false; break; } }
  if (ok && found.push(d) >= 20) return { kind: 'pets-located', matches: found, scanned: d + 1, limit };
  if (emit && d % 50000 === 49999) emit({ kind: 'progress', progress: (d + 1) / limit, phase: 'Searching forward', elapsed: Date.now() - t0 });
 }
 return { kind: 'pets-located', matches: found, scanned: limit, limit };
}

// Skills: the level at the saved position (data.level, data.progress) moves on with every unit, so each place d checks
// every entered skill's rarity at its own level, and which skill it is.
function skillLocate(data, eggs, cfg, emit) {
 const order = eggs.map((o, i) => i).filter(i => !eggs[i].skip && eggs[i].hatched);
 if (!order.length) throw Error('Enter at least one skill.');
 const from = BigInt(data.fromSeed), limit = integer(Number(data.limit), 1, 100000000, 'Summons to search'), found = [], t0 = Date.now();
 // Level at each place: where it changes (at most once per level), then the same to the end.
 const start = integer(Number(data.level), 0, cfg.levels.length - 1, 'Summon level'), changes = [];
 { let l = start, pr = integer(Number(data.progress ?? 0), 0, 1e9, 'Summon progress'), n = 0; while (l + 1 < cfg.levels.length && cfg.required?.[l + 1]) { const need = cfg.required[l + 1], steps = Math.max(1, need - pr); n += steps; if (n > limit + eggs.length) break; pr = pr + steps - need; l++; changes.push([n, l]); } }
 const levelAt = n => { let l = start; for (const [at, lv] of changes) { if (n >= at) l = lv; else break; } return l; };
 for (let d = 0; d < limit; d++) {
  let ok = true;
  for (const i of order) {
   const o = eggs[i], s = BigInt.asUintN(64, from + BigInt(d + i));
   if (eggRarity(s, cfg, levelAt(d + i), o.prefix === 2) !== o.rarity) { ok = false; break; }
   if (o.id != null && petHatch(s, cfg, o.rarity, o.prefix).id !== o.id) { ok = false; break; }
  }
  if (ok && found.push(d) >= 20) return { kind: 'pets-located', matches: found, scanned: d + 1, limit };
  if (emit && d % 50000 === 49999) emit({ kind: 'progress', progress: (d + 1) / limit, phase: 'Searching forward', elapsed: Date.now() - t0 });
 }
 return { kind: 'pets-located', matches: found, scanned: limit, limit };
}

// Summon plans. Every unit adds 1 to the progress, paid or free, so the summon level at position p (units after the next
// seed) is the same on every path; only whether the seed at p is used as a paid unit or as a free extra depends on the
// summon sizes chosen before it. A summon of size b from position p: paid units p..p+b-1, each rolling the free summon,
// then one free extra per success at p+b onwards. The best sequence of sizes is found exactly by dynamic programming
// over (paid units bought, free extras received), which fixes the position.
// filter = { rarities: [index], ids: ['rarity:id'], stats: [{ k, min }] }: a unit matches every part that is set.
function unitMatches(u, f) {
 if (!f) return false;
 if (f.rarities?.length && !f.rarities.includes(u.rarity)) return false;
 if (f.ids?.length && !f.ids.includes(u.rarity + ':' + u.id)) return false;
 // Perfection (fraction): every substat at least that share of the most it can roll, as the page shows it.
 if (f.perfection > 0 && !u.stats.every(x => x.percent >= f.perfection * 100 * PRED_CONFIG.statRanges[x.k].upper - 1e-9)) return false;
 // Substats as the forge target counts them: up to the unit's substat count chosen, the unit has them all; more chosen,
 // every substat of the unit is among them (any combination).
 const ks = (f.stats ?? []).map(s => s.k);
 if (ks.length && (ks.length <= u.stats.length ? !ks.every(k => u.stats.some(t => t.k === k)) : !u.stats.every(t => ks.includes(t.k)))) return false;
 for (const s of f.stats ?? []) { const x = u.stats.find(t => t.k === s.k); if (s.min > 0 && (!x || x.percent < s.min)) return false; }
 return true;
}
function summonPlan(data) {
 const cfg = petConfig(data.pets), o = forecastOptions(data, cfg); let K = integer(Number(data.units), 1, 20000, 'Units to buy');
 const sizes = [...new Set((data.sizes ?? [1]).map(Number))].filter(n => Number.isInteger(n) && n > 0 && n <= K).sort((a, b) => b - a);
 if (!sizes.length) throw Error('No summon size fits this budget.');
 const filter = data.filter && (data.filter.rarities?.length || data.filter.ids?.length || data.filter.stats?.length || data.filter.perfection > 0) ? data.filter : null;
 if (data.objective === 'filter' && !filter) throw Error('Set a filter first.');
 const N = 2 * K, R = cfg.rarities.length, start = BigInt(data.seed), chance = Math.round(o.chance * 1e6);
 // must = { pos, free }: one unit the plan has to get, as it comes from its seed paid or as a free extra (the way to one
 // unit found it). Every seed before it is still used, paid or free; the plan picks which for the best score around it.
 const must = data.must && Number.isInteger(Number(data.must.pos)) ? { pos: Number(data.must.pos), free: !!data.must.free } : null;
 if (must && must.pos >= N) throw Error('That unit is further than this budget can reach.');
 // Prefix sums per position: F free rolls won (as a paid unit), CP/CF rarity counts as paid/free, MP/MF filter matches.
 const F = new Int32Array(N + 1), CP = Array.from({ length: R }, () => new Int32Array(N + 1)), CF = Array.from({ length: R }, () => new Int32Array(N + 1)), MP = new Int32Array(N + 1), MF = new Int32Array(N + 1);
 let level = o.level, progress = o.progress;
 for (let p = 0; p < N; p++) {
  const seed = BigInt.asUintN(64, start + BigInt(p)), free = Math.floor(new NativePCG(seed).uint() * 1000000 / 4294967296) < chance;
  const rp = eggRarity(seed, cfg, level, true), rf = eggRarity(seed, cfg, level, false);
  F[p + 1] = F[p] + (free ? 1 : 0);
  for (let r = 0; r < R; r++) { CP[r][p + 1] = CP[r][p] + (r === rp ? 1 : 0); CF[r][p + 1] = CF[r][p] + (r === rf ? 1 : 0); }
  MP[p + 1] = MP[p] + (filter && unitMatches(petHatch(seed, cfg, rp, unitPrefix(cfg, false)), filter) ? 1 : 0);
  MF[p + 1] = MF[p] + (filter && unitMatches(petHatch(seed, cfg, rf, unitPrefix(cfg, true)), filter) ? 1 : 0);
  progress++; const need = cfg.required?.[level + 1]; if (level + 1 < cfg.levels.length && need && progress >= need) { progress -= need; level++; }
 }
 // Score vector, compared left to right: [units, rarities best first, matches] and so on.
 const D = R + 2, order = data.objective === 'rarity' ? [...Array(R).keys()].map(i => 2 + i).concat([1, 0]) : data.objective === 'filter' ? [0, 1, ...[...Array(R).keys()].map(i => 2 + i)] : [1, ...[...Array(R).keys()].map(i => 2 + i), 0];
 const gain = (p, b, out) => {
  const ex = F[p + b] - F[p], q = p + b + ex; const raw = new Int32Array(D);
  raw[0] = MP[p + b] - MP[p] + MF[q] - MF[p + b]; raw[1] = b + ex;
  for (let r = 0; r < R; r++) raw[2 + (R - 1 - r)] = CP[r][p + b] - CP[r][p] + CF[r][q] - CF[r][p + b];
  for (let i = 0; i < D; i++) out[i] = raw[order[i]];
  return ex;
 };
 const better = (a, ai, b, bi) => { for (let i = 0; i < D; i++) { const d = a[ai + i] - b[bi + i]; if (d) return d > 0; } return false; };
 // layers[k] = { lo, n, vals (n * D), from (size index), prev (extras before) }; values kept for the last max(size) layers.
 const lo = new Int32Array(K + 1), cnt = new Int32Array(K + 1), from = [], prev = [], vals = new Array(K + 1), keep = sizes[0];
 lo[0] = 0; cnt[0] = 1; vals[0] = new Int32Array(D); from[0] = new Int8Array(1).fill(-1); prev[0] = new Int32Array(1);
 const g = new Int32Array(D);
 for (let k = 1; k <= K; k++) {
  let a = Infinity, z = -Infinity;
  for (const b of sizes) if (k - b >= 0 && cnt[k - b]) { a = Math.min(a, lo[k - b]); z = Math.max(z, lo[k - b] + cnt[k - b] - 1 + b); }
  if (a === Infinity) { lo[k] = 0; cnt[k] = 0; vals[k] = new Int32Array(0); from[k] = new Int8Array(0); prev[k] = new Int32Array(0); if (k - keep - 1 >= 0) vals[k - keep - 1] = null; continue; }
  const n = z - a + 1, v = new Int32Array(n * D), set = new Uint8Array(n), fr = new Int8Array(n).fill(-1), pv = new Int32Array(n);
  sizes.forEach((b, si) => {
   if (k - b < 0) return;
   const j = k - b, vj = vals[j];
   for (let t = 0; t < cnt[j]; t++) {
    if (j > 0 && from[j][t] < 0) continue; // a gap inside the layer: no plan ends there
    const e = lo[j] + t, ex = gain(j + e, b, g), idx = e + ex - a;
    // The unit that must come out: paid in this summon's paid range, or free in its extras, never the other way.
    if (must) { const P = j + e; if (must.free ? must.pos >= P && must.pos < P + b : must.pos >= P + b && must.pos < P + b + ex) continue; }
    for (let i = 0; i < D; i++) g[i] += vj[t * D + i];
    if (!set[idx] || better(g, 0, v, idx * D)) { v.set(g, idx * D); set[idx] = 1; fr[idx] = si; pv[idx] = e; }
   }
  });
  // Trim the unreachable ends.
  let s0 = 0, s1 = n - 1; while (s0 < n && !set[s0]) s0++; while (s1 >= 0 && !set[s1]) s1--;
  if (s0 > s1) { lo[k] = 0; cnt[k] = 0; vals[k] = new Int32Array(0); from[k] = new Int8Array(0); prev[k] = new Int32Array(0); if (k - keep - 1 >= 0) vals[k - keep - 1] = null; continue; }
  lo[k] = a + s0; cnt[k] = s1 - s0 + 1; vals[k] = v.slice(s0 * D, (s1 + 1) * D); from[k] = fr.slice(s0, s1 + 1); prev[k] = pv.slice(s0, s1 + 1);
  if (k - keep - 1 >= 0) vals[k - keep - 1] = null;
 }
 // With a unit to get, only the ends past it count: the route has reached it. Unset slots inside a layer are skipped.
 // Sizes without x1 (skills: x5, x75, x250) cannot always spend the budget to the last unit: the most paid units a mix of
 // them reaches, with a plan that ends there, is the budget. Values are kept back to K - sizes[0], so that is how far it looks.
 const ok = (k, t) => (k === 0 || from[k][t] >= 0) && (!must || k + lo[k] + t > must.pos);
 let KK = K, best = -1;
 for (; KK >= Math.max(1, K - keep); KK--) { if (!vals[KK]) continue; for (let t = 0; t < cnt[KK]; t++) if (ok(KK, t) && (best < 0 || better(vals[KK], t * D, vals[KK], best * D))) best = t; if (best >= 0) break; }
 if (best >= 0 && KK !== K) K = KK;
 if (best < 0) throw Error(must ? 'No plan with this budget gets that unit: raise the budget.' : 'No plan found.');
 const plan = []; for (let k = K, e = lo[K] + best; k > 0;) { const t = e - lo[k], b = sizes[from[k][t]]; plan.push(b); e = prev[k][t]; k -= b; }
 plan.reverse();
 const totals = list => { const out = { units: 0, extras: 0, matches: 0, rarities: Array(R).fill(0) }; let p = 0; for (const b of list) { const ex = gain(p, b, g); out.units += b + ex; out.extras += ex; for (let r = 0; r < R; r++) out.rarities[r] += CP[r][p + b] - CP[r][p] + CF[r][p + b + ex] - CF[r][p + b]; out.matches += MP[p + b] - MP[p] + MF[p + b + ex] - MF[p + b]; p += b + ex; } return out; };
 // Always the same size, the rest with the next smaller sizes: what the summon screen gives without a plan.
 const fixed = size => { const list = []; let left = K; for (const b of sizes) if (b <= size) while (left >= b) { list.push(b); left -= b; } return list; };
 return { kind: 'plan-done', plan, totals: totals(plan), filtered: !!filter, must, baselines: sizes.map(b => ({ size: b, plan: fixed(b), totals: totals(fixed(b)) })) };
}
// The cheapest way to the first unit that matches a filter. Positions only move forward, so the states (the position a
// summon starts at) form a DAG, walked in position order: cost[p] is the least currency that ends a summon at p. A summon
// of size b from p either holds a match (a paid unit in p..p+b-1 or a free extra after them) and ends the search, or
// leads to p+b+extras. Ties go to fewer summons. A state is skipped once even its cheapest possible way on (every unit
// costs at least one more summon) cannot beat the best match found.
// prices = [{ units, cost }] as the game charges each size.
function summonHunt(data) {
 const cfg = petConfig(data.pets), o = forecastOptions(data, cfg), H = integer(Number(data.horizon), 1, 200000, 'Units to look ahead');
 const prices = (data.prices ?? []).map(x => ({ units: Number(x.units), cost: Number(x.cost) })).filter(x => Number.isInteger(x.units) && x.units > 0 && x.cost > 0).sort((a, b) => b.units - a.units);
 if (!prices.length) throw Error('No summon prices.');
 const filter = data.filter;
 if (!filter || !(filter.rarities?.length || filter.ids?.length || filter.stats?.length || filter.perfection > 0)) throw Error('Set a filter first.');
 const N = H + prices[0].units * 2 + 2, start = BigInt(data.seed), chance = Math.round(o.chance * 1e6);
 const free = new Uint8Array(N), F = new Int32Array(N + 1), level = new Int32Array(N);
 { let l = o.level, pr = o.progress; for (let p = 0; p < N; p++) { level[p] = l; free[p] = Math.floor(new NativePCG(BigInt.asUintN(64, start + BigInt(p))).uint() * 1000000 / 4294967296) < chance ? 1 : 0; F[p + 1] = F[p] + free[p]; pr++; const need = cfg.required?.[l + 1]; if (l + 1 < cfg.levels.length && need && pr >= need) { pr -= need; l++; } } }
 // Matches computed on demand: the rarity first, the unit only when the rarity can match.
 const memo = [new Map(), new Map()];
 const unitAt = (p, isFree) => { const seed = BigInt.asUintN(64, start + BigInt(p)), r = eggRarity(seed, cfg, level[p], !isFree); return filter.rarities?.length && !filter.rarities.includes(r) ? null : petHatch(seed, cfg, r, unitPrefix(cfg, isFree)); };
 const matchAt = (p, isFree) => { const m = memo[isFree ? 1 : 0]; if (!m.has(p)) { const u = unitAt(p, isFree); m.set(p, u && unitMatches(u, filter) ? u : null); } return m.get(p); };
 const firstMatch = (p, b) => { for (let i = 0; i < b; i++) if (p + i < H && matchAt(p + i, false)) return { pos: p + i, free: false, index: i }; const ex = F[p + b] - F[p]; for (let i = 0; i < ex; i++) if (p + b + i < H && matchAt(p + b + i, true)) return { pos: p + b + i, free: true, index: b + i }; return null; };
 const cost = new Float64Array(N).fill(Infinity), presses = new Int32Array(N), from = new Int32Array(N).fill(-1), size = new Int32Array(N);
 const minUnit = Math.min(...prices.map(x => x.cost));
 cost[0] = 0; let best = null;
 for (let p = 0; p < H; p++) {
  if (cost[p] === Infinity) continue;
  if (best && cost[p] + minUnit > best.cost) continue;
  for (const { units: b, cost: c } of prices) {
   const total = cost[p] + c, n = presses[p] + 1, hit = firstMatch(p, b);
   if (hit) { if (!best || total < best.cost || (total === best.cost && n < best.presses)) best = { cost: total, presses: n, at: p, size: b, hit }; continue; }
   const q = p + b + F[p + b] - F[p];
   if (q < N && (total < cost[q] || (total === cost[q] && n < presses[q]))) { cost[q] = total; presses[q] = n; from[q] = p; size[q] = b; }
  }
 }
 const fixed = b => { // Always size b (falling back to nothing else): the first match and what it costs.
  const price = prices.find(x => x.units === b); let p = 0, spent = 0, n = 0;
  while (p < H) { spent += price.cost; n++; const hit = firstMatch(p, b); if (hit) return { size: b, cost: spent, presses: n, hit: { ...hit, unit: matchAt(hit.pos, hit.free) } }; p += b + F[p + b] - F[p]; }
  return { size: b, cost: null };
 };
 const baselines = prices.map(x => fixed(x.units));
 if (!best) return { kind: 'hunt-done', found: false, horizon: H, baselines };
 const path = [best.size]; for (let p = best.at; p > 0; p = from[p]) path.push(size[p]);
 path.reverse();
 return { kind: 'hunt-done', found: true, horizon: H, path, cost: best.cost, presses: best.presses, hit: { ...best.hit, unit: matchAt(best.hit.pos, best.hit.free) }, baselines };
}
