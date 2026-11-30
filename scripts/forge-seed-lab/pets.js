// Pets (binary 2.12.1). EggSummonFinalizedAction.Execute: per egg, RandomPCG.CreateFromSeed(SummonModel.Seed); a paid egg
// first rolls the free summon (StatHelper.RollStat -> RollFromCustomStats, one NextFixedD6), then RollRarity (one NextF64
// against the level's cumulative chances); CreateEggModel(rarity, SummonModel.Seed) stores that same seed in the egg
// (RandomSeed); IncrementSummonCount adds 1 to the seed. Free eggs are appended after the paid ones and skip the free roll.
// PetEggHatchFinalizedAction.Execute: RandomPCG.CreateFromSeed(egg.RandomSeed), then PetExtensions.CreatePet:
// Choice over PetLibrary entries of the egg's rarity (config order, one draw per entry), NextGuid (4 draws), then
// GenerateSecondaryStats(count) with no excluded types. count = SecondaryStatPetUnlockLibrary[rarity].NumberOfSecondStats,
// or the library's last entry once PetsAscensionLevel >= 1.
//
// Mounts (binary 2.12.1). MountSummonFinalizedAction.Execute: the same summon loop and seed, but the mount is rolled on the
// summon's own generator: [free summon roll, paid mounts only], RollRarity, then MountExtensions.CreateMount: Choice over
// the MountLibrary keys of that rarity (config order), NextGuid, GenerateSecondaryStats(count). CreateMount reads the count
// from SecondaryStatPetUnlockLibrary too (GameConfig + 0x170), the last entry once MountsAscensionLevel >= 1.
// So the draws of a mount start 2 later (paid) or 1 later (free extra mount) than a hatched pet's: unitPrefix.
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
function unitPrefix(cfg, free) { return cfg.kind === 'mount' ? (free ? 1 : 2) : 0; }
/** The pet an egg of this rarity hatches into when its RandomSeed is `seed`, or the mount summoned with `seed`. */
function petHatch(seed, cfg, rarity, prefix = 0) {
 const r = new NativePCG(seed);
 for (let i = 0; i < prefix; i++) r.uint();
 const id = r.reservoir(cfg.lists[rarity]);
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
 if (!Array.isArray(eggs) || eggs.length < 1 || eggs.length > 200) throw Error('Enter 1 to 200 eggs.');
 return eggs.map((e, i) => {
  try {
   if (e.skip) return { skip: true };
   if (!cfg.lists[Number(e.rarity)]?.length) throw Error('No pets of this rarity.');
   const rarity = integer(Number(e.rarity), 0, cfg.lists.length - 1, 'Rarity');
   if (!e.hatched) return { rarity, hatched: false };
   const out = { rarity, hatched: true, prefix: unitPrefix(cfg, !!e.free), stats: [] };
   if (e.id !== '' && e.id != null) { out.id = Number(e.id); if (!cfg.lists[rarity].includes(out.id)) throw Error('This pet is not of that rarity.'); }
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
function petComplete(e, cfg) { return !e.skip && e.hatched && e.stats.length > 0 && e.stats.length === petCount(cfg, e.rarity); }
function petPlan(eggs, cfg) {
 // Each complete pet gives one value draw per substat, at n+5 and n+7 (n = pets of its rarity, one Choice draw each).
 // The anchor position is the one most of those draws share: they all check each hypothesis at once (plan.first).
 const entries = [];
 eggs.forEach((o, i) => { if (!petComplete(o, cfg)) return; const n = o.prefix + cfg.lists[o.rarity].length, intervals = o.stats.map(numericIntervals), width = intervals.reduce((s, [l, u]) => s + Math.max(0, u - l + 1), 0); for (let j = 0; j < o.stats.length; j++) entries.push({ i, pos: n + 5 + 2 * j, intervals, width }); });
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
  const n = cfg.lists[o.rarity].length, p = o.prefix;
  if (o.id != null) { const j = cfg.lists[o.rarity].indexOf(o.id); if (j > 0) add(p + j, i, { mod: j + 1, equal: true, weight: 1 / (j + 1) }); for (let m = j + 1; m < n; m++) add(p + m, i, { mod: m + 1, equal: false, weight: m / (m + 1) }); }
  if (petComplete(o, cfg)) { const set = o.stats.map(s => PRED_CONFIG.rollable.indexOf(s.k)); add(p + n + 4, i, { mod: R, set, weight: set.length / R }); }
 });
 filters.sort((a, b) => a.weight - b.weight);
 return { anchor, K, O, inverseK, first, filters };
}
function petMatches(seed, eggs, cfg) {
 for (let i = 0; i < eggs.length; i++) {
  const o = eggs[i]; if (o.skip || !o.hatched) continue;
  const p = petHatch(BigInt.asUintN(64, seed + BigInt(i)), cfg, o.rarity, o.prefix);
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
  batch++; let extra = 0;
  for (let i = 0; i < o.batch && rows.length < o.ahead; i++) { const r = new NativePCG(seed); if (Math.floor(r.uint() * 1000000 / 4294967296) < chance) extra++; unit(false); }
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
 };
}
/** Every entered unit (the pet inside each egg not hatched yet), then the next summons from the current state. */
function petTimeline(start, eggs, cfg, o) {
 const s = BigInt(start), seedAt = i => BigInt.asUintN(64, s + BigInt(i));
 const entered = eggs.map((e, i) => e.skip ? { egg: i + 1, skip: true } : { egg: i + 1, seed: String(seedAt(i)), hatched: e.hatched, free: e.prefix === 1, ...petHatch(seedAt(i), cfg, e.rarity, e.prefix ?? 0) });
 return { nextSeed: String(seedAt(eggs.length)), entered, future: summonForecast(seedAt(eggs.length), cfg, o) };
}
async function recoverPets(data, emit) {
 const cfg = petConfig(data.pets), eggs = preparePetEggs(data.eggs, cfg);
 if (eggs.some(o => o.hatched && o.stats.some(st => { const [lo, hi] = numericIntervals(st); return lo > hi; }))) return { kind: 'pets-done', complete: true, count: 0, seeds: [], reason: 'A substat is outside the range it can roll.' };
 const options = forecastOptions(data, cfg);
 const result = await recover({}, emit, {
  plan: petPlan(eggs, cfg),
  matches: seed => petMatches(seed, eggs, cfg),
  next: () => ({}),
  more: cfg.kind === 'mount' ? 'Not enough mounts yet to pin down the seed. Add the next summoned mount: the search starts again by itself.' : 'Not enough pets yet to pin down the seed. Add the next hatched pet: the search starts again by itself.',
 });
 const out = { ...result, kind: 'pets-done', projections: undefined };
 if (result.count === 1) out.timeline = petTimeline(result.seeds[0], eggs, cfg, options);
 return out;
}
function petForecast(data) {
 const cfg = petConfig(data.pets), eggs = preparePetEggs(data.eggs, cfg), options = forecastOptions(data, cfg);
 if (!petMatches(BigInt(data.seed), eggs, cfg)) throw Error('The seed no longer matches the entered ' + (cfg.kind === 'mount' ? 'mounts.' : 'pets.'));
 return { kind: 'pets-forecast', timeline: petTimeline(data.seed, eggs, cfg, options) };
}
