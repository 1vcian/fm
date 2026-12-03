// Skills: summon synthetic skills from a random summon seed as SkillSummonFinalizedAction.Execute does (paid skills draw the
// free roll, then the rarity on the level's chances, then the reservoir pick; free extras after the paid ones of their
// summon; every skill adds 1 progress), enter them as the game shows them, and recover that seed, find the place again
// from an earlier seed, and plan with x5, x75 and x250 only.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const dir = __dirname + '/..';
const engine = fs.readFileSync(dir + '/engine.js', 'utf8').split('\nconst MODEL_CONFIGS=')[0] + '\n' + fs.readFileSync(dir + '/model-runtime.js', 'utf8').replace('@@MODEL_DATA@@', () => fs.readFileSync(dir + '/model-data.json', 'utf8')) + '\napplyModel({version:"legacy211",ascension:0});\n';
const source = [engine, ...['lab-core.js', 'worker.js', 'pets.js'].map(n => fs.readFileSync(dir + '/' + n, 'utf8'))].join('\n');
const context = vm.createContext({ structuredClone, performance, setTimeout, postMessage() {} });
vm.runInContext(source + '\nglobalThis.api={petHatch,eggRarity,unitPrefix,recoverPets,petForecast,petLocate,summonForecast,summonPlan,levelsFrom,NativePCG};', context);
const a = context.api;
const versions = JSON.parse(fs.readFileSync(dir + '/../../public/parsed_configs/versions.json', 'utf8'));
const read = n => JSON.parse(fs.readFileSync(dir + '/../../public/parsed_configs/' + versions[0] + '/' + n, 'utf8'));
const lib = read('SkillLibrary.json'), summon = read('SkillSummonConfig.json');
const R = [...new Set(Object.values(lib).map(s => s.Rarity))];
// The level table of an ascension as SummonConfig.PostLoad builds it: the rows of every ascension up to it, a null one adding none.
const table = asc => summon.Ascensions.slice(0, asc + 1).flatMap(x => x?.Levels ?? []);
const skills = asc => ({
  kind: 'skill', rarities: R, lists: R.map(r => Object.keys(lib).filter(k => lib[k].Rarity === r)), counts: R.map(() => 0), ascended: false,
  levels: table(asc).map(l => R.map(r => l[r] ?? 0)), required: table(asc).map(l => l.SummonsRequired),
});
// The game's loop, written out on its own: units in the order the summon screen lists them.
function summonSkills(cfg, seed, level, progress, sizes, chance) {
  const out = []; let s = seed, l = level, pr = progress;
  const unit = free => { const rarity = a.eggRarity(s, cfg, l, !free), u = a.petHatch(s, cfg, rarity, free ? 1 : 2); out.push({ rarity, id: u.id, free, level: l }); s = BigInt.asUintN(64, s + 1n); pr++; const need = cfg.required[l + 1]; if (l + 1 < cfg.levels.length && need && pr >= need) { pr -= need; l++; } };
  for (const b of sizes) { let extra = 0; for (let i = 0; i < b; i++) { if (Math.floor(new a.NativePCG(s).uint() * 1e6 / 4294967296) < Math.round(chance * 1e6)) extra++; unit(false); } for (let i = 0; i < extra; i++) unit(true); }
  return { units: out, level: l, progress: pr, next: s };
}
const entry = u => ({ rarity: u.rarity, hatched: true, free: u.free, id: u.id, stats: [] });
(async () => {
  const cases = [[0x9e3779b97f4a7c15n, 0, 60, 3, 0.2, 20], [0x0123456789abcdefn, 3, 129, 0, 0.1, 25], [0xfedcba9876543210n, 1, 40, 100, 0.3, 30]];
  for (const [seed, asc, level, progress, chance, n] of cases) {
    const cfg = skills(asc), run = summonSkills(cfg, seed, level, progress, Array(Math.ceil(n / 5) + 2).fill(5), chance), units = run.units.slice(0, n);
    const lv = a.levelsFrom(cfg, level, progress, n);
    const now = { level: lv[n - 1], progress: 0 }; { const t = a.levelsFrom(cfg, level, progress, n + 1); now.level = t[n]; }
    const t0 = Date.now();
    const res = await a.recoverPets({ pets: cfg, eggs: units.map(entry), startLevel: level, startProgress: progress, level: now.level, progress: 0, ahead: 5 }, () => {});
    assert.equal(res.count, 1, 'one seed: ' + JSON.stringify(res.seeds) + ' ' + (res.reason ?? '')); assert.equal(res.seeds[0], String(seed));
    res.timeline.entered.forEach((e, i) => { assert.equal(e.id, units[i].id); });
    console.log(`PASS: skill seed recovered from ${n} skills (${units.filter(u => u.free).length} free, levels ${level + 1} to ${lv[n - 1] + 1}, ascension ${asc}) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
  // Update seed: from a saved position, 40 skills summoned unseen, then the next 6 entered.
  let located = 0;
  for (let c = 0; c < 10; c++) {
    const cfg = skills(c % 4), seed = BigInt.asUintN(64, 0x5851f42d4c957f2dn * BigInt(c + 7)), level = 5 + c * 3, d = 40 + c * 7;
    const run = summonSkills(cfg, seed, level, 0, Array(30).fill(5), 0.15), recent = run.units.slice(d, d + 6);
    const r = a.petLocate({ pets: cfg, eggs: recent.map(entry), fromSeed: String(seed), limit: 100000, level, progress: 0 });
    assert.ok(r.matches.includes(d), 'place ' + d + ' found: ' + r.matches); if (r.matches.length === 1) located++;
  }
  console.log(`PASS: update seed found the skills at the right place in 10 cases (${located} unique)`);
  // Forecast = the game's loop.
  { const cfg = skills(2), seed = 0x2545f4914f6cdd1dn, f = a.summonForecast(String(seed), cfg, { level: 40, progress: 1, chance: 0.25, batch: 5, ahead: 300 }), g = summonSkills(cfg, seed, 40, 1, Array(70).fill(5), 0.25).units;
    f.forEach((u, i) => { assert.equal(u.rarity, g[i].rarity); assert.equal(u.id, g[i].id); assert.equal(u.free, g[i].free); });
    console.log('PASS: forecast equals the summon loop for 300 skills'); }
  // Plans with x5, x75, x250 only: a budget that is not a multiple of 5 spends the most a mix reaches.
  { const cfg = skills(1), base = { pets: cfg, seed: '987654321987654321', level: 20, progress: 0, chance: 0.2, batch: 5, ahead: 10 };
    for (const [units, objective] of [[23, 'count'], [80, 'rarity'], [403, 'count']]) {
      const p = a.summonPlan({ ...base, units, sizes: [5, 75, 250], objective });
      const spent = p.plan.reduce((s, b) => s + b, 0); assert.equal(spent, units - units % 5); assert.ok(p.plan.every(b => [5, 75, 250].includes(b)));
    }
    console.log('PASS: plans with x5, x75 and x250 spend the budget down to a multiple of 5'); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
