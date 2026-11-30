function prepareTarget(input={}){
 // types: slots to accept (empty = all). stats: chosen substats (order never matters). Up to the item's substat count, the
 // item must carry every chosen one; with more chosen, every substat of the item must be one of them (any combination).
 // perfection (0 to 99): every substat of the item must reach it, as the app counts perfection (getStatPerfection: the
 // value over the stat's upper range).
 const pick=v=>v===''||v==null?null:integer(Number(v),0,12,'Target substat');
 const stats=[...new Set((Array.isArray(input.stats)?input.stats:[input.stat1,input.stat2]).map(pick).filter(k=>k!=null))];
 const types=[...new Set((Array.isArray(input.types)?input.types:[input.type]).filter(t=>t!==''&&t!=null).map(t=>integer(Number(t),0,7,'Equipment type')))];
 const target={minAge:input.minAge===''||input.minAge==null?null:integer(Number(input.minAge),0,AGES.length-1,'Minimum age'),types,query:String(input.query??'').trim().toLowerCase(),stats,perfection:Number(input.perfection??0),certainty:input.certainty==='possible'?'possible':'all'};
 if(!Number.isFinite(target.perfection)||target.perfection<0||target.perfection>99)throw Error('Perfection must be between 0 and 99.');
 if(stats.length===2&&stats.includes(7)&&stats.includes(8))throw Error('Melee Damage and Ranged Damage cannot roll together.');
 for(const k of stats)if(!PRED_CONFIG.rollable.includes(k))throw Error('Target substat is not rollable.');
 return target;
}
function targetDrawMatches(draw,target){return(target.minAge==null||draw.age>=target.minAge)&&(!target.types.length||target.types.includes(draw.type));}
function targetVariantMatches(row,variant,target){
 if(target.query&&!(`${AGES[row.age]} ${TYPES[row.type]} ${variant.name}`).toLowerCase().includes(target.query))return false;
 const count=PRED_CONFIG.statCounts[row.age];
 if(target.stats.length<=count?!target.stats.every(k=>variant.stats.some(s=>s.k===k)):(variant.stats.length<count||!variant.stats.every(s=>target.stats.includes(s.k))))return false;
 return !target.perfection||variant.stats.length>0&&variant.stats.every(s=>s.percent/PRED_CONFIG.statRanges[s.k].upper+1e-9>=target.perfection);
}
function targetMatch(row,target){const matching=row.variants.filter(v=>targetVariantMatches(row,v,target));return{matches:matching.length>0&&(target.certainty==='possible'||matching.length===row.variants.length),possible:matching.length<row.variants.length,matchingVariants:matching.map(v=>v.idx)};}
function impossibleTarget(job,target){
 for(let age=0;age<AGES.length;age++){
  if(target.minAge!=null&&age<target.minAge||!ageIntervals(age,futureLevel(job)).length)continue;
  if((target.stats.length||target.perfection)&&!PRED_CONFIG.statCounts[age])continue;
  if(target.stats.length&&target.stats.length<=2&&PRED_CONFIG.statCounts[age]<target.stats.length)continue;
  for(const group of PRED_CONFIG.items[age]){if(target.types.length&&!target.types.includes(group.type))continue;for(const idx of group.indices){if(group.type===5&&target.stats.length<=PRED_CONFIG.statCounts[age]&&target.stats.includes(PRED_CONFIG.weapons[age+':'+idx]?7:8))continue;const text=`${AGES[age]} ${TYPES[group.type]} ${PRED_CONFIG.names[age+':'+group.type+':'+idx]}`.toLowerCase();if(!target.query||text.includes(target.query))return null;}}
 }
 return 'This target cannot occur at the current forge level under the bundled item tables. Check the age, slot and substats.';
}
