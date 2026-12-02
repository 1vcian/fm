// Summon plans: the dynamic programming against every sequence of sizes on a small budget, and the totals against the
// forecast replaying the same plan unit by unit.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const dir = __dirname + '/..';
const engine = fs.readFileSync(dir + '/engine.js', 'utf8').split('\nconst MODEL_CONFIGS=')[0] + '\n' + fs.readFileSync(dir + '/model-runtime.js', 'utf8').replace('@@MODEL_DATA@@', () => fs.readFileSync(dir + '/model-data.json', 'utf8')) + '\napplyModel({version:"legacy211",ascension:0});\n';
const source = [engine, ...['lab-core.js', 'worker.js', 'pets.js'].map(n => fs.readFileSync(dir + '/' + n, 'utf8'))].join('\n');
const context = vm.createContext({ structuredClone, performance, setTimeout, postMessage() {} });
vm.runInContext(source + '\nglobalThis.api={summonPlan,summonForecast,unitMatches};', context);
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
// The real sizes on a larger budget: never worse than always summoning the same size.
const big = a.summonPlan({ ...base, units: 2000, sizes: summon.PossibleSummonCount, objective: 'count' });
for (const b of big.baselines) assert.ok(big.totals.units >= b.totals.units);
console.log('PASS: plan optimal over', all.length, 'sequences for 3 objectives; replay matches; 2000 units:', big.totals.units, 'vs', big.baselines.map(b => 'x' + b.size + ' ' + b.totals.units).join(', '));
{ const t = Date.now(), r = a.summonPlan({ ...base, units: 20000, sizes: summon.PossibleSummonCount, objective: 'filter', filter }); console.log('20000 units with a filter:', ((Date.now() - t) / 1000).toFixed(1), 's,', r.plan.length, 'summons,', r.totals.matches, 'matches vs x50', r.baselines[0].totals.matches); }
