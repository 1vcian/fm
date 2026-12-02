// Summon plans: the dynamic programming against every sequence of sizes on a small budget, and the totals against the
// forecast replaying the same plan unit by unit.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const dir = __dirname + '/..';
const engine = fs.readFileSync(dir + '/engine.js', 'utf8').split('\nconst MODEL_CONFIGS=')[0] + '\n' + fs.readFileSync(dir + '/model-runtime.js', 'utf8').replace('@@MODEL_DATA@@', () => fs.readFileSync(dir + '/model-data.json', 'utf8')) + '\napplyModel({version:"legacy211",ascension:0});\n';
const source = [engine, ...['lab-core.js', 'worker.js', 'pets.js'].map(n => fs.readFileSync(dir + '/' + n, 'utf8'))].join('\n');
const context = vm.createContext({ structuredClone, performance, setTimeout, postMessage() {} });
vm.runInContext(source + '\nglobalThis.api={summonPlan,summonForecast,unitMatches,petLocate};', context);
const a = context.api;
const versions = JSON.parse(fs.readFileSync(dir + '/../../public/parsed_configs/versions.json', 'utf8'));
const read = n => JSON.parse(fs.readFileSync(dir + '/../../public/parsed_configs/' + versions[0] + '/' + n, 'utf8'));
const lib = read('MountLibrary.json'), unlock = read('SecondaryStatPetUnlockLibrary.json'), summon = read('MountSummonConfig.json');
const rows = Object.values(lib).map(p => p.MountId), R = [...new Set(rows.map(p => p.Rarity))], levels = summon.Ascensions.flatMap(x => x?.Levels ?? []);
const pets = { kind: 'mount', rarities: R, lists: R.map(r => rows.filter(p => p.Rarity === r).map(p => p.Id)), counts: R.map(r => unlock[r].NumberOfSecondStats), ascended: true, levels: levels.map(l => R.map(r => l[r] ?? 0)), required: levels.map(l => l.SummonsRequired) };
const base = { pets, seed: '123456789', level: 3, progress: 5, chance: 0.3 };
const replay = (plan, filter) => { const units = a.summonForecast(base.seed, pets, { level: base.level, progress: base.progress, chance: base.chance, plan, batch: 1, ahead: 2 * plan.reduce((s, b) => s + b, 0) }).filter(u => u.batch <= plan.length); return { units: units.length, rarities: R.map((_, r) => units.filter(u => u.rarity === r).length), matches: units.filter(u => a.unitMatches(u, filter)).length }; };
const cmp = (x, y, order) => { for (const f of order) { const d = f(x) - f(y); if (d) return d; } return 0; };
const best = R.length - 1, filter = { rarities: [best - 1, best] };
const orders = { count: [t => t.units, ...R.map((_, i) => t => t.rarities[best - i])], rarity: [...R.map((_, i) => t => t.rarities[best - i]), t => t.units], filter: [t => t.matches, t => t.units, ...R.map((_, i) => t => t.rarities[best - i])] };
// Small sizes so every sequence can be listed: 1, 3 and 5 over 17 paid units.
const sizes = [1, 3, 5], K = 17, all = []; (function walk(left, list) { if (!left) { all.push(list); return; } for (const b of sizes) if (b <= left) walk(left - b, [...list, b]); })(K, []);
for (const objective of Object.keys(orders)) {
 const r = a.summonPlan({ ...base, units: K, sizes, objective, filter });
 const got = replay(r.plan, filter);
 assert.equal(got.units, r.totals.units); assert.deepEqual(got.rarities, [...r.totals.rarities]); assert.equal(got.matches, r.totals.matches);
 const top = all.map(p => replay(p, filter)).sort((x, y) => -cmp(x, y, orders[objective]))[0];
 assert.equal(cmp(got, top, orders[objective]), 0, objective + ': ' + JSON.stringify([got, top]));
}
// A plan around one unit (must): the best of every sequence that gets the unit at that position in that form, paid or free.
{ let checked = 0, none = 0;
  const formAt = (plan, pos) => { const u = a.summonForecast(base.seed, pets, { level: base.level, progress: base.progress, chance: base.chance, plan, batch: 1, ahead: 2 * plan.reduce((s, b) => s + b, 0) }).filter(x => x.batch <= plan.length)[pos]; return u ? u.free : null; };
  for (let pos = 0; pos < 24; pos += 1) for (const free of [false, true]) for (const objective of Object.keys(orders)) {
   const fits = all.filter(p => formAt(p, pos) === free);
   let r = null; try { r = a.summonPlan({ ...base, units: K, sizes, objective, filter, must: { pos, free } }); } catch (e) { assert.equal(fits.length, 0, 'no plan claimed but ' + fits.length + ' fit, pos ' + pos + ' ' + free + ': ' + e.message); none++; continue; }
   assert.ok(fits.length > 0, 'a plan for an unreachable unit');
   assert.equal(formAt(r.plan, pos), free, 'the plan does not get the unit in that form');
   const got = replay(r.plan, filter), top = fits.map(p => replay(p, filter)).sort((x, y) => -cmp(x, y, orders[objective]))[0];
   assert.equal(cmp(got, top, orders[objective]), 0, 'must ' + pos + ' ' + free + ' ' + objective + ': ' + JSON.stringify([got, top]));
   checked++;
  }
  console.log('PASS: plan around one unit optimal over every sequence in', checked, 'cases;', none, 'unreachable cases refused');
}
// The real sizes on a larger budget: never worse than always summoning the same size.
const big = a.summonPlan({ ...base, units: 2000, sizes: summon.PossibleSummonCount, objective: 'count' });
for (const b of big.baselines) assert.ok(big.totals.units >= b.totals.units);
console.log('PASS: plan optimal over', all.length, 'sequences for 3 objectives; replay matches; 2000 units:', big.totals.units, 'vs', big.baselines.map(b => 'x' + b.size + ' ' + b.totals.units).join(', '));
{ const t = Date.now(), r = a.summonPlan({ ...base, units: 20000, sizes: summon.PossibleSummonCount, objective: 'filter', filter }); console.log('20000 units with a filter:', ((Date.now() - t) / 1000).toFixed(1), 's,', r.plan.length, 'summons,', r.totals.matches, 'matches vs x50', r.baselines[0].totals.matches); }
// The cheapest way to the first match, against every sequence of sizes over a 30-unit horizon. The targets are units
// taken from the forecast (one exact unit and substat each), paid or free, so the first match is near.
vm.runInContext('globalThis.api.summonHunt=summonHunt;globalThis.api.batchFrom=(seed,cfg,st,b,chance)=>{let {p,level,progress}=st;const out=[],c=Math.round(chance*1e6);const unit=free=>{const sd=BigInt.asUintN(64,BigInt(seed)+BigInt(p));const r=eggRarity(sd,cfg,level,!free);out.push({pos:p,...petHatch(sd,cfg,r,unitPrefix(cfg,free))});p++;progress++;const need=cfg.required?.[level+1];if(level+1<cfg.levels.length&&need&&progress>=need){progress-=need;level++;}};let ex=0;for(let i=0;i<b;i++){if(Math.floor(new NativePCG(BigInt.asUintN(64,BigInt(seed)+BigInt(p))).uint()*1000000/4294967296)<c)ex++;unit(false);}for(let i=0;i<ex;i++)unit(true);return {units:out,state:{p,level,progress}};};', context);
const prices = [{ units: 1, cost: 50 }, { units: 3, cost: 140 }, { units: 5, cost: 230 }], H = 30;
let checked = 0;
for (const [seed, take] of [['123456789', 9], ['987654321', 14], ['42', 20], ['77', 6], ['5', 17], ['31337', 25]]) {
 const ref = a.summonForecast(seed, pets, { level: base.level, progress: base.progress, chance: base.chance, batch: checked % 2 ? 5 : 1, ahead: take + 1 })[take];
 const filter = { ids: [ref.rarity + ':' + ref.id], stats: [{ k: ref.stats[0].k, min: ref.stats[0].percent }] };
 const r = a.summonHunt({ ...base, seed, horizon: H, prices, filter });
 let top = null;
 (function walk(st, spent, list) {
  if (top && spent > top.cost) return;
  for (const { units: b, cost } of prices) {
   const { units, state } = a.batchFrom(seed, pets, st, b, base.chance), total = spent + cost, next = [...list, b];
   const hit = units.find(u => u.pos < H && a.unitMatches(u, filter));
   if (hit) { if (!top || total < top.cost || (total === top.cost && next.length < top.presses)) top = { cost: total, presses: next.length, pos: hit.pos }; continue; }
   if (state.p < H) walk(state, total, next);
  }
 })({ p: 0, level: base.level, progress: base.progress }, 0, []);
 assert.ok(r.found && top, 'match within reach for seed ' + seed);
 assert.equal(r.cost, top.cost, seed + ' cost'); assert.equal(r.presses, top.presses, seed + ' presses');
 // Replaying the path ends on a match in its last summon, at the position reported.
 let st = { p: 0, level: base.level, progress: base.progress }, last = null;
 for (const b of r.path) { const x = a.batchFrom(seed, pets, st, b, base.chance); st = x.state; last = x.units; }
 assert.equal(last.find(u => a.unitMatches(u, filter))?.pos, r.hit.pos, seed + ' path');
 for (const b of r.baselines) if (b.cost != null) assert.ok(r.cost <= b.cost);
 checked++; console.log('hunt', seed, 'cost', r.cost, 'presses', r.presses, 'at +' + (r.hit.pos + 1), r.hit.free ? 'free' : 'paid', '| always:', r.baselines.map(b => 'x' + b.size + ' ' + (b.cost ?? 'none')).join(', '));
}
// Random seeds, extra chances, levels, prices and targets (a unit at a random position, paid or free, or a whole rarity).
// Every failing case prints its inputs so it can be replayed.
const crypto = require('node:crypto'), CASES = Number(process.env.HUNT_CASES || 60);
for (let c = 0; c < CASES; c++) {
 const seed = String(crypto.randomBytes(8).readBigUInt64LE()), chance = [0, 0.05, 0.2, 0.35, 0.6][c % 5], level = crypto.randomInt(0, pets.levels.length - 1);
 const unitPrice = crypto.randomInt(30, 60), cut = [0, 0.05, 0.25][c % 3], H2 = 26;
 const pr = [{ units: 1, cost: Math.round(unitPrice * (1 - cut)) }, { units: 3, cost: Math.round(unitPrice * 3 * (1 - cut * 1.1)) }, { units: 5, cost: Math.round(unitPrice * 5 * (1 - cut * 1.2)) }];
 const opts = { pets, seed, level, progress: 0, chance };
 const ref = a.summonForecast(seed, pets, { level, progress: 0, chance, batch: [1, 3, 5][c % 3], ahead: 25 })[crypto.randomInt(0, 20)];
 const filter = c % 4 === 3 ? { rarities: [ref.rarity] } : c % 4 === 2 ? { rarities: [ref.rarity], perfection: 0.3, stats: [...ref.stats.map(x => ({ k: x.k, min: 0 })), { k: [0, 1, 2, 3, 4, 5, 6].find(k => !ref.stats.some(x => x.k === k)), min: 0 }] } : { ids: [ref.rarity + ':' + ref.id], stats: [{ k: ref.stats[0].k, min: ref.stats[0].percent }] };
 const r = a.summonHunt({ ...opts, horizon: H2, prices: pr, filter });
 let top = null;
 (function walk(st, spent, n) {
  if (top && spent > top.cost) return;
  for (const { units: b, cost } of pr) {
   const { units, state } = a.batchFrom(seed, pets, st, b, chance), total = spent + cost;
   if (units.some(u => u.pos < H2 && a.unitMatches(u, filter))) { if (!top || total < top.cost || (total === top.cost && n + 1 < top.presses)) top = { cost: total, presses: n + 1 }; continue; }
   if (state.p < H2) walk(state, total, n + 1);
  }
 })({ p: 0, level, progress: 0 }, 0, 0);
 const info = JSON.stringify({ seed, chance, level, prices: pr, filter });
 assert.equal(!!r.found, !!top, 'found ' + info);
 if (top) { assert.equal(r.cost, top.cost, 'cost ' + info); assert.equal(r.presses, top.presses, 'presses ' + info); }
 checked++;
}
console.log('PASS: cheapest way to the first match equals the best of every sequence in', checked, 'cases (' + CASES + ' random)');

