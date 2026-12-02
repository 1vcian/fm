function nativeInput(input){
 applyModel(input.model??{version:'legacy211',ascension:0});
 integer(Number(input.forgeLevel??input.level),1,modelForgeCap(),'Forge level');
 if(input.searchSeconds!=null)integer(Number(input.searchSeconds),10,3600,'Search seconds');
 if(!Array.isArray(input.observations)||input.observations.length<1||input.observations.length>100)throw Error('Enter 1 to 100 rolls.');
 input.observations.forEach((o,i)=>{if(o.skip)return;try{for(const s of o.stats??[])s.percent=String(s.percent??'').replace(',','.');const prepared=prepareObservation(o);if(prepared.stats.some(s=>s.k===7)&&prepared.stats.some(s=>s.k===8))throw Error('Melee Damage and Ranged Damage cannot roll together.');if(o.type===5&&String(o.idx)!==''){const ranged=PRED_CONFIG.weapons[o.age+':'+o.idx];if(prepared.stats.some(s=>s.k===(ranged?7:8)))throw Error('This damage substat cannot roll on the selected weapon.');}if((PRED_CONFIG.ageUnlockAscension?.[o.age]??0)>activeModel.ascension)throw Error('This age is locked at the selected forge ascension.');}catch(e){throw Error('Roll #'+(i+1)+': '+e.message);}});
 return input;
}
onmessage=async({data})=>{try{
 if(data.modelData)MODEL_CONFIGS[data.modelData.version]=data.modelData;
 if(data.kind==='validate'){nativeInput(data.input);postMessage({kind:'validated',input:data.input});return;}
 if(data.kind==='hammer'){applyModel(data.model);postMessage({kind:'hammer-done',value:calculateHammerValue(data.hammers,data.forgeLevel,data.caps,data.sellBonus,data.freeChance)});return;}
 if(data.kind==='locate'){postMessage(await locateForges(data));return;}
 if(data.kind==='export'){applyModel(data.job.model);postMessage(await exportFuture(data));return;}
 if(data.kind==='scan'){applyModel(data.job.model);postMessage(await scanFuture(data));return;}
 // A seed entered by hand: the game's current ForgeSeed (the next unrolled forge). No forges are needed: the job has none.
 if(data.kind==='manual'){applyModel(data.model)
const level=integer(Number(data.forgeLevel),1,modelForgeCap(),'Forge level'),text=String(data.seed??'').trim()
if(!/^(?:\d{1,20}|0x[0-9a-f]{1,16})$/i.test(text))throw Error('Enter the seed as a whole number (or 0x hex).')
const value=BigInt(text);if(value>=(1n<<64n))throw Error('The seed is a 64-bit number: at most 18446744073709551615.')
// The engine walks from a first entered forge: one unseen forge one seed before makes the next forge use exactly this seed.
const start=String(BigInt.asUintN(64,value-1n)),job={forgeLevel:level-1,observations:[{skip:true}],method:'bonuses',model:modelIdentity()}
postMessage({kind:'ready',job})
postMessage({kind:'done',complete:true,count:1,manual:true,seeds:[start],projections:[{startSeed:start,next:nextRoll(start,job)}],reason:'Seed entered by hand. Check the next item against a fresh in-game forge.'})
return
}
 // The next forge from a known seed at a forecast forge level (job.futureLevel); the entered forges keep job.forgeLevel.
 if(data.kind==='project'){applyModel(data.job.model);postMessage({kind:'projected',futureLevel:data.job.futureLevel,next:nextRoll(data.startSeed,data.job)});return;}
 if(data.kind==='pets'){applyModel(data.model);postMessage(await recoverPets(data,m=>postMessage(m)));return;}
 if(data.kind==='pets-forecast'){applyModel(data.model);postMessage(petForecast(data));return;}
 if(data.kind==='pets-locate'){applyModel(data.model);postMessage(petLocate(data,m=>postMessage(m)));return;}
 if(data.kind==='summon-plan'){applyModel(data.model);postMessage(summonPlan(data));return;}
 if(data.kind==='summon-hunt'){applyModel(data.model);postMessage(summonHunt(data));return;}
 if(data.kind==='improve'){applyModel(data.job.model);postMessage(await scanImprove(data));return;}
 if(data.kind==='goal'){applyModel(data.job.model);postMessage(await (data.goal?.counts?scanCounts(data):scanGoal(data)));return;}
 const input=nativeInput(data.input),job=makeJob({model:input.model,level:input.forgeLevel,observations:input.observations,method:input.method});
 postMessage({kind:'ready',job});
 if(job.observations.some(o=>!o.skip&&o.stats.some(s=>{const [lo,hi]=numericIntervals(s);return lo>hi;}))){
  postMessage({kind:'done',complete:true,count:0,seeds:[],projections:[],reason:'No match in the bundled model. At least one entered substat falls outside its modeled range.'});return;
 }
 if(job.method==='levels'){importScripts('predictor-solver.js');postMessage(await recoverLevels(job,m=>postMessage(m)));}
 else postMessage(await recover(job,m=>postMessage(m)));
 }catch(e){postMessage({kind:'error',message:e.message,complete:false});}};
