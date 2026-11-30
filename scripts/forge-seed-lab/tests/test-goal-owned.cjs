// Plan from your gear: worn items that fit are kept at forge 0; only the other slots are forged.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=['engine.js','lab-core.js','worker.js','target-core.js','scan-worker.js','goal.js'].map(n=>fs.readFileSync(__dirname+'/../'+n,'utf8')).join('\n');
const context=vm.createContext({structuredClone,performance,setTimeout,postMessage(){}});vm.runInContext(source+'\nglobalThis.api={makeJob,futureSequence,scanCounts,scanImprove};',context);const a=context.api;
const fixture=JSON.parse(fs.readFileSync(__dirname+'/../example.json')),job=a.makeJob({level:fixture.forgeLevel,observations:fixture.observations}),seed='42';
(async()=>{
 // Two future forges of different slots with two substats each: the plan is their four substats.
 const seq=a.futureSequence(seed,job,5000),picked={};for(let r;(r=seq.next());){if(picked[r.type]||r.variants.length!==1||r.variants[0].stats.length!==2)continue;const ks=r.variants[0].stats.map(s=>s.k);if(Object.values(picked).some(p=>p.variants[0].stats.some(s=>ks.includes(s.k))))continue;picked[r.type]=r;if(Object.keys(picked).length===2)break;}
 const types=Object.keys(picked).map(Number),counts={};for(const t of types)for(const s of picked[t].variants[0].stats)counts[s.k]=1;
 const goal={ageSpan:0,priority:'soonest',limit:5000,perfection:0,counts,slots:types.map(t=>({type:t}))};
 const forged=await a.scanCounts({startSeed:seed,job,goal});assert.ok(forged.found);assert.ok(forged.slots.every(s=>!s.pick.keep&&s.pick.roll>0));
 // Wear the first one: that slot is kept at forge 0, the other is still forged.
 const own=r=>({age:r.age,idx:r.variants[0].idx,name:r.variants[0].name,stats:r.variants[0].stats.map(s=>({k:s.k,percent:+s.percent.toFixed(2)}))});
 const half=await a.scanCounts({startSeed:seed,job,goal:{...goal,owned:{[types[0]]:own(picked[types[0]])}}});
 const byType=t=>half.slots.find(s=>s.type===t).pick;assert.ok(half.found);assert.equal(byType(types[0]).keep,true);assert.equal(byType(types[0]).roll,0);assert.ok(!byType(types[1]).keep);assert.equal(JSON.stringify(half.owned),JSON.stringify([types[0]]));
 // Wearing both: nothing to forge.
 const all=await a.scanCounts({startSeed:seed,job,goal:{...goal,owned:Object.fromEntries(types.map(t=>[t,own(picked[t])]))}});assert.ok(all.found);assert.ok(all.slots.every(s=>s.pick.keep));
 // A worn item below the perfection does not count.
 const weak={...own(picked[types[0]])};weak.stats=weak.stats.map(s=>({...s,percent:0.0001}));
 const low=await a.scanCounts({startSeed:seed,job,goal:{...goal,perfection:1,owned:{[types[0]]:weak}}});assert.equal(JSON.stringify(low.owned),'[]');
 // Improve: candidates in forge order; a forge is dropped only when an earlier kept one of the same slot, age and item
 // has the same substats each at least as high. Checked against every forge of the window.
 const imp=await a.scanImprove({startSeed:seed,job,goal:{slots:[0,5],ageSpan:0,limit:20000}});const rolls=imp.candidates.map(c=>c.roll);assert.deepEqual([...rolls],[...rolls].sort((x,y)=>x-y));
 const kept=new Set(rolls),seen=[],every=a.futureSequence(seed,job,20000);const key=(t,age,v)=>t+':'+age+':'+v.idx+':'+v.stats.map(s=>s.k).sort((x,y)=>x-y).join(',');
 for(let r;(r=every.next());){if(![0,5].includes(r.type))continue;const dom=r.variants.every(v=>seen.some(o=>o.key===key(r.type,r.age,v)&&v.stats.every(s=>o.stats.some(x=>x.k===s.k&&x.percent>=s.percent-1e-9))));assert.equal(kept.has(r.roll),!dom,'forge '+r.roll);if(!dom)for(const v of r.variants)seen.push({key:key(r.type,r.age,v),stats:v.stats});}
 console.log('PASS: worn items kept at forge 0 when they fit, the rest forged, nothing to forge when all fit, weak items not kept; improve candidates pruned only when dominated');
})().catch(e=>{console.error(e);process.exitCode=1;});