// Update seed: two or three consecutive units entered as the game shows them (2 decimals), paid and free extras, mounts and
// pets, found at the right distance after the saved seed.
{
 const crypto = require('node:crypto'), petLib = read('PetLibrary.json'), petRows = Object.values(petLib).map(p => p.PetId), PR = [...new Set(petRows.map(p => p.Rarity))];
 const petCfg = { kind: 'pet', rarities: PR, lists: PR.map(r => petRows.filter(p => p.Rarity === r).map(p => p.Id)), counts: PR.map(r => unlock[r].NumberOfSecondStats), ascended: true, levels: pets.levels.map(l => PR.map(() => 1 / PR.length)), required: pets.required };
 let located = 0;
 for (let c = 0; c < 40; c++) {
  const cfg = c % 2 ? petCfg : pets, from = crypto.randomBytes(8).readBigUInt64LE(), d = crypto.randomInt(0, 3000), take = 2 + c % 2;
  const units = a.summonForecast(String(from), cfg, { level: 3, progress: 0, chance: 0.3, batch: [1, 15][c % 2], ahead: d + take }).slice(d, d + take);
  const eggs = units.map(u => ({ rarity: u.rarity, hatched: true, free: u.free, id: u.id, stats: u.stats.map(x => ({ k: x.k, percent: x.percent.toFixed(2) })) }));
  const r = a.petLocate({ pets: cfg, eggs, fromSeed: String(from), limit: 5000 });
  assert.deepEqual([...r.matches], [d], 'located ' + cfg.kind + ' ' + from + ' at ' + d);
  located++;
 }
 console.log('PASS: update seed found the entered units at the right distance in', located, 'random cases (mounts and pets)');
}
