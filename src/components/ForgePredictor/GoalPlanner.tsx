import { useEffect, useMemo, useRef, useState } from 'react';
import { Target, StopCircle, Check, AlertTriangle, Download, GitCompare } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useComparison } from '../../context/ComparisonContext';
import { useProfile } from '../../context/ProfileContext';
import type { ItemSlot, UserProfile } from '../../types/Profile';
import { Button } from '../UI/Button';
import { ItemThumbnail } from './ItemPicker';
import { SLOTS, STAT_IDS, gamePercent, statCount, statName } from './model';
import { loadAimTarget } from '../../utils/substatStatus';
import { cn, getAgeBgStyle, getAgeIconStyle } from '../../lib/utils';
import { resolveTextureVersion } from '../../utils/ascensionUtils';
import { applyTreeMode, useStatLibraries } from '../../hooks/useGlobalStats';
import { useTreeMode } from '../../context/TreeModeContext';
import { StatEngine } from '../../utils/statEngine';

const newWorker = () => new Worker(`${import.meta.env.BASE_URL}forge-seed-lab/predictor-worker.js`);
const chip = 'rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors';
const on = 'border-accent-primary bg-accent-primary/10 text-text-primary';
const off = 'border-border text-text-secondary hover:text-text-primary hover:border-white/30';
const label = 'text-[11px] font-bold uppercase tracking-wider text-text-muted';
const SPANS = [{ span: 1, name: 'Top age only' }, { span: 2, name: 'Top 2 ages' }, { span: 3, name: 'Top 3 ages' }, { span: 0, name: 'Any age' }];
const DEPTHS = [200000, 1000000, 5000000];
/** SLOTS index as the profile's item key. */
const PROFILE_SLOT: (keyof UserProfile['items'])[] = ['Helmet', 'Body', 'Gloves', 'Necklace', 'Ring', 'Weapon', 'Shoe', 'Belt'];
type Weapon = 'any' | 'ranged' | 'melee';
type Metric = 'dps' | 'all';
/** The numbers "Improve my gear" compares, from the profile's stat engine (as the Real-Time Metrics card). */
type Scores = { dps: number; hp: number; heal: number; power: number };
const METRICS: { id: Metric; name: string; hint: string }[] = [
    { id: 'dps', name: 'DPS', hint: 'Real-time total DPS goes up.' },
    { id: 'all', name: 'Everything', hint: 'DPS, health and healing per second: none goes down and at least one goes up.' },
];
const rel = (a: number, b: number) => b > 0 ? a / b - 1 : a > 0 ? 1 : 0;
/** How much better `c` is than `base` for the metric, or null when it is not better. */
function gain(c: Scores, base: Scores, metric: Metric): number | null {
    const eps = 1e-9;
    if (metric === 'dps') return c.dps > base.dps * (1 + eps) ? rel(c.dps, base.dps) : null;
    // None of the three goes down, at least one goes up. The gain adds the relative DPS, health and healing gains;
    // healing from none to some counts as a tiny gain (a ratio to zero is not a size).
    const parts = [rel(c.dps, base.dps), rel(c.hp, base.hp), base.heal > 0 ? rel(c.heal, base.heal) : c.heal > 0 ? 1e-6 : 0];
    if (c.dps < base.dps * (1 - eps) || c.hp < base.hp * (1 - eps) || c.heal < base.heal * (1 - eps) || !parts.some(x => x > eps)) return null;
    return parts.reduce((n, x) => n + Math.max(0, x), 0);
}

interface Props {
    config: any;
    ascension: number;
    version: string;
    forgeLevel: string | number;
    startSeed: string | null;
    job: any;
    artwork: (age: number, type: number, idx: number, config: any) => string | null;
}

function Choice<T extends string | number>({ value, options, onChange }: { value: T; options: { id: T; name: string; hint?: string }[]; onChange: (v: T) => void }) {
    return <div className="flex flex-wrap gap-1.5">{options.map(o => <button key={String(o.id)} onClick={() => onChange(o.id)} aria-pressed={value === o.id} className={cn(chip, value === o.id ? on : off)}>{o.name}{o.hint && <span className="ml-1 text-text-muted font-normal">{o.hint}</span>}</button>)}</div>;
}

