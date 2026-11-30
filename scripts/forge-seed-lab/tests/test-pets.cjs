// Pets: hatch synthetic pets from a random egg seed, enter them as the game shows them, and recover that seed.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const dir = __dirname + '/..';
const engine = fs.readFileSync(dir + '/engine.js', 'utf8').split('\nconst MODEL_CONFIGS=')[0] + '\n' + fs.readFileSync(dir + '/model-runtime.js', 'utf8').replace('@@MODEL_DATA@@', () => fs.readFileSync(dir + '/model-data.json', 'utf8')) + '\napplyModel({version:"legacy211",ascension:0});\n';
const source = [engine, ...['lab-core.js', 'worker.js', 'pets.js'].map(n => fs.readFileSync(dir + '/' + n, 'utf8'))].join('\n');
const context = vm.createContext({ structuredClone, performance, setTimeout, postMessage() {} });
vm.runInContext(source + '\nglobalThis.api={petHatch,eggRarity,recoverPets,petForecast};', context);
const a = context.api;

const versions = JSON.parse(fs.readFileSync(dir + '/../../public/parsed_configs/versions.json', 'utf8'));
const cfgDir = dir + '/../../public/parsed_configs/' + versions[0] + '/';
const read = n => JSON.parse(fs.readFileSync(cfgDir + n, 'utf8'));
const lib = read('PetLibrary.json'), unlock = read('SecondaryStatPetUnlockLibrary.json'), summon = read('EggSummonConfig.json');
const R = [...new Set(Object.values(lib).map(p => p.PetId.Rarity))];
// SummonConfig.GetLevels: the Ascensions tables chained (summonLevelsByAscension); ascension 3 = every row.
const rows = summon.Ascensions.flatMap(x => x?.Levels ?? []);
const pets = {
  rarities: R,
  lists: R.map(r => Object.values(lib).filter(p => p.PetId.Rarity === r).map(p => p.PetId.Id)),
  counts: R.map(r => unlock[r].NumberOfSecondStats),
  ascended: true,
  levels: rows.map(l => R.map(r => l[r] ?? 0)),
  required: rows.map(l => l.SummonsRequired),
};
// The game shows substats truncated to d+1 decimals, then rounded to d (FloorDouble + FormatMultiplier3SignificantDigits).
const shown = p => { const d = p < 1 ? 3 : p < 10 ? 2 : p < 100 ? 1 : 0, t = Math.floor(p * 10 ** (d + 1)) / 10 ** (d + 1); return String(+t.toFixed(d)); };

(async () => {
  const seed = 0x9e3779b97f4a7c15n, rarities = [0, 2, 1, 3, 0, 8, 4, 5, 6, 7, 1];
  const eggs = rarities.map((r, i) => { const p = a.petHatch(seed + BigInt(i), pets, r); return { rarity: r, hatched: true, id: p.id, stats: p.stats.map(s => ({ k: s.k, percent: shown(s.percent) })).reverse() }; });
  eggs[4] = { rarity: 0, hatched: false };
  const started = Date.now();
  const res = await a.recoverPets({ pets, eggs: eggs.slice(0, 4).concat(eggs.slice(4)), level: 140, ahead: 5 }, () => {});
  assert.equal(res.count, 1, 'one seed: ' + JSON.stringify(res.seeds));
  assert.equal(res.seeds[0], String(seed));
  const unhatched = res.timeline.entered[4], truth = a.petHatch(seed + 4n, pets, 0);
  assert.equal(unhatched.id, truth.id); assert.equal(JSON.stringify(unhatched.stats), JSON.stringify(truth.stats));
  assert.equal(res.timeline.future.length, 5); assert.equal(res.timeline.nextSeed, String(seed + 11n));
  const f = a.petForecast({ pets, eggs, level: 140, seed: String(seed), ahead: 3 });
  assert.equal(f.timeline.future[0].seed, String(seed + 11n));
  await assert.rejects(a.recoverPets({ pets, eggs: [{ rarity: 0, hatched: true, stats: [] }], level: 0 }, () => {}), /at least one hatched pet/);
  console.log('PASS: seed recovered from', eggs.filter(e => e.hatched).length, 'pets in', ((Date.now() - started) / 1000).toFixed(1), 's; unhatched egg predicted; forecast offsets');
})().catch(e => { console.error(e); process.exitCode = 1; });
