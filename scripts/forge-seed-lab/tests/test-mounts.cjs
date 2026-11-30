// Mounts: summon synthetic mounts from a random summon seed (paid ones draw the free roll and the rarity first, a free
// extra mount only the rarity), enter them as the game shows them, and recover that seed.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const dir = __dirname + '/..';
const engine = fs.readFileSync(dir + '/engine.js', 'utf8').split('\nconst MODEL_CONFIGS=')[0] + '\n' + fs.readFileSync(dir + '/model-runtime.js', 'utf8').replace('@@MODEL_DATA@@', () => fs.readFileSync(dir + '/model-data.json', 'utf8')) + '\napplyModel({version:"legacy211",ascension:0});\n';
const source = [engine, ...['lab-core.js', 'worker.js', 'pets.js'].map(n => fs.readFileSync(dir + '/' + n, 'utf8'))].join('\n');
const context = vm.createContext({ structuredClone, performance, setTimeout, postMessage() {} });
vm.runInContext(source + '\nglobalThis.api={petHatch,eggRarity,unitPrefix,recoverPets,petForecast,summonForecast,NativePCG};', context);
const a = context.api;
const versions = JSON.parse(fs.readFileSync(dir + '/../../public/parsed_configs/versions.json', 'utf8'));
const read = n => JSON.parse(fs.readFileSync(dir + '/../../public/parsed_configs/' + versions[0] + '/' + n, 'utf8'));
const lib = read('MountLibrary.json'), unlock = read('SecondaryStatPetUnlockLibrary.json'), summon = read('MountSummonConfig.json');
const R = [...new Set(Object.values(lib).map(m => m.MountId.Rarity))];
const mounts = {
  kind: 'mount', rarities: R,
  lists: R.map(r => Object.values(lib).filter(m => m.MountId.Rarity === r).map(m => m.MountId.Id)),
  counts: R.map(r => unlock[r].NumberOfSecondStats), ascended: true,
  levels: summon.Ascensions.flatMap(x => x?.Levels ?? []).map(l => R.map(r => l[r] ?? 0)),
  required: summon.Ascensions.flatMap(x => x?.Levels ?? []).map(l => l.SummonsRequired),
};
const shown = p => { const d = p < 1 ? 3 : p < 10 ? 2 : p < 100 ? 1 : 0, t = Math.floor(p * 10 ** (d + 1)) / 10 ** (d + 1); return String(+t.toFixed(d)); };
(async () => {
  if (process.argv[2] === 'forecast') return forecast();
  const seed = 0x243f6a8885a308d3n, level = 140, free = [false, false, false, false, false, false, true, false, false, false];
  const list = free.map((f, i) => { const s = seed + BigInt(i), r = a.eggRarity(s, mounts, level, !f), m = a.petHatch(s, mounts, r, a.unitPrefix(mounts, f)); return { rarity: r, hatched: true, free: f, id: m.id, stats: m.stats.map(x => ({ k: x.k, percent: shown(x.percent) })) }; });
  const started = Date.now();
  const res = await a.recoverPets({ pets: mounts, eggs: list, level, ahead: 5 }, () => {});
  assert.equal(res.count, 1, 'one seed: ' + JSON.stringify(res.seeds)); assert.equal(res.seeds[0], String(seed));
  const next = res.timeline.future[0], s10 = seed + 10n, r10 = a.eggRarity(s10, mounts, level, true);
  assert.equal(next.rarity, r10); assert.equal(next.id, a.petHatch(s10, mounts, r10, 2).id); assert.equal(next.free, false);
  console.log('PASS: mount seed recovered from', list.length, 'mounts (one free extra) in', ((Date.now() - started) / 1000).toFixed(1), 's; next mount');
})().catch(e => { console.error(e); process.exitCode = 1; });
// The forecast alone (fast): free units after the paid ones of a summon, consecutive seeds, levels read per unit.
function forecast() {
  const start = 12345678901234567n;
  const all = a.summonForecast(start, mounts, { level: 0, progress: 0, chance: 1, batch: 3, ahead: 12 });
  assert.equal(JSON.stringify(all.map(r => r.free)), "[false,false,false,true,true,true,false,false,false,true,true,true]");
  all.forEach((r, i) => assert.equal(r.seed, String(start + BigInt(i))));
  const none = a.summonForecast(start, mounts, { level: 0, progress: 0, chance: 0, batch: 15, ahead: 30 });
  assert.ok(none.every(r => !r.free)); assert.equal(JSON.stringify([...new Set(none.map(r => r.batch))]), "[1,2]");
  // Level 1 -> 2 needs levels[1].SummonsRequired units; the unit that completes it still rolled on level 1.
  const need = mounts.required[1], lv = a.summonForecast(start, mounts, { level: 0, progress: 0, chance: 0, batch: 1, ahead: need + 1 });
  assert.equal(lv[need - 1].level, 1); assert.equal(lv[need].level, 2);
  // A free unit: the free roll of each paid unit decides it, with chance in millionths against (uint * 1e6) >> 32.
  const half = a.summonForecast(start, mounts, { level: 0, progress: 0, chance: 0.5, batch: 10, ahead: 10 + 10 });
  let expected = 0; for (let i = 0; i < 10; i++) { const r = new a.NativePCG(start + BigInt(i)); if (Math.floor(r.uint() * 1e6 / 4294967296) < 500000) expected++; }
  assert.equal(half.filter(r => r.batch === 1 && r.free).length, expected);
  console.log('PASS: forecast batches, free extras, levels');
}