export function GoalPlanner({ config, ascension, version, forgeLevel, startSeed, job, artwork }: Props) {
    const texture = resolveTextureVersion(version === 'legacy211' ? '2026_10_27_09_45' : version);
    const [mode, setMode] = useState<'build' | 'item' | 'improve'>('build');
    const [metric, setMetric] = useState<Metric>('dps');
    // Improve my gear: per slot, the forges that beat the worn item, each better than the earlier ones.
    const [improve, setImprove] = useState<{ done: number; total: number; base: Scores | null; slots: Record<number, any[]> } | null>(null);
    const evalRun = useRef(0);
    const [slots, setSlots] = useState<number[]>([0, 1, 2, 3, 4, 5, 6, 7]);
    const [slot, setSlot] = useState(5);
    // Full build: how many items carry each substat (one per item at most; every item has perItem substats).
    const [counts, setCounts] = useState<Record<number, number>>({});
    const [itemStats, setItemStats] = useState<number[]>([]);
    const [weapon, setWeapon] = useState<Weapon>('any');
    const [perfection, setPerfection] = useState(80);
    // Per-substat perfection overrides, and the build imported from "Aim for" (how many times each substat appears in it).
    const [perfBy, setPerfBy] = useState<Record<number, number>>({});
    const [aim, setAim] = useState<{ name: string; rolls: Record<number, number> } | null>(null);
    const saved = useMemo(() => loadAimTarget(), []);
    const [span, setSpan] = useState(2);
    const [priority, setPriority] = useState<'age' | 'soonest'>('age');
    const [depth, setDepth] = useState(1000000);
    // Start from your gear: the items you wear (profile) count as already reached when they fit the plan.
    const [fromGear, setFromGear] = useState(false);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<any>(null);
    const [error, setError] = useState('');
    const worker = useRef<Worker | null>(null);
    useEffect(() => () => worker.current?.terminate(), []);
    const navigate = useNavigate();
    const { profile } = useProfile();
    const { enterCompareMode, updateTestItem } = useComparison();

    // Compare Build: your current gear on one side, the found items on the Test side. A found item keeps the level and
    // skin of the item you wear in that slot (the forged level is not part of the plan).
    function compareWithMine(list: { type: number; pick: any }[] = steps) {
        enterCompareMode();
        for (const st of list) {
            const key = PROFILE_SLOT[st.type], worn = profile.items[key], v = st.pick.variants[0];
            const item: ItemSlot = { age: st.pick.age, idx: v.idx, level: worn?.level ?? 1, rarity: worn?.rarity ?? 'Common',
                secondaryStats: v.stats.map((x: any) => ({ statId: STAT_IDS[x.k], value: Number(gamePercent(x.percent)) })), ...(worn?.skin ? { skin: worn.skin } : {}) };
            updateTestItem(key, item);
        }
        navigate('/');
    }

    // Ages this forge level can drop, with their chance per forge (ItemAgeDropChancesLibrary row).
    const row = config.probabilities[String(Number(forgeLevel) - 1)] ?? {};
    const ages = config.ageNames.map((name: string, a: number) => ({ a, name, p: Number(row['Age' + a] ?? 0) })).filter((x: any) => x.p > 0 && (config.ageUnlockAscension?.[x.a] ?? 0) <= ascension);
    const top = ages.length ? ages[ages.length - 1].a : 0;
    const accepted = ages.filter((x: any) => span === 0 || x.a > top - span);
    const perItem = statCount(config, ascension, top);
    const rollable: number[] = config.rollable;
    const pct = (p: number) => p >= 0.1 ? `${+(p * 100).toFixed(1)}%` : p >= 0.001 ? `${+(p * 100).toFixed(2)}%` : `${+(p * 100).toPrecision(2)}%`;

    const toggle = (list: number[], k: number, set: (v: number[]) => void, max = Infinity) => set(list.includes(k) ? list.filter(x => x !== k) : list.length >= max ? list : [...list, k]);
    const meleeRanged = (k: number, chosen: number[]) => (k === 7 && chosen.includes(8)) || (k === 8 && chosen.includes(7));
    const usesWeapon = mode === 'build' ? slots.includes(5) : mode === 'item' && slot === 5;

    // Your worn items by SLOTS index, as the worker reads them: age, idx, name and substats (value as shown, in %).
    const owned = useMemo(() => {
        const out: Record<number, any> = {};
        SLOTS.forEach((_, t) => {
            const it = profile.items[PROFILE_SLOT[t]]; if (!it) return;
            const stats = (it.secondaryStats ?? []).map(x => ({ k: STAT_IDS.indexOf(x.statId), percent: Math.abs(Number(x.value)) })).filter(x => x.k >= 0);
            out[t] = { age: it.age, idx: it.idx, name: config.names[`${it.age}:${t}:${it.idx}`] ?? SLOTS[t], stats };
        });
        return out;
    }, [profile.items, config]);
    // How many times each substat is on your active pets and mount (profile): shown next to the sliders, not counted.
    const companions = useMemo(() => {
        const n: Record<number, number> = {};
        for (const unit of [...(profile.pets?.active ?? []), profile.mount?.active].filter(Boolean)) for (const x of unit!.secondaryStats ?? []) { const k = STAT_IDS.indexOf(x.statId); if (k >= 0) n[k] = (n[k] ?? 0) + 1; }
        return n;
    }, [profile.pets, profile.mount]);

    const goal = useMemo(() => {
        const base = { ageSpan: span, priority, limit: depth, perSlot: 3 };
        const weaponFor = (t: number) => t === 5 ? weapon : 'any';
        if (mode === 'build') return { ...base, counts, weapon, perfection, perfectionBy: perfBy, slots: slots.map(t => ({ type: t })), ...(fromGear ? { owned } : {}) };
        return { ...base, slots: [{ type: slot, weapon: weaponFor(slot), allowed: itemStats, required: itemStats, perfection, perfectionBy: perfBy }] };
    }, [mode, slots, slot, counts, itemStats, weapon, perfection, perfBy, span, priority, depth, fromGear, owned]);

    // "Aim for" target: its item-rollable substats with their counts (at most one per item) and perfection (at most 99%).
    function importAim() {
        if (!saved) return;
        const rolls: Record<number, number> = {}, by: Record<number, number> = {};
        for (const r of saved.stats) {
            const k = STAT_IDS.indexOf(r.statId);
            if (k < 0 || !rollable.includes(k)) continue;
            rolls[k] = Math.min(r.rolls, slots.length);
            by[k] = Math.min(99, Math.floor(r.perfection));
        }
        setMode('build'); setCounts(rolls); setPerfBy(by); setAim({ name: saved.name, rolls }); setResult(null);
    }
    const perfectionOf = (s: any) => s.percent / config.statRanges[s.k].upper;
    const capacity = perItem * slots.length;
    const placed = Object.values(counts).reduce((n, c) => n + c, 0);
    const setCount = (k: number, n: number) => { const room = capacity - (placed - (counts[k] ?? 0)); setCounts({ ...counts, [k]: Math.max(0, Math.min(n, slots.length, room)) }); };

    const problem = !startSeed ? 'Recover your seed first (Recover seed tab).'
        : mode !== 'item' && !slots.length ? 'Choose at least one slot.'
        : mode === 'build' && placed !== capacity ? `Place ${capacity} substats (${perItem} per item): ${placed < capacity ? `${capacity - placed} left` : `${placed - capacity} too many`}.`
        : mode === 'item' && itemStats.length !== perItem ? `Choose the ${perItem} substats you want on the item.`
        : '';

    function stop() { worker.current?.terminate(); worker.current = null; evalRun.current++; setBusy(false); }
    // Score the candidates with the stat engine: the worn item of the slot swapped for the forged one (keeping its
    // level, rarity and skin, as Compare with my build does). With several possible items (hidden rotation) a forge
    // counts with its worst one, so a listed gain holds whichever item the game gives.
    const { treeMode } = useTreeMode();
    const { libs } = useStatLibraries();
    function forgedItem(t: number, age: number, v: any): ItemSlot {
        const worn = profile.items[PROFILE_SLOT[t]];
        return { age, idx: v.idx, level: worn?.level ?? 1, rarity: worn?.rarity ?? 'Common', secondaryStats: v.stats.map((x: any) => ({ statId: STAT_IDS[x.k], value: Number(gamePercent(x.percent)) })), ...(worn?.skin ? { skin: worn.skin } : {}) };
    }
    function evaluate(candidates: any[], chosenMetric: Metric) {
        const run = ++evalRun.current, base = applyTreeMode(profile, treeMode, libs);
        const score = (p: UserProfile): Scores => { const st: any = new StatEngine(p, libs).calculate(); return { dps: st.realTotalDps, hp: st.totalHealth, heal: st.realTotalHps, power: st.power }; };
        const baseScores = score(base), found: Record<number, any[]> = {};
        let i = 0;
        setImprove({ done: 0, total: candidates.length, base: baseScores, slots: {} });
        const step = () => {
            if (evalRun.current !== run) return;
            const end = Math.min(i + 40, candidates.length);
            for (; i < end; i++) {
                const c = candidates[i], key = PROFILE_SLOT[c.type];
                const all = c.variants.map((v: any) => score({ ...base, items: { ...base.items, [key]: forgedItem(c.type, c.age, v) } }));
                const worst: Scores = { dps: Math.min(...all.map((x: Scores) => x.dps)), hp: Math.min(...all.map((x: Scores) => x.hp)), heal: Math.min(...all.map((x: Scores) => x.heal)), power: Math.min(...all.map((x: Scores) => x.power)) };
                const g = gain(worst, baseScores, chosenMetric);
                if (g == null) continue;
                // Candidates come in forge order: keep one only when it beats every earlier one of its slot.
                const list = found[c.type] ??= [];
                if (list.length && g <= list[list.length - 1].gain) continue;
                list.push({ ...c, certain: true, others: 0, gain: g, scores: worst });
            }
            setImprove({ done: i, total: candidates.length, base: baseScores, slots: { ...found } });
            if (i < candidates.length) setTimeout(step, 0); else setBusy(false);
        };
        setTimeout(step, 0);
    }
    function search() {
        if (problem) return;
        stop(); setError(''); setResult(null); setBusy(true);
        const w = newWorker(); worker.current = w;
        w.onmessage = ({ data: r }) => {
            if (worker.current !== w) return;
            if (r.kind === 'error') { setError(r.message); stop(); return; }
            if (r.kind === 'goal-progress' || r.kind === 'goal-done') setResult(r);
            if (r.kind === 'goal-done') stop();
            if (r.kind === 'improve-done') { setResult(r); worker.current?.terminate(); worker.current = null; evaluate(r.candidates, metric); }
        };
        w.onerror = e => { setError(e.message || 'Worker failed.'); stop(); };
        setImprove(null);
        if (mode === 'improve') w.postMessage({ kind: 'improve', startSeed, job, goal: { slots, ageSpan: span, limit: depth }, modelData: config });
        else w.postMessage({ kind: 'goal', startSeed, job, goal, modelData: config });
    }

    // A plan already on screen follows the forecast forge level: moving the level slider replans it.
    const planned = useRef(false);
    useEffect(() => { planned.current = Boolean(result) || busy; }, [result, busy]);
    useEffect(() => { if (!planned.current || problem) return; const t = setTimeout(search, 300); return () => clearTimeout(t); }, [job]);

    const fmtGain = (g: number) => `+${(g * 100).toFixed(g < 0.001 ? 3 : 2)}%`;
    const delta = (a: number, b: number) => { if (!(b > 0)) return a > 0 ? `from 0 to ${Math.round(a).toLocaleString()}` : 'none'; const r = rel(a, b) * 100; return `${r >= 0 ? '+' : ''}${r.toFixed(Math.abs(r) < 0.1 ? 3 : 2)}%`; };
    function improveView() {
        const imp = improve!, base = imp.base!, bestPicks = slots.filter(t => imp.slots[t]?.length).map(t => ({ type: t, pick: imp.slots[t][imp.slots[t].length - 1] }));
        const evaluating = imp.done < imp.total;
        return <div className="space-y-3">
            <div className="text-[11px] text-text-muted">{evaluating ? `Scoring ${imp.done.toLocaleString()} of ${imp.total.toLocaleString()} candidate forges with the stat engine` : `${imp.total.toLocaleString()} candidate forges scored`}. Now: {Math.round(base.dps).toLocaleString()} DPS, {Math.round(base.hp).toLocaleString()} health, {Math.round(base.heal).toLocaleString()} healing per second.</div>
            {!evaluating && <div className={cn('rounded-xl border p-3 text-sm flex flex-wrap items-center justify-between gap-2', bestPicks.length ? 'border-green-500/40 bg-green-500/5' : 'border-amber-500/40 bg-amber-500/5')}>
                <span>{bestPicks.length ? <><span className="font-semibold">{bestPicks.length} of {slots.length} slots</span> can get better within {result.scanned.toLocaleString()} forges.</> : `Nothing beats your gear within ${result.scanned.toLocaleString()} forges. Accept more ages or search further.`}</span>
                {bestPicks.length > 0 && <Button size="sm" variant="secondary" onClick={() => compareWithMine(bestPicks)} title="Opens Compare Build: your gear against the best forge of every slot"><GitCompare size={14} className="mr-1" />Compare the best with my build</Button>}
            </div>}
            {slots.map(t => {
                const list = imp.slots[t] ?? [], worn = profile.items[PROFILE_SLOT[t]];
                return <div key={t} className="rounded-xl border border-border bg-bg-input p-3 space-y-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-2"><span className="font-semibold">{SLOTS[t]}</span><span className="text-[11px] text-text-muted">{worn ? `Now: ${config.names[`${worn.age}:${t}:${worn.idx}`] ?? SLOTS[t]} · ${worn.secondaryStats.map(x => `${statName(STAT_IDS.indexOf(x.statId))} ${x.value}%`).join(', ') || 'no substats'}` : 'Nothing worn'}</span></div>
                    {!list.length ? <p className="text-xs text-text-muted">{evaluating ? 'Scoring…' : 'No better item found.'}</p> : <ol className="space-y-2">{list.map((m: any) => <li key={m.roll} className="rounded-lg border border-border p-2 space-y-1">
                        <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs"><span className="font-semibold text-accent-primary">Forge #{m.roll.toLocaleString()} · {fmtGain(m.gain)}{metric === 'all' ? ' combined' : ' DPS'}</span><span className="text-text-muted">DPS {delta(m.scores.dps, base.dps)} · health {delta(m.scores.hp, base.hp)} · healing {delta(m.scores.heal, base.heal)}</span></div>
                        {matchCard(m, true)}
                    </li>)}</ol>}
                    {list.length > 1 && <p className="text-[11px] text-text-muted">Each forge listed is better than the ones before it: take the first for a quick gain, a later one for a bigger one.</p>}
                </div>;
            })}
        </div>;
    }
    const reached = (result?.slots ?? []).filter((s: any) => s.pick).sort((a: any, b: any) => a.pick.roll - b.pick.roll);
    const kept = reached.filter((s: any) => s.pick.keep), steps = reached.filter((s: any) => !s.pick.keep);
    const missing = (result?.slots ?? []).filter((s: any) => !s.pick);
    const last = steps.length ? steps[steps.length - 1].pick.roll : 0;

    const statLine = (s: any) => <span key={s.k} className="inline-flex items-baseline gap-1 mr-3"><span className="text-text-secondary">{statName(s.k)}</span><span className="font-semibold">{gamePercent(s.percent)}%</span><span className="text-[10px] text-text-muted">{Math.floor(perfectionOf(s))}% perfect</span></span>;
    const matchCard = (m: any, compact = false) => {
        const kinds = m.type === 5 ? [...new Set(m.variants.map((v: any) => config.weapons?.[`${m.age}:${v.idx}`]))] : [];
        return (
            <div className="flex items-start gap-3 min-w-0">
                <span className="rounded-lg shrink-0" style={getAgeBgStyle(m.age)}><ItemThumbnail size={compact ? 'w-10 h-10' : 'w-14 h-14'} src={artwork(m.age, m.type, m.variants[0].idx, config)} name={m.variants[0].name} /></span>
                <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 text-sm">
                        <span className="font-semibold">{SLOTS[m.type]}</span>
                        <span className="text-xs text-text-muted flex items-center gap-1"><span style={getAgeIconStyle(m.age, 14, texture)} />{config.ageNames[m.age]}</span>
                        {kinds.length === 1 && <span className="text-[10px] uppercase tracking-wider text-accent-primary">{kinds[0] ? 'Ranged' : 'Melee'}</span>}
                    </div>
                    <div className="text-xs">{m.variants[0].stats.map(statLine)}</div>
                    <div className="text-[11px] text-text-muted">{m.variants.map((v: any) => v.name).join(' or ')}</div>
                    {!m.certain && <div className="text-[11px] text-amber-400 flex items-center gap-1"><AlertTriangle size={12} />Only if the hidden rotation gives one of these items ({m.others} other {m.others === 1 ? 'item does' : 'items do'} not fit)</div>}
                </div>
            </div>
        );
    };

    return (
        <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-semibold flex items-center gap-2"><Target size={18} className="text-accent-primary" />Plan your gear</h2>
                <div className="flex flex-wrap items-center gap-2">
                    {saved && <Button variant="secondary" size="sm" onClick={importAim} title="Use the build you picked with Aim for (Preset Builds or your profile), then change anything here"><Download size={14} className="mr-1" />Import "{saved.name}"</Button>}
                    <Choice value={mode} onChange={v => { setMode(v); setResult(null); }} options={[{ id: 'build', name: 'Full build' }, { id: 'item', name: 'One item' }, { id: 'improve', name: 'Improve my gear' }]} />
                </div>
            </div>

            <div className="grid lg:grid-cols-2 gap-5">
                <div className="space-y-4">
                    {mode !== 'item' ? (
                        <div className="space-y-2">
                            <div className={label}>Slots</div>
                            <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5">
                                {SLOTS.map((name, t) => {
                                    const first = (config.items[top] ?? []).find((g: any) => g.type === t)?.indices?.[0];
                                    return <button key={t} onClick={() => toggle(slots, t, setSlots)} aria-pressed={slots.includes(t)} className={cn('rounded-xl border p-1.5 flex flex-col items-center gap-1', slots.includes(t) ? 'border-accent-primary bg-accent-primary/10' : 'border-border opacity-50 hover:opacity-100')}>
                                        <ItemThumbnail size="w-9 h-9" src={first == null ? null : artwork(top, t, first, config)} name={name} /><span className="text-[10px] text-text-secondary">{name}</span>
                                    </button>;
                                })}
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-2">
                            <div className={label}>Item</div>
                            <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5">
                                {SLOTS.map((name, t) => {
                                    const first = (config.items[top] ?? []).find((g: any) => g.type === t)?.indices?.[0];
                                    return <button key={t} onClick={() => setSlot(t)} aria-pressed={slot === t} className={cn('rounded-xl border p-1.5 flex flex-col items-center gap-1', slot === t ? 'border-accent-primary bg-accent-primary/10' : 'border-border hover:bg-white/5')}>
                                        <ItemThumbnail size="w-9 h-9" src={first == null ? null : artwork(top, t, first, config)} name={name} /><span className="text-[10px] text-text-secondary">{name}</span>
                                    </button>;
                                })}
                            </div>
                        </div>
                    )}

                    {mode === 'build' && (
                        <label className="flex items-start gap-2 text-sm cursor-pointer">
                            <input type="checkbox" checked={fromGear} onChange={e => { setFromGear(e.target.checked); setResult(null); }} className="mt-1" />
                            <span><span className="font-semibold">Start from my current gear</span><span className="block text-[11px] text-text-muted">The items you wear (your profile) stay when they fit the plan: their substats, the perfection and the accepted ages. Only the other slots are forged. {Object.keys(owned).length} of 8 slots have an item.</span></span>
                        </label>
                    )}

                    {mode === 'improve' ? (
                        <div className="space-y-2">
                            <div className={label}>Better means</div>
                            <Choice<Metric> value={metric} onChange={m => { setMetric(m); setResult(null); setImprove(null); }} options={METRICS.map(m => ({ id: m.id, name: m.name }))} />
                            <p className="text-[11px] text-text-muted">{METRICS.find(m => m.id === metric)!.hint} Calculated like your profile stats (same tree setting), swapping one item at a time: the forged item keeps the level, rarity and skin of the one you wear. Gains of different slots add up only roughly.</p>
                        </div>
                    ) : mode === 'build' ? (
                        <div className="space-y-2">
                            <div className="flex items-baseline justify-between gap-2">
                                <div className={label}>Substats in the build</div>
                                <span className={cn('text-xs font-semibold', placed === capacity ? 'text-green-400' : 'text-amber-300')}>{placed} / {capacity} placed</span>
                            </div>
                            <p className="text-[11px] text-text-muted">Each slider is how many items carry that substat: {perItem} per item, each substat once per item at most.</p>
                            <div className="rounded-xl border border-border divide-y divide-border">
                                {rollable.map(k => {
                                    const n = counts[k] ?? 0;
                                    return (
                                        <div key={k} className={cn('flex items-center gap-2 px-2.5 py-1.5 text-xs', !n && 'opacity-60')}>
                                            <span className={cn('w-32 shrink-0 truncate', n ? 'text-text-primary font-semibold' : 'text-text-secondary')}>{statName(k)}</span>
                                            <input type="range" min={0} max={slots.length} step={1} value={n} onChange={e => setCount(k, Number(e.target.value))}
                                                className="flex-1 min-w-0 accent-amber-500" aria-label={`${statName(k)} items`} />
                                            <span className="w-14 text-right font-semibold">{n} / {slots.length}</span>
                                            {companions[k] ? <span className="text-[10px] text-text-muted w-20 hidden sm:inline" title="On your active pets and mount (profile). Not counted in the plan.">+{companions[k]} on pets/mount</span> : null}
                                            {aim?.rolls[k] != null && <span className="text-[10px] text-text-muted w-16 hidden sm:inline">{aim.rolls[k]}x in "Aim"</span>}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-2">
                            <div className={label}>The {perItem} substats you want ({itemStats.length}/{perItem})</div>
                            <div className="flex flex-wrap gap-1.5">
                                {rollable.map(k => {
                                    const selected = itemStats.includes(k);
                                    const blocked = !selected && (meleeRanged(k, itemStats) || itemStats.length >= perItem);
                                    return <button key={k} disabled={blocked} onClick={() => toggle(itemStats, k, setItemStats, perItem)} aria-pressed={selected}
                                        className={cn(chip, selected ? on : off, 'disabled:opacity-30 disabled:pointer-events-none')}>{selected && <Check size={11} className="inline mr-1 -mt-0.5" />}{statName(k)}</button>;
                                })}
                            </div>
                        </div>
                    )}

                    {usesWeapon && (
                        <div className="space-y-2">
                            <div className={label}>Weapon</div>
                            <Choice<Weapon> value={weapon} onChange={setWeapon} options={[{ id: 'any', name: 'Any' }, { id: 'ranged', name: 'Ranged' }, { id: 'melee', name: 'Melee' }]} />
                        </div>
                    )}
                </div>

                <div className="space-y-4">
                    {mode !== 'improve' && <div className="space-y-2">
                        <div className="flex items-baseline justify-between"><span className={label}>Minimum perfection</span><span className="text-sm font-semibold text-accent-primary">{perfection}%</span></div>
                        <input type="range" min={0} max={99} value={perfection} onChange={e => { setPerfection(Number(e.target.value)); setPerfBy({}); }} className="w-full accent-amber-500" aria-label="Minimum perfection" />
                        <p className="text-[11px] text-text-muted">Every substat must reach this share of its maximum, as the profile counts perfection.</p>
                    </div>}

                    <div className="space-y-2">
                        <div className={label}>Ages</div>
                        <Choice value={span} onChange={setSpan} options={SPANS.map(s => ({ id: s.span, name: s.name }))} />
                        <div className="flex flex-wrap gap-1.5">
                            {accepted.map((x: any) => <span key={x.a} className="inline-flex items-center gap-1 rounded-md bg-white/5 px-2 py-0.5 text-[11px]" style={getAgeBgStyle(x.a)}><span style={getAgeIconStyle(x.a, 14, texture)} />{x.name}<span className="text-text-muted">{pct(x.p)} per forge</span></span>)}
                        </div>
                    </div>

                    {mode !== 'improve' && <div className="space-y-2">
                        <div className={label}>Priority</div>
                        <Choice value={priority} onChange={setPriority} options={[{ id: 'age', name: 'Highest age first' }, { id: 'soonest', name: 'Soonest' }]} />
                        <p className="text-[11px] text-text-muted">{priority === 'age' ? 'Each slot takes the highest accepted age found within the search, then the earliest forge of that age.' : 'Each slot takes the earliest forge that fits, in any accepted age.'}</p>
                    </div>}

                    <div className="space-y-2">
                        <div className={label}>Search up to</div>
                        <Choice value={depth} onChange={setDepth} options={DEPTHS.map(d => ({ id: d, name: `${d.toLocaleString()} forges` }))} />
                    </div>
                </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
                <Button onClick={search} disabled={!!problem || busy}><Target size={15} className="mr-1" />Find the steps</Button>
                {busy && <Button variant="ghost" onClick={stop}><StopCircle size={15} className="mr-1" />Stop</Button>}
                {problem && <span className="text-xs text-text-muted">{problem}</span>}
            </div>
            {error && <p className="rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-sm text-red-300">{error}</p>}

            {result && (
                <div className="space-y-4">
                    <div className="space-y-1">
                        <div className="h-2 w-full overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-accent-primary transition-[width] duration-200" style={{ width: `${Math.min(100, result.scanned / result.limit * 100).toFixed(1)}%` }} /></div>
                        <div className="flex justify-between text-[11px] text-text-muted"><span>{busy ? 'Searching' : 'Done'} · {result.scanned.toLocaleString()} future forges checked</span><span>{Math.round(result.elapsed / 1000)} s</span></div>
                    </div>

                    {result.mode === 'improve' && improve && improveView()}
                    {!busy && result.mode !== 'improve' && (
                        <div className={cn('rounded-xl border p-3 text-sm', missing.length ? 'border-amber-500/40 bg-amber-500/5' : 'border-green-500/40 bg-green-500/5')}>
                            {result.found && steps.length === 0 && kept.length > 0 && <div><span className="font-semibold">Your current gear already fits.</span> No forges needed.</div>}
                            {steps.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2"><span><span className="font-semibold">{reached.length === 1 ? 'Reached' : `${reached.length} of ${result.slots.length} slots reached`}</span> in {last.toLocaleString()} {last === 1 ? 'forge' : 'forges'} from now{kept.length > 0 && `, keeping ${kept.length} of your ${kept.length === 1 ? 'item' : 'items'}`}.</span>
                                <Button size="sm" variant="secondary" onClick={() => compareWithMine()} title="Opens Compare Build on your profile: your gear against these items (each keeps the level and skin of the item you wear now)"><GitCompare size={14} className="mr-1" />Compare with my build</Button></div>}
                            {result.mode === 'counts' && !result.found && <div className="text-amber-300">No way to place exactly these counts with the items found in {result.scanned.toLocaleString()} forges. Lower the perfection, accept more ages, change the counts or search further.</div>}{result.mode !== 'counts' && missing.length > 0 && <div className="text-amber-300">Not found within {result.scanned.toLocaleString()} forges: {missing.map((s: any) => SLOTS[s.type]).join(', ')}. Lower the perfection, accept more ages or substats, or search further.</div>}
                        </div>
                    )}


                    {kept.length > 0 && (
                        <div className="space-y-2">
                            <div className={label}>Keep what you wear ({kept.length})</div>
                            {kept.map((s: any) => <div key={s.type} className="rounded-xl border border-green-500/30 bg-green-500/5 p-3">{matchCard(s.pick, true)}</div>)}
                        </div>
                    )}
                    {steps.length > 0 && (
                        <ol className="space-y-2">
                            {steps.map((s: any, i: number) => {
                                const before = i === 0 ? s.pick.roll - 1 : s.pick.roll - steps[i - 1].pick.roll - 1;
                                const alternatives = Object.values(s.byAge).flat().filter((m: any) => m.roll !== s.pick.roll).sort((a: any, b: any) => b.age - a.age || a.roll - b.roll);
                                return (
                                    <li key={s.type} className="rounded-xl border border-border bg-bg-input p-3 space-y-2">
                                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                                            <div className="flex items-baseline gap-2"><span className="w-6 h-6 rounded-full bg-accent-primary/20 text-accent-primary text-xs font-bold inline-flex items-center justify-center">{i + 1}</span><span className="font-semibold">Keep forge #{s.pick.roll.toLocaleString()}</span></div>
                                            <span className="text-[11px] text-text-muted">{before > 0 ? `forge and sell ${before.toLocaleString()} ${before === 1 ? 'item' : 'items'} before it` : 'right after the previous step'}</span>
                                        </div>
                                        {matchCard(s.pick)}
                                        {alternatives.length > 0 && (
                                            <details className="text-xs">
                                                <summary className="cursor-pointer text-text-muted">Other options for {SLOTS[s.type]} ({alternatives.length})</summary>
                                                <div className="mt-2 space-y-2">{alternatives.map((m: any) => <div key={m.roll} className="rounded-lg border border-border p-2"><div className="text-[11px] text-accent-primary mb-1">Forge #{m.roll.toLocaleString()}</div>{matchCard(m, true)}</div>)}</div>
                                            </details>
                                        )}
                                    </li>
                                );
                            })}
                        </ol>
                    )}
                    {steps.length > 0 && <p className="text-[11px] text-text-muted">Forge numbers count from your next forge (#1). Selling, keeping or auto-selling an item does not change what comes next: the game moves to the next seed for every forged item. Keep the forge level and ascension as they are, or the plan no longer applies.</p>}
                </div>
            )}
        </div>
    );
}
