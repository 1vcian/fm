import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, Trash2, Search, StopCircle, X, Download, Filter, Route, RefreshCw, ChevronDown, ChevronUp, Target } from 'lucide-react';
import { SandboxPanel } from '../UI/SandboxPanel';
import { useTreeModifiers } from '../../hooks/useCalculatedStats';
import { useTreeLimits } from '../../hooks/useTreeLimits';
import { Card } from '../UI/Card';
import { Button } from '../UI/Button';
import { UnitSpriteIcon } from '../UI/UnitSpriteIcon';
import { EggIcon } from '../UI/EggIcon';
import { useGameData } from '../../hooks/useGameData';
import { usePetNames } from '../../hooks/usePetNames';
import { useProfile } from '../../context/ProfileContext';
import { useGameDataContext } from '../../context/GameDataContext';
import { summonLevelsAt, summonLevelsByAscension, summonPricing } from '../../utils/summonEngine';
import { cn, getRarityBgStyle } from '../../lib/utils';
import { STAT_IDS, gamePercent, statName } from './model';
import { Select } from './RollEditor';

/**
 * Pet predictor. Binary 2.12.1: every egg keeps the egg summon seed it was summoned with (CreateEggModel stores
 * SummonModel.Seed), and hatching rolls the pet and its substats from that seed alone. The pet inside an egg is fixed
 * at summon time, whatever the hatch order. Recovery needs the hatched pets in summon order.
 */
type Status = 'hatched' | 'egg' | 'free' | 'skip';
type PetEgg = { rarity: number; status: Status; id: number | string; stats: { k: string; percent: string }[] };
/** Forecast length cap: every row is built in the worker and kept in memory for the CSV. */
const AHEAD_MAX = 100000;
type Saved = { eggs: PetEgg[]; level: string; ascension: string; seed?: string; progress?: string; batch?: string; ahead?: string; filter?: UnitFilter; currency?: string; objective?: Objective; horizon?: string };
/** A unit matches every part that is set: one of the rarities, one of the units, every substat at least that value. */
/** stats: substats that must be on the unit; perfection: the least % of the most it can roll, for every substat. */
type UnitFilter = { rarities: number[]; ids: string[]; stats: { k: number }[]; perfection?: number };
type Objective = 'count' | 'rarity' | 'filter';
/** Plan budget cap in paid units: the planner keeps one row of states per paid unit. */
const PLAN_MAX = 20000;
/** How far the search for one unit looks, in units after the next seed. */
const HUNT_MAX = 200000;
const PAGE = 100;
const noFilter: UnitFilter = { rarities: [], ids: [], stats: [], perfection: 0 };
const filterSet = (f: UnitFilter) => f.rarities.length > 0 || f.ids.length > 0 || f.stats.length > 0 || (f.perfection ?? 0) > 0;
const filterData = (f: UnitFilter) => ({ rarities: f.rarities, ids: f.ids, stats: f.stats.map(s => ({ k: s.k, min: 0 })), perfection: (f.perfection ?? 0) / 100 });
/** Perfection as the list shows it: the substat over the most it can roll. */
const unitMatches = (u: any, f: UnitFilter, ranges: any) => {
    if (f.rarities.length && !f.rarities.includes(u.rarity)) return false;
    if (f.ids.length && !f.ids.includes(u.rarity + ':' + u.id)) return false;
    if ((f.perfection ?? 0) > 0 && !u.stats.every((x: any) => x.percent >= (f.perfection ?? 0) * ranges[x.k].upper - 1e-9)) return false;
    const ks = f.stats.map(s => s.k);
    return !ks.length || (ks.length <= u.stats.length ? ks.every(k => u.stats.some((t: any) => t.k === k)) : u.stats.every((t: any) => ks.includes(t.k)));
};
/** Consecutive equal sizes as one step: x50 x3, x1, x15 x2. */
const runs = (plan: number[]) => plan.reduce<{ size: number; count: number }[]>((out, b) => { const last = out[out.length - 1]; if (last?.size === b) last.count++; else out.push({ size: b, count: 1 }); return out; }, []);
const chip = 'rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors';
const PERCENT = /^\d+(?:[.,]\d{1,4})?$/;
const blank = (rarity = 0): PetEgg => ({ rarity, status: 'hatched', id: '', stats: [] });
const newWorker = () => new Worker(`${import.meta.env.BASE_URL}forge-seed-lab/predictor-worker.js`);
/** Before the state moved to the profile it lived in this browser only, shared by every profile: it is taken over once,
 * by the first profile that opens the tab without a state of its own. */
const legacy = (key: string): Saved | null => { try { if (localStorage.getItem(key + '-moved')) return null; return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; } };
const legacyMoved = (key: string) => { try { localStorage.setItem(key + '-moved', '1'); } catch { /* blocked storage */ } };
const hours = (s: number) => { const d = Math.floor(s / 86400), h = Math.round((s % 86400) / 3600); return d ? `${d} d${h ? ` ${h} h` : ''}` : `${Math.round(s / 360) / 10} h`; };

/**
 * Mounts (binary 2.12.1): the mount is rolled on the summon's own generator, right after the free summon roll (paid mounts
 * only) and the rarity, so mounts are entered as they come out of the summons, paid or free extra.
 */
/**
 * Skills (binary 2.12.1): rolled on the summon's own generator as mounts are, with no substats: after the free summon roll
 * (paid skills only) and the rarity, a reservoir pick over the skills of that rarity. Rarity and skill are all a skill
 * shows, so recovery needs more of them than pets or mounts (scripts/forge-seed-lab/pets.js, skillPlan).
 */
/**
 * The state (entries, seed, level, plan inputs) is saved to the active profile, so every profile keeps its own; the page
 * remounts this component when the profile changes. "Update seed" searches forward from the known position for the last
 * few units summoned since, and continues from there.
 */
export function PetPredictor({ model, kind = 'pet' }: { model: any; kind?: 'pet' | 'mount' | 'skill' }) {
    // summoned: rolled at summon time on the summon's generator (mounts, skills), entered as paid or free extra.
    const mount = kind === 'mount', skill = kind === 'skill', pet = kind === 'pet', summoned = !pet;
    const STORAGE = `${kind}-seed-lab`, unit = kind, Unit = kind[0].toUpperCase() + kind.slice(1), units = pet ? 'eggs' : `${kind}s`;
    const PROFILE_KEY = `${kind}Predictor` as 'petPredictor' | 'mountPredictor' | 'skillPredictor';
    const spriteKey = pet ? 'pets' : `${kind}s`;
    const { profile, updateNestedProfile } = useProfile();
    const { selectedVersion } = useGameDataContext();
    const { data: petLibrary } = useGameData<any>(skill ? 'SkillLibrary.json' : mount ? 'MountLibrary.json' : 'PetLibrary.json');
    const { data: unlock } = useGameData<any>('SecondaryStatPetUnlockLibrary.json');
    const { data: summonConfig } = useGameData<any>(skill ? 'SkillSummonConfig.json' : mount ? 'MountSummonConfig.json' : 'EggSummonConfig.json');
    const { data: eggLibrary } = useGameData<any>('EggLibrary.json');
    const { data: spriteMapping } = useGameData<any>('ManualSpriteMapping.json');
    const petNames = usePetNames();
    const fromProfile = (profile.misc as any)[PROFILE_KEY] as Saved | undefined;
    const [saved] = useState<Saved | null>(() => fromProfile ?? legacy(STORAGE));
    const [eggs, setEggs] = useState<PetEgg[]>(Array.isArray(saved?.eggs) && (saved.eggs.length || saved.seed) ? saved.eggs : [blank()]);
    // The main view, or "Update seed": the units summoned since, entered in a list of their own.
    const [view, setView] = useState<'main' | 'update'>('main'), [recent, setRecent] = useState<PetEgg[]>([blank()]);
    // The entry list folds away once the seed is known; the list of next units shows only the matches, or all with them marked.
    const [entriesOpen, setEntriesOpen] = useState(!saved?.seed), [onlyMatches, setOnlyMatches] = useState(true);
    const [limit, setLimit] = useState('100000');
    const [level, setLevel] = useState(saved?.level ?? String((skill ? profile.misc.skillCalculatorLevel : mount ? profile.misc.mountCalculatorLevel : profile.misc.eggSummonLevel) || 1));
    const [ascension, setAscension] = useState(saved?.ascension ?? String((skill ? profile.misc.skillAscensionLevel : mount ? profile.misc.mountAscensionLevel : profile.misc.petAscensionLevel) || 0));
    const [seed, setSeed] = useState(saved?.seed ?? '');
    const [summonProgress, setSummonProgress] = useState(saved?.progress ?? String((skill ? 0 : mount ? profile.misc.mountCalculatorProgress : profile.misc.eggSummonProgress) || 0));
    const [batch, setBatch] = useState(saved?.batch ?? '');
    // How many summoned units to forecast: the first 100 are listed, every one goes to the CSV.
    const [ahead, setAhead] = useState(saved?.ahead ?? '100'), aheadCount = Math.min(AHEAD_MAX, Math.max(1, Math.floor(Number(ahead) || 0) || 1));
    // Extra (free) unit chance: the FreebieChance the summon rolls, from the trees as the summon calculators read it, or the sandbox.
    const treeModifiers = useTreeModifiers(), treeLimits = useTreeLimits(), chanceNode = skill ? 'ExtraSkillChance' : mount ? 'ExtraMountChance' : 'ExtraEggChance';
    const profileChance = treeModifiers[chanceNode] || 0, [sandboxChance, setSandboxChance] = useState<number | null>(null), chance = sandboxChance ?? profileChance;
    const [busy, setBusy] = useState(false), [progress, setProgress] = useState<any>(null), [status, setStatus] = useState(''), [error, setError] = useState('');
    const [timeline, setTimeline] = useState<any>(null);
    const [filter, setFilter] = useState<UnitFilter>(() => { const f = { ...noFilter, ...saved?.filter }; return { ...f, stats: (f.stats ?? []).map((x: any) => ({ k: x.k })) }; }), [page, setPage] = useState(1);
    const [currency, setCurrency] = useState(saved?.currency ?? ''), [objective, setObjective] = useState<Objective>(saved?.objective ?? 'count');
    // The plan found and the state it was found for: it only applies while the next seed, level, progress and chance are the same.
    const [plan, setPlan] = useState<any>(null), [route, setRoute] = useState<'plan' | 'hunt' | null>(null), [planning, setPlanning] = useState(false);
    // The cheapest way to the first unit that matches the filter, and how far it looks.
    const [hunt, setHunt] = useState<any>(null), [hunting, setHunting] = useState(false), [horizon, setHorizon] = useState(saved?.horizon ?? '20000');
    const huntUnits = Math.min(HUNT_MAX, Math.max(1, Math.floor(Number(horizon) || 0) || 1));
    const worker = useRef<Worker | null>(null), planWorker = useRef<Worker | null>(null);
    useEffect(() => () => { worker.current?.terminate(); planWorker.current?.terminate(); }, []);
    // Saved to the profile shortly after the last change, not on every keystroke.
    useEffect(() => {
        const state: Saved = { eggs, level, ascension, seed, progress: summonProgress, batch, ahead, filter, currency, objective, horizon };
        if (JSON.stringify(state) === JSON.stringify(fromProfile)) return;
        const t = setTimeout(() => { updateNestedProfile('misc', { [PROFILE_KEY]: state }); legacyMoved(STORAGE); }, 600);
        return () => clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [eggs, level, ascension, seed, summonProgress, batch, ahead, filter, currency, objective, horizon]);
    useEffect(() => setPage(1), [filter, timeline]);

    // Rarities in library order; units of each rarity in config order (the Choice list). Skills: the SkillLibrary keys.
    const cfg = useMemo(() => {
        if (!petLibrary || (!skill && !unlock) || !summonConfig) return null;
        const rows = skill ? Object.entries<any>(petLibrary).map(([key, v]) => ({ Rarity: v.Rarity, Id: key })) : Object.values<any>(petLibrary).map(p => p.PetId ?? p.MountId);
        const rarities = [...new Set(rows.map(p => p.Rarity as string))];
        const tables = summonLevelsByAscension(summonConfig), levels = summonLevelsAt(tables, Number(ascension) || 0);
        return {
            kind, rarities,
            lists: rarities.map(r => rows.filter(p => p.Rarity === r).map(p => p.Id)),
            counts: rarities.map(r => skill ? 0 : unlock[r]?.NumberOfSecondStats ?? 0),
            ascended: (Number(ascension) || 0) >= 1,
            levels: levels.map((row: any) => rarities.map(r => Number(row?.[r]) || 0)),
            required: levels.map((row: any) => Number(row?.SummonsRequired) || 0),
        };
    }, [kind, skill, petLibrary, unlock, summonConfig, ascension]);
    const maxLevel = cfg?.levels.length ?? 1;
    const sizes: number[] = summonConfig?.PossibleSummonCount ?? [1], batchSize = Number(batch) || sizes[0] || 1;
    const levelIndex = Math.min(Math.max(1, Number(level) || 1), maxLevel) - 1;
    // The fields hold the level and progress when #1 in the list was summoned. Every entered unit (paid, free extra or
    // unknown) then adds 1 progress, as IncrementSummonCount does, so "now" is where the next summon starts.
    const startProgress = Math.max(0, Math.floor(Number(summonProgress) || 0));
    const now = (() => { let l = levelIndex, pr = startProgress; if (cfg) for (let i = 0; i < eggs.length; i++) { pr++; const need = cfg.required[l + 1]; if (l + 1 < cfg.levels.length && need && pr >= need) { pr -= need; l++; } } return { level: l, progress: pr }; })();
    // Summon prices as the game charges them (CanAffordSummon: the whole batch rounded once), with the tree's cost reduction.
    const costNode = skill ? 'SkillSummonCost' : mount ? 'MountSummonCost' : 'EggsSummonCost', costReduction = treeModifiers[costNode] || 0;
    const pricing = useMemo(() => summonPricing(summonConfig, costReduction), [summonConfig, costReduction]);
    const currencyName = String(summonConfig?.SingleSummonCost?.Currency ?? 'currency').replace(/([a-z])([A-Z])/g, '$1 $2');
    // Paid units any plan can buy: priced at the dearest unit price among the sizes, so every mix of sizes fits the budget.
    const dearest = pricing.batches.reduce((m, b) => Math.max(m, b.cost / b.units), 0);
    const budgetUnits = dearest ? Math.min(PLAN_MAX, Math.floor((Number(currency) || 0) / dearest)) : 0;
    const planCost = (list: number[]) => list.reduce((sum, b) => sum + (pricing.batches.find(x => x.units === b)?.cost ?? 0), 0);
    const nextSeed = seed ? String(BigInt.asUintN(64, BigInt(seed) + BigInt(eggs.length))) : '';
    const planKey = JSON.stringify([nextSeed, now.level, now.progress, chance, ascension]);
    const planLive = plan && plan.key === planKey, huntLive = hunt && hunt.key === planKey && hunt.filterKey === JSON.stringify(filter);
    // The sizes the list follows: the plan or the way to one unit; after them it goes on at the summon size above.
    const routeSizes: number[] | undefined = route === 'plan' && planLive ? plan.plan : route === 'hunt' && huntLive && hunt.found ? hunt.path : undefined, following = !!routeSizes;
    // The step-by-step guide through the followed route starts again whenever the route changes.
    const routeKey = routeSizes ? route + ':' + routeSizes.join(',') : '';
    const [wizStep, setWizStep] = useState(0), [wizOpen, setWizOpen] = useState(false);
    useEffect(() => setWizStep(0), [routeKey]);
    useEffect(() => { if (!routeKey) setWizOpen(false); }, [routeKey]);
    useEffect(() => {
        if (!wizOpen) return;
        const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setWizOpen(false); };
        window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
    }, [wizOpen]);
    // A followed route is always forecast to its end, whatever "to forecast" says, so every unit it summons is listed and exported.
    const routeUnits = route === 'plan' && planLive ? plan.totals.units : route === 'hunt' && huntLive && hunt.found ? hunt.hit.pos + 1 + 2 * hunt.path[hunt.path.length - 1] : 0, forecastCount = Math.min(AHEAD_MAX, Math.max(aheadCount, routeUnits));
    const statCount = (rarity: number) => !cfg ? 0 : cfg.ascended ? cfg.counts[cfg.counts.length - 1] : cfg.counts[rarity];
    const sprite = (rarity: number, id: number | string) => {
        const name = cfg?.rarities[rarity], entry = Object.entries<any>(spriteMapping?.[spriteKey]?.mapping ?? {}).find(([, v]) => skill ? v.name === id : v.rarity === name && v.id === id);
        return entry ? Number(entry[0]) : null;
    };
    const spaced = (t: string) => t.replace(/([a-z])([A-Z])/g, '$1 $2');
    const petName = (rarity: string, id: number | string) => skill ? spaced(String(id)) : mount ? (Object.values<any>(spriteMapping?.mounts?.mapping ?? {}).find(v => v.rarity === rarity && v.id === id)?.name?.replace(/([a-z])([A-Z])/g, '$1 $2') ?? `Mount #${id}`) : petNames(rarity, Number(id));
    const PetIcon = ({ rarity, id, size = 'w-10 h-10' }: { rarity: number; id: number | string; size?: string }) => (
        <div className={cn(size, 'rounded-lg shrink-0')} style={getRarityBgStyle(cfg?.rarities[rarity] ?? 'Common')}>
            {spriteMapping?.[spriteKey] && <UnitSpriteIcon section={spriteMapping[spriteKey]} unitKey={sprite(rarity, id)} ascensionLevel={Number(ascension) || 0} version={selectedVersion} className="w-full h-full p-0.5" />}
        </div>
    );
    const perfection = (k: number, percent: number) => Math.round(percent / (model.statRanges[k].upper * 100) * 100);
    const Stats = ({ stats }: { stats: any[] }) => <div className="flex flex-wrap gap-1">{stats.map(s => <span key={s.k} className="rounded-md bg-white/5 px-2 py-0.5 text-xs"><b>{gamePercent(s.percent)}%</b> {statName(s.k)} <span className="text-text-muted">({perfection(s.k, s.percent)}%)</span></span>)}</div>;

    const shown = (e: PetEgg) => e.status === 'hatched' || e.status === 'free';
    const complete = (e: PetEgg) => shown(e) && e.stats.filter(s => s.k !== '' && /^\d+(?:[.,]\d{1,4})?$/.test(s.percent.trim())).length === statCount(e.rarity);
    const ready = eggs.filter(complete).length;
    const payload = (list: PetEgg[] = eggs) => ({
        pets: cfg, level: now.level, progress: now.progress, startLevel: levelIndex, startProgress, chance, batch: batchSize, ahead: forecastCount, plan: routeSizes, model: { version: model.version, ascension: 0 }, modelData: model,
        eggs: list.map(e => e.status === 'skip' ? { skip: true } : e.status === 'egg' ? { rarity: e.rarity, hatched: false } : { rarity: e.rarity, hatched: true, free: e.status === 'free', id: e.id, stats: e.stats }),
    });
    const stop = () => { worker.current?.terminate(); worker.current = null; setBusy(false); };
    const run = (message: any) => {
        stop(); setError(''); setBusy(true); setProgress(null);
        const w = newWorker(); worker.current = w;
        w.onmessage = ({ data: r }) => {
            if (worker.current !== w) return;
            if (r.kind === 'progress') { setProgress(r); return; }
            if (r.kind === 'error') { if (/^Not enough (pets|mounts|skills)/.test(r.message)) setStatus(r.message); else setError(r.message); stop(); return; }
            if (r.kind === 'pets-done') {
                if (r.count === 1) { setSeed(r.seeds[0]); setTimeline(r.timeline); setStatus('Seed recovered.'); }
                else { setTimeline(null); setStatus(r.count ? `${r.count} seeds still fit. Add the next ${summoned ? `summoned ${unit}` : 'hatched pet'}.` : r.reason ?? `No seed fits these ${unit}s. Check the order, the rarities and the values.`); }
                stop();
            }
            if (r.kind === 'pets-forecast') { setTimeline(r.timeline); stop(); }
            if (r.kind === 'pets-located') { located(r); stop(); }
        };
        w.onerror = () => { setError('The worker stopped.'); stop(); };
        w.postMessage(message);
    };
    // With a known seed, entering more eggs only replays the forecast; the search runs again only on demand.
    useEffect(() => {
        if (!seed || !cfg || busy) return;
        const t = setTimeout(() => run({ kind: 'pets-forecast', seed, ...payload() }), 300);
        return () => clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [seed, cfg, eggs, now.level, now.progress, chance, batchSize, forecastCount, routeSizes?.join(',')]);
    // As the forge's "Update seed": the known seed moves to the next summon and the list starts empty, with the level and
    // progress of now as the new starting point. New entries are then checked against the seed instead of searched.
    function continueFromNow() {
        if (!seed || !nextSeed) return;
        setLevel(String(now.level + 1)); setSummonProgress(String(now.progress)); setSeed(nextSeed); setEggs([]);
        setPlan(null); setHunt(null); setRoute(null);
        setStatus(`Continuing from seed ${nextSeed}. Add each new ${unit} as it comes out: it is checked against the seed.`);
    }
    // Removes the seed and the entries saved to this profile (a seed entered on the wrong profile, or a fresh start). The
    // level, progress and plan inputs stay. Two presses: the first one asks.
    const [removing, setRemoving] = useState(false);
    function removeSeed() {
        stop(); setSeed(''); setEggs([blank()]); setRecent([blank()]); setTimeline(null); setPlan(null); setHunt(null); setRoute(null);
        setView('main'); setEntriesOpen(true); setRemoving(false); setError('');
        setStatus(`The ${unit} seed and its entries are removed from this profile.`);
    }
    // A seed known from elsewhere (an earlier session, a friend's tool): the seed of the next summon and the level and
    // progress of now. It starts an empty list from there, as "Continue from here" does.
    const [manual, setManual] = useState({ seed: '', level: '', progress: '' });
    const manualSeedOk = /^\d{1,20}$/.test(manual.seed.trim()) && BigInt(manual.seed.trim()) < 1n << 64n;
    const manualLevel = Math.floor(Number(manual.level)), manualProgress = Math.floor(Number(manual.progress));
    const manualOk = manualSeedOk && manualLevel >= 1 && manualLevel <= maxLevel && manual.progress.trim() !== '' && manualProgress >= 0;
    function openManual() { setManual({ seed: nextSeed, level: String(now.level + 1), progress: String(now.progress) }); }
    function useManual() {
        if (!manualOk) return;
        const s = BigInt(manual.seed.trim()).toString();
        setLevel(String(manualLevel)); setSummonProgress(String(manualProgress)); setSeed(s); setEggs([]); setTimeline(null);
        setPlan(null); setHunt(null); setRoute(null);
        setStatus(`Using seed ${s} from level ${manualLevel}, progress ${manualProgress}. Add each new ${unit} as it comes out: it is checked against the seed.`);
    }
    // After the last step of the route: the seed, level and progress move past every unit it summoned, and the list starts empty.
    function finishRoute() {
        if (!routeSizes || !timeline || !seed || !cfg) return;
        const count = timeline.future.filter((u: any) => u.batch <= routeSizes.length).length;
        let l = now.level, pr = now.progress;
        for (let i = 0; i < count; i++) { pr++; const need = cfg.required[l + 1]; if (l + 1 < cfg.levels.length && need && pr >= need) { pr -= need; l++; } }
        const s = String(BigInt.asUintN(64, BigInt(nextSeed) + BigInt(count)));
        setLevel(String(l + 1)); setSummonProgress(String(pr)); setSeed(s); setEggs([]); setTimeline(null);
        setPlan(null); setHunt(null); setRoute(null);
        setStatus(`Route done: ${count.toLocaleString()} ${unit}s summoned. Continuing from seed ${s}, level ${l + 1}, progress ${pr}.`);
    }
    // Update seed: the search starts at the next seed (right after the list), at the level and progress of now. The units
    // found become the new list, starting at the level and progress they were summoned at.
    const advance = (l: number, pr: number, n: number) => { if (cfg) for (let i = 0; i < n; i++) { pr++; const need = cfg.required[l + 1]; if (l + 1 < cfg.levels.length && need && pr >= need) { pr -= need; l++; } } return { level: l, progress: pr }; };
    const recentReady = recent.filter(complete).length;
    function locate() {
        const n = Number(limit);
        if (!nextSeed) return;
        if (!Number.isSafeInteger(n) || n < 1 || n > 100000000) { setError('Summons to search must be a whole number from 1 to 100,000,000.'); return; }
        setStatus(`Searching forward from seed ${nextSeed}…`);
        run({ kind: 'pets-locate', ...payload(recent), fromSeed: nextSeed, limit: n });
    }
    function located(r: any) {
        if (r.matches.length !== 1) {
            setStatus(r.matches.length ? `${r.matches.length >= 20 ? '20 or more' : r.matches.length} places match. Add the ${unit} summoned right before or after these.` : `No match within ${r.scanned.toLocaleString()} ${unit}s after your last known position. Check the order, the free extras and the values, or search further.`);
            return;
        }
        const d = r.matches[0], at = advance(now.level, now.progress, d), first = String(BigInt.asUintN(64, BigInt(nextSeed) + BigInt(d)));
        setEggs(recent); setRecent([blank()]); setSeed(first); setLevel(String(at.level + 1)); setSummonProgress(String(at.progress)); setTimeline(null);
        setPlan(null); setHunt(null); setRoute(null); setView('main');
        setStatus(`Up to date: you summoned ${d.toLocaleString()} ${unit}${d === 1 ? '' : 's'} before the ones you entered. Your list now starts from them.`);
    }
    // must: plan around one unit (the one the cheapest way found): it has to come out, and the rest of the budget is
    // spent for the best score around it.
    function findPlan(must?: { pos: number; free: boolean; unit: any }) {
        planWorker.current?.terminate(); setPlanning(true); setError('');
        const w = newWorker(); planWorker.current = w;
        w.onmessage = ({ data: r }) => {
            if (planWorker.current !== w) return;
            if (r.kind === 'error') setError(r.message);
            if (r.kind === 'plan-done') { setPlan({ ...r, key: planKey, objective, units: budgetUnits, target: must ?? null }); setRoute('plan'); }
            if (r.kind === 'error' || r.kind === 'plan-done') { w.terminate(); planWorker.current = null; setPlanning(false); }
        };
        w.onerror = () => { setError('The worker stopped.'); setPlanning(false); };
        const { plan: _p, ...base } = payload();
        w.postMessage({ ...base, kind: 'summon-plan', seed: nextSeed, units: budgetUnits, sizes, objective, filter: filterSet(filter) ? filterData(filter) : null, must: must ? { pos: must.pos, free: must.free } : undefined });
    }
    function findOne() {
        planWorker.current?.terminate(); setHunting(true); setError('');
        const w = newWorker(), filterKey = JSON.stringify(filter); planWorker.current = w;
        w.onmessage = ({ data: r }) => {
            if (planWorker.current !== w) return;
            if (r.kind === 'error') setError(r.message);
            if (r.kind === 'hunt-done') { setHunt({ ...r, key: planKey, filterKey }); if (r.found) setRoute('hunt'); }
            if (r.kind === 'error' || r.kind === 'hunt-done') { w.terminate(); planWorker.current = null; setHunting(false); }
        };
        w.onerror = () => { setError('The worker stopped.'); setHunting(false); };
        const { plan: _p, ...base } = payload();
        w.postMessage({ ...base, kind: 'summon-hunt', seed: nextSeed, horizon: huntUnits, prices: pricing.batches.map(b => ({ units: b.units, cost: b.cost })), filter: filterData(filter) });
    }

    if (!cfg || (pet && !eggLibrary)) return <Card className="p-4 text-sm text-text-muted">Loading {unit} data…</Card>;
    const rarityName = (r: number) => cfg.rarities[r];
    const stateFields = <>
                        <Select label={`${Unit} ascension`} value={ascension} onChange={setAscension}>{summonLevelsByAscension(summonConfig).map((_, a) => <option key={a} value={a}>{a}</option>)}</Select>
                        <label className="block text-xs text-text-secondary space-y-1"><span>Summon level before #1</span><input type="number" min={1} max={maxLevel} value={level} onChange={e => setLevel(e.target.value)} className="w-24 bg-bg-input border border-border rounded-lg px-3 py-2 text-sm" /></label>
                        <label className="block text-xs text-text-secondary space-y-1"><span>Level progress before #1</span><input type="number" min={0} value={summonProgress} onChange={e => setSummonProgress(e.target.value)} className="w-24 bg-bg-input border border-border rounded-lg px-3 py-2 text-sm" /></label>
    </>;
    const nowText = <><b>level {now.level + 1}</b>, progress {now.progress}{now.level + 1 < maxLevel && cfg.required[now.level + 1] ? ` of ${cfg.required[now.level + 1].toLocaleString()}` : ' (top level)'}</>;
    const all: any[] = timeline?.future ?? [];
    const isMatch = (u: any) => filterSet(filter) && unitMatches(u, filter, model.statRanges);
    const matching = filterSet(filter) ? all.filter(isMatch) : all;
    const listed: any[] = filterSet(filter) && onlyMatches ? matching : all;
    const steps = routeSizes ? (() => { let press = 1; return runs(routeSizes).map(r => { const x = { ...r, from: press, to: press + r.count - 1 }; press += r.count; return x; }); })() : [];
    const sizeOf = (batchNo: number) => routeSizes?.[batchNo - 1] ?? batchSize;
    // The step of the followed route a summon belongs to (1-based), or none after the route.
    const stepOf = (batchNo: number) => { const i = steps.findIndex(x => batchNo >= x.from && batchNo <= x.to); return i < 0 ? null : i + 1; };
    const toggle = <T,>(list: T[], x: T) => list.includes(x) ? list.filter(y => y !== x) : [...list, x];
    const Totals = ({ t, label, cost }: { t: any; label: string; cost: number }) => <div className="rounded-lg bg-bg-input p-2 text-xs space-y-1">
        <div className="font-semibold text-text-primary">{label}</div>
        <div><b>{t.units.toLocaleString()}</b> {unit}s ({t.extras.toLocaleString()} free) for {cost.toLocaleString()} {currencyName}</div>
        {plan?.filtered && <div>Matching the filter: <b>{t.matches.toLocaleString()}</b></div>}
        <div className="flex flex-wrap gap-1">{t.rarities.map((n: number, r: number) => n ? { n, r } : null).filter(Boolean).reverse().map(({ n, r }: any) => <span key={r} className="rounded px-1.5 py-0.5 text-[11px]" style={getRarityBgStyle(rarityName(r))}>{rarityName(r)} {n.toLocaleString()}</span>)}</div>
    </div>;
    const hatchTime = (r: number) => eggLibrary?.[rarityName(r)]?.HatchTime;
    /** CSV of the forecast: every unit, or only the ones that match the filter. The step column follows the route you follow. */
    function exportCsv(rows: any[], label: string) {
        const cell = (x: unknown) => { const t = String(x ?? ''); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
        const head = ['#', 'Step', 'Summon', 'Summon size', 'Summon level', 'Rarity', Unit, 'Free extra', ...(filterSet(filter) ? ['Matches filter'] : []), ...(skill ? [] : ['Substats']), 'Seed'];
        const body = rows.map((f: any) => { const st = stepOf(f.batch); return [f.n, st == null ? '' : `${st}: x${steps[st - 1].size}${steps[st - 1].count > 1 ? ' ×' + steps[st - 1].count : ''}`, f.batch, 'x' + sizeOf(f.batch), f.level, rarityName(f.rarity), petName(rarityName(f.rarity), f.id), f.free ? 'yes' : 'no', ...(filterSet(filter) ? [isMatch(f) ? 'yes' : 'no'] : []), ...(skill ? [] : [f.stats.map((x: any) => `${statName(x.k)} ${gamePercent(x.percent)}%`).join('; ')]), f.seed].map(cell).join(','); });
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([[head.join(','), ...body].join('\n') + '\n'], { type: 'text/csv' }));
        a.download = `${unit}-forecast-${label}-${rows.length}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
    const progressBar = busy && typeof progress?.progress === 'number' && <div className="space-y-1"><div className="h-2 w-full overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-accent-primary transition-[width] duration-200" style={{ width: `${Math.min(100, progress.progress * 100).toFixed(1)}%` }} /></div>{progress.phase && <div className="text-[11px] text-text-muted">{progress.phase} · {(progress.progress * 100).toFixed(1)}%{typeof progress.elapsed === 'number' ? ` · ${Math.round(progress.elapsed / 1000)} s` : ''}</div>}</div>;
    const addButton = (setList: (f: (l: PetEgg[]) => PetEgg[]) => void) => <Button size="sm" variant="secondary" onClick={() => setList(list => [...list, blank(list[list.length - 1]?.rarity ?? 0)])}><Plus size={14} className="mr-1" />{summoned ? `Add ${unit}` : 'Add egg'}</Button>;
    const section = (n: number, title: string) => <h2 className="flex items-center gap-2 font-semibold"><span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent-primary/15 text-xs text-accent-primary">{n}</span>{title}</h2>;

    const editorFor = (list: PetEgg[], setList: (f: (l: PetEgg[]) => PetEgg[]) => void, keepEmpty: boolean) => {
        const update = (i: number, patch: Partial<PetEgg>) => setList(l => l.map((e, j) => j === i ? { ...e, ...patch } : e));
        return <>
            <div className="space-y-2">{list.map((e, i) => <div key={i} className={cn('rounded-xl border p-3 space-y-2', complete(e) ? 'border-accent-primary/40' : 'border-border')}>
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-text-muted w-8">#{i + 1}</span>
                    <div className="flex flex-wrap gap-1">{cfg.rarities.map((r, ri) => <button key={r} onClick={() => update(i, { rarity: ri, id: '', stats: e.stats.slice(0, statCount(ri)) })} className={cn('px-2 py-1 rounded-md text-xs border', e.rarity === ri ? 'border-accent-primary text-text-primary' : 'border-transparent text-text-muted')} style={e.rarity === ri ? getRarityBgStyle(r) : undefined}>{r}</button>)}</div>
                    <div className="flex gap-1 ml-auto">{((summoned ? [['hatched', 'Paid'], ['free', 'Free extra'], ['skip', 'Unknown']] : [['hatched', 'Hatched'], ['egg', 'Not hatched'], ['skip', 'Unknown']]) as [Status, string][]).map(([s, label]) => <button key={s} onClick={() => update(i, { status: s })} className={cn('px-2 py-1 rounded-md text-xs', e.status === s ? 'bg-accent-primary/15 text-accent-primary' : 'text-text-muted hover:bg-white/5')}>{label}</button>)}
                        <button aria-label={`Remove ${summoned ? unit : 'egg'}`} onClick={() => setList(l => l.length > 1 || keepEmpty ? l.filter((_, j) => j !== i) : [blank()])} className="p-1 text-text-muted hover:text-red-400"><Trash2 size={14} /></button></div>
                </div>
                {shown(e) && <div className="flex flex-wrap items-center gap-3">
                    <div className="flex gap-1">{cfg.lists[e.rarity].map(id => <button key={id} title={petName(rarityName(e.rarity), id)} onClick={() => update(i, { id: e.id === id ? '' : id })} className={cn('rounded-lg border-2', e.id === id ? 'border-accent-primary' : 'border-transparent opacity-60 hover:opacity-100')}><PetIcon rarity={e.rarity} id={id} /></button>)}</div>
                    <div className="grid gap-2 flex-1 min-w-[16rem]">{Array.from({ length: statCount(e.rarity) }, (_, j) => {
                        const s = e.stats[j] ?? { k: '', percent: '' }, set = (patch: any) => { const stats = [...e.stats]; while (stats.length <= j) stats.push({ k: '', percent: '' }); stats[j] = { ...s, ...patch }; update(i, { stats }); };
                        const inputId = `${unit}-${i}-stat-${j}`, range = s.k !== '' ? model.statRanges[Number(s.k)] : null;
                        if (s.k === '') return <div key={j} className="rounded-lg border border-dashed border-border p-2">
                            <div className="text-[11px] text-text-muted mb-1.5">Substat {j + 1}: pick it</div>
                            <div className="flex flex-wrap gap-1">{STAT_IDS.map((_, k) => <button key={k} disabled={!model.rollable.includes(k) || e.stats.some((o, m) => m !== j && o.k !== '' && (Number(o.k) === k || (k === 7 && Number(o.k) === 8) || (k === 8 && Number(o.k) === 7)))}
                                onClick={() => { set({ k: String(k), percent: '' }); setTimeout(() => document.getElementById(inputId)?.focus(), 0); }}
                                className={cn(chip, 'border-border text-text-secondary hover:text-text-primary hover:border-accent-primary/60 disabled:opacity-30 disabled:pointer-events-none')}>{statName(k)}</button>)}</div>
                        </div>;
                        return <div key={j} className={cn('rounded-lg border p-2 flex flex-wrap items-center gap-2', PERCENT.test(s.percent.trim()) ? 'border-green-500/40 bg-green-500/5' : 'border-border')}>
                            <button onClick={() => set({ k: '', percent: '' })} title="Change substat" className={cn(chip, 'border-accent-primary/50 text-text-primary bg-accent-primary/10 flex items-center gap-1')}>{statName(s.k)}<X size={12} className="opacity-60" /></button>
                            <label className="flex items-center gap-1.5 w-40">
                                <input id={inputId} aria-label={`${statName(s.k)} percentage`} type="text" inputMode="decimal" value={s.percent} onFocus={ev => ev.target.select()}
                                    onChange={ev => { if (/^[0-9.,]*$/.test(ev.target.value)) set({ percent: ev.target.value }); }}
                                    placeholder="e.g. 9.67" className="w-full bg-bg-input border border-border rounded-md px-2.5 py-1.5 text-base font-mono focus:border-accent-primary outline-none" />
                                <span className="text-text-muted text-sm">%</span>
                            </label>
                            {range && <span className="text-[10px] text-text-muted">{+(range.lower * 100).toFixed(2)} to {+(range.upper * 100).toFixed(2)}%</span>}
                        </div>;
                    })}</div>
                </div>}
                {e.status === 'egg' && <p className="text-xs text-text-muted">Waiting to hatch. Base hatch time {hours(hatchTime(e.rarity))}.</p>}
            </div>)}</div>
        </>;
    };

    return <div className="space-y-4">
        <Card className="p-4 space-y-3">
            {seed ? <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                    <div className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full bg-green-400" /><h2 className="font-semibold">Your {unit} seed is known</h2></div>
                    <div className="text-xs text-text-secondary">Next {unit} seed <code className="text-accent-primary break-all">{nextSeed}</code></div>
                    <div className="text-xs text-text-secondary">Now at {nowText}. Saved to this profile.</div>
                    <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">{removing ? <>
                        <span className="text-text-secondary">Remove this seed and its entries from this profile?</span>
                        <button onClick={removeSeed} className="font-semibold text-red-400 hover:text-red-300">Remove</button>
                        <button onClick={() => setRemoving(false)} className="text-text-muted hover:text-text-primary">Keep it</button>
                    </> : <button onClick={() => setRemoving(true)} className="text-text-muted underline hover:text-text-primary">Remove the saved seed</button>}</div>
                </div>
                {view === 'main' ? <Button size="sm" onClick={() => { setView('update'); setStatus(''); setError(''); }}><RefreshCw size={14} className="mr-1" />Summoned more? Update seed</Button>
                    : <Button size="sm" variant="secondary" onClick={() => { stop(); setView('main'); setStatus(''); }}>Back</Button>}
            </div> : <div className="space-y-2">
                <h2 className="font-semibold">Find your {unit} seed</h2>
                <ol className="grid gap-2 sm:grid-cols-3 text-xs text-text-secondary">
                    <li className="rounded-lg bg-bg-input p-2"><b className="text-text-primary">1.</b> {skill ? 'Enter your last skills below, in the order the summon results show them, with the summon level and progress before them.' : `Enter your last ${units} below, in summon order, with their substats exactly as shown.`}</li>
                    <li className="rounded-lg bg-bg-input p-2"><b className="text-text-primary">2.</b> Press <b>{pet ? 'Find the egg seed' : `Find the ${unit} seed`}</b>. {skill ? 'Usually 20 to 30 skills are enough: more at levels where most skills share a rarity.' : 'Usually 8 to 10 complete entries are enough.'}</li>
                    <li className="rounded-lg bg-bg-input p-2"><b className="text-text-primary">3.</b> See the next {unit}s and plan your summons. Later, use <b>Update seed</b> after you summon more.</li>
                </ol>
            </div>}
            {status && <p role="status" className="text-xs text-text-secondary rounded-lg bg-bg-input px-3 py-2">{status}</p>}
            {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
        </Card>

        {view === 'update' && seed && <Card className="p-4 space-y-3">
            <h2 className="text-lg font-semibold">Update your {unit} seed</h2>
            <ol className="list-decimal pl-5 space-y-1 text-sm text-text-secondary">
                <li>In the game, find the <b>last {skill ? '5 or 6' : '2 or 3'} {units} you summoned</b>, in summon order: the very last one goes last.{summoned ? ' Mark a free extra as "Free extra".' : ' An egg not hatched yet can be entered as "Not hatched".'}</li>
                <li>{skill ? 'Enter each one with its rarity and which skill it is.' : 'Enter each one with its substats exactly as shown, with every decimal.'}</li>
                <li>Press <b>Find my place</b>. It searches forward from your last known position and continues from there.</li>
            </ol>
            {editorFor(recent, setRecent, false)}
            <div className="flex flex-wrap items-end gap-2">
                {addButton(setRecent)}
                <label className="block text-xs text-text-secondary space-y-1"><span>{Unit}s to search ahead</span><input type="number" min={1} value={limit} onChange={e => setLimit(e.target.value)} className="w-32 bg-bg-input border border-border rounded-lg px-3 py-2 text-sm" /></label>
                {busy ? <Button size="sm" variant="secondary" onClick={stop}><StopCircle size={14} className="mr-1" />Stop</Button>
                    : <Button size="sm" disabled={!recentReady} onClick={locate}><Search size={14} className="mr-1" />Find my place</Button>}
                <Button size="sm" variant="ghost" onClick={() => setRecent([blank()])}>Clear entries</Button>
            </div>
            <p className="text-xs text-text-muted">{skill ? `${recentReady} skill${recentReady === 1 ? '' : 's'}. 5 or 6 skills usually pin the place down; add more if several places match.` : `${recentReady} complete ${unit}${recentReady === 1 ? '' : 's'}. One ${unit} with all its substats usually pins the place down; add another if several places match.`}</p>
            {progressBar}
        </Card>}

        {view === 'main' && <>
        <Card className="p-4 space-y-3">
            <button className="flex w-full items-center justify-between gap-2 text-left" disabled={!seed} onClick={() => setEntriesOpen(o => !o)} aria-expanded={entriesOpen || !seed}>
                {section(1, `Your ${units}, in summon order (${eggs.length})`)}
                {seed && <span className="flex items-center gap-1 text-xs text-text-muted">{entriesOpen ? 'Hide' : 'Show'}{entriesOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</span>}
            </button>
            {(entriesOpen || !seed) && <>
                <p className="text-xs text-text-muted max-w-3xl">{skill ? 'List your skills in the order the summon results show them. Free extra skills come after the paid ones of their summon: mark them as "Free extra". A skill you missed goes in as "Unknown", so the ones after it keep their place.' : mount ? 'List your mounts in the order they came out of the summons. A free extra mount comes after the paid ones of its summon: mark it as "Free extra".' : 'Every egg keeps the seed it was summoned with, so the pet inside is decided at summon time. List your eggs in summon order: hatched ones with their pet and substats, the others as "Not hatched".'} Set the summon level and progress as they were right before #1.</p>
                <div className="flex flex-wrap items-end gap-2">{stateFields}<span className="pb-2 text-xs text-text-secondary">Now, after the {eggs.length} below: {nowText}</span></div>
                {editorFor(eggs, setEggs, !!seed)}
                <div className="flex flex-wrap items-center gap-2">
                    {addButton(setEggs)}
                    {busy ? <Button size="sm" variant="secondary" onClick={stop}><StopCircle size={14} className="mr-1" />Stop</Button>
                        : <Button size="sm" variant={seed ? 'secondary' : 'primary'} disabled={!ready} onClick={() => { setSeed(''); setTimeline(null); setStatus('Searching every 64-bit seed…'); run({ kind: 'pets', ...payload() }); }}><Search size={14} className="mr-1" />{seed ? 'Search the seed again' : pet ? 'Find the egg seed' : `Find the ${unit} seed`}</Button>}
                    <span className="text-xs text-text-muted">{ready} {skill ? '' : 'complete '}{unit}{ready === 1 ? '' : 's'}</span>
                    {seed && <Button size="sm" variant="ghost" className="ml-auto" disabled={eggs.some(e => e.status === 'egg')} title={eggs.some(e => e.status === 'egg') ? 'Hatch or remove the eggs marked "Not hatched" first' : 'Keeps the seed and starts an empty list from now'} onClick={continueFromNow}>Clear the list, keep the seed</Button>}
                </div>
                {seed && <p className="text-[11px] text-text-muted">With the seed known, every {unit} you add here is checked against it: add them as they come out, or use <b>Update seed</b> above when you skipped some.</p>}
                {progressBar}
                <details className="text-xs rounded-lg border border-border p-3" onToggle={e => { if ((e.target as HTMLDetailsElement).open) openManual(); }}>
                    <summary className="cursor-pointer text-text-secondary">Already know the seed? Enter it by hand</summary>
                    <div className="mt-2 space-y-2">
                        <p className="text-text-muted">The seed of the next {unit} you summon, with your summon level and progress now. The list above is cleared.</p>
                        <div className="flex flex-wrap items-end gap-2">
                            <label className="block text-text-secondary space-y-1"><span>Next {unit} seed</span><input inputMode="numeric" value={manual.seed} onChange={e => setManual(m => ({ ...m, seed: e.target.value }))} placeholder="e.g. 12479719903022118749" className="w-56 bg-bg-input border border-border rounded-lg px-3 py-2 text-sm font-mono" /></label>
                            <label className="block text-text-secondary space-y-1"><span>Summon level now</span><input type="number" min={1} max={maxLevel} value={manual.level} onChange={e => setManual(m => ({ ...m, level: e.target.value }))} className="w-20 bg-bg-input border border-border rounded-lg px-3 py-2 text-sm" /></label>
                            <label className="block text-text-secondary space-y-1"><span>Level progress now</span><input type="number" min={0} value={manual.progress} onChange={e => setManual(m => ({ ...m, progress: e.target.value }))} className="w-24 bg-bg-input border border-border rounded-lg px-3 py-2 text-sm" /></label>
                            <Button size="sm" disabled={!manualOk || busy} onClick={useManual}>Use this seed</Button>
                        </div>
                        {manual.seed.trim() !== '' && !manualSeedOk && <p className="text-red-400">A seed is a whole number from 0 to 18446744073709551615.</p>}
                        {manual.level.trim() !== '' && !(manualLevel >= 1 && manualLevel <= maxLevel) && <p className="text-red-400">The summon level goes from 1 to {maxLevel}.</p>}
                    </div>
                </details>
            </>}
        </Card>

        {seed && !timeline && <Card className="p-4 text-sm text-text-muted">Calculating the next {unit}s…</Card>}
        {seed && timeline && <>
            <Card className="p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">{section(2, `What ${unit} do you want?`)}{filterSet(filter) && <button onClick={() => setFilter(noFilter)} className="text-xs text-text-muted hover:text-text-primary">Clear</button>}</div>
                <p className="text-xs text-text-muted">Optional. Pick a rarity, then a {unit}{skill ? '' : ', then substats'}. It marks the {unit}s in the list and drives the plans below.</p>
                <div className="space-y-1"><div className="text-[11px] uppercase tracking-wider text-text-muted">Rarity</div><div className="flex flex-wrap gap-1">{cfg.rarities.map((r, ri) => <button key={r} onClick={() => setFilter(f => ({ ...f, rarities: toggle(f.rarities, ri), ids: f.ids.filter(x => !x.startsWith(ri + ':') || !f.rarities.includes(ri)) }))} className={cn('px-2 py-1 rounded-md text-xs border', filter.rarities.includes(ri) ? 'border-accent-primary text-text-primary' : 'border-border text-text-muted')} style={filter.rarities.includes(ri) ? getRarityBgStyle(r) : undefined}>{r}</button>)}</div></div>
                {filter.rarities.length > 0 && <div className="space-y-1"><div className="text-[11px] uppercase tracking-wider text-text-muted">{Unit} <span className="normal-case tracking-normal">{filter.ids.length ? '' : `(any of these rarities: pick some to narrow it)`}</span></div><div className="flex flex-wrap gap-1">{filter.rarities.flatMap(ri => cfg.lists[ri].map(id => { const key = ri + ':' + id; return <button key={key} title={petName(rarityName(ri), id)} onClick={() => setFilter(f => ({ ...f, ids: toggle(f.ids, key) }))} className={cn('rounded-lg border-2', filter.ids.includes(key) ? 'border-accent-primary' : 'border-transparent opacity-50 hover:opacity-100')}><PetIcon rarity={ri} id={id} size="w-8 h-8" /></button>; }))}</div></div>}
                {!skill && <><div className="space-y-1"><div className="text-[11px] uppercase tracking-wider text-text-muted">Substats <span className="normal-case tracking-normal">(up to 2 chosen: it has them all; 3 or more: both of its substats are among them)</span></div><div className="flex flex-wrap gap-1">{STAT_IDS.map((_, k) => model.rollable.includes(k) && <button key={k} onClick={() => setFilter(f => ({ ...f, stats: f.stats.some(s => s.k === k) ? f.stats.filter(s => s.k !== k) : [...f.stats, { k }] }))} className={cn(chip, filter.stats.some(s => s.k === k) ? 'border-accent-primary bg-accent-primary/10 text-text-primary' : 'border-border text-text-muted')}>{statName(k)}</button>)}</div></div>
                <label htmlFor={`${unit}-perfection`} className="block space-y-1 max-w-md"><span className="flex items-center justify-between text-xs"><span>Minimum perfection, every substat</span><b className="text-accent-primary">{filter.perfection ?? 0}%</b></span><input id={`${unit}-perfection`} type="range" min={0} max={99} step={1} value={filter.perfection ?? 0} onChange={e => setFilter(f => ({ ...f, perfection: Number(e.target.value) }))} className="w-full !h-auto !border-0 !bg-transparent accent-amber-500" /><span className="block text-[11px] text-text-muted">The value over the most that substat can roll, as in brackets next to each substat.</span></label></>}
                <p className="text-xs text-text-secondary">{filterSet(filter) ? <><b>{matching.length.toLocaleString()}</b> of the next {all.length.toLocaleString()} {unit}s match.</> : `No filter: every ${unit} counts.`}</p>
            </Card>

            <Card className="p-4 space-y-3">
                {section(3, 'Plan your summons')}
                <p className="text-xs text-text-muted">The summon size decides which {unit}s come out as free extras, and that moves every {unit} after them. Mixing x{sizes.join(', x')} in the right order can give more, or better, {unit}s. Plans start from now ({nowText}) and assume the bulk sizes are unlocked.</p>
                <SandboxPanel onReset={() => setSandboxChance(null)} fields={[{ key: 'extraChance', label: pet ? 'Extra egg chance' : `Extra ${unit} chance`, value: chance, profileValue: profileChance, min: 0, ...treeLimits.personal(chanceNode), onChange: (v: number) => setSandboxChance(v) }]} />
                {!chance && <p className="text-xs text-amber-400">With a 0% extra chance no {unit} is free, so every size gives the same {unit}s. Set your extra chance above.</p>}
                <div className="grid gap-3 lg:grid-cols-2">
                    <div className="rounded-xl border border-border p-3 space-y-3">
                        <div className="flex items-center gap-2 font-semibold text-sm"><Route size={15} className="text-accent-primary" />Spend a budget</div>
                        <div className="flex flex-wrap items-end gap-3">
                            <label className="block text-xs text-text-secondary space-y-1"><span>{currencyName} you have</span><input type="number" min={0} value={currency} onChange={e => setCurrency(e.target.value)} placeholder="e.g. 5000" className="w-32 bg-bg-input border border-border rounded-lg px-3 py-2 text-sm" /></label>
                            <div className="space-y-1"><span className="block text-xs text-text-secondary">Aim for</span><div className="flex flex-wrap gap-1">{([['count', `Most ${unit}s`], ['rarity', 'Best rarities'], ['filter', 'Most that match']] as [Objective, string][]).map(([k, label]) => <button key={k} disabled={k === 'filter' && !filterSet(filter)} title={k === 'filter' && !filterSet(filter) ? 'Set what you want in step 2 first' : undefined} onClick={() => setObjective(k)} className={cn(chip, objective === k ? 'border-accent-primary bg-accent-primary/10 text-text-primary' : 'border-border text-text-muted', 'disabled:opacity-30')}>{label}</button>)}</div></div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            {planning ? <Button size="sm" variant="secondary" onClick={() => { planWorker.current?.terminate(); planWorker.current = null; setPlanning(false); }}><StopCircle size={14} className="mr-1" />Stop</Button>
                                : <Button size="sm" disabled={!budgetUnits || (objective === 'filter' && !filterSet(filter))} onClick={() => findPlan()}><Route size={14} className="mr-1" />Find the best plan</Button>}
                            <span className="text-[11px] text-text-muted">{budgetUnits ? `${budgetUnits.toLocaleString()} paid ${unit}s${budgetUnits === PLAN_MAX ? ' (the most it plans at once)' : ''}.` : `Enter your ${currencyName}.`}{costReduction ? ` Cost reduction ${(costReduction * 100).toFixed(2).replace(/\.?0+$/, '')}% from your trees.` : ''}{planning ? ' Large budgets take up to about 20 seconds.' : ''}</span>
                        </div>
                        {objective === 'rarity' && <p className="text-[11px] text-text-muted">Best rarities: the most of the top rarity, then the next one, and so on.</p>}
                        {plan && !planLive && <p className="text-xs text-amber-400">The seed, level, progress or extra chance changed since this plan: find it again.</p>}
                    </div>
                    <div className="rounded-xl border border-border p-3 space-y-3">
                        <div className="flex items-center gap-2 font-semibold text-sm"><Target size={15} className="text-accent-primary" />Get one {unit} for the least {currencyName}</div>
                        <p className="text-[11px] text-text-muted">The first {unit} that matches step 2, paid or free extra, and the order of sizes that reaches it cheapest.</p>
                        <div className="flex flex-wrap items-end gap-3">
                            <label className="block text-xs text-text-secondary space-y-1"><span>Look up to ({unit}s ahead)</span><input type="number" min={1} max={HUNT_MAX} value={horizon} onChange={e => setHorizon(e.target.value)} className="w-32 bg-bg-input border border-border rounded-lg px-3 py-2 text-sm" /></label>
                            {hunting ? <Button size="sm" variant="secondary" onClick={() => { planWorker.current?.terminate(); planWorker.current = null; setHunting(false); }}><StopCircle size={14} className="mr-1" />Stop</Button>
                                : <Button size="sm" disabled={!filterSet(filter) || !pricing.batches.length} onClick={findOne}><Search size={14} className="mr-1" />Find the cheapest way</Button>}
                        </div>
                        {!filterSet(filter) && <p className="text-[11px] text-amber-400">Set what you want in step 2 first.</p>}
                        {hunt && !huntLive && <p className="text-xs text-amber-400">The seed, level, progress, extra chance or filter changed since this search: search again.</p>}
                        {huntLive && !hunt.found && <p className="text-xs text-text-secondary">No {unit} matching in the next {hunt.horizon.toLocaleString()} {unit}s. Look further or widen step 2.</p>}
                    </div>
                </div>
                {planLive && <div className="rounded-xl border border-accent-primary/30 p-3 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2"><div className="font-semibold text-sm">{plan.target ? <>The best plan around {petName(rarityName(plan.target.unit.rarity), plan.target.unit.id)} (+{(plan.target.pos + 1).toLocaleString()}): </> : 'The best plan: '}{plan.plan.length.toLocaleString()} summons</div><Button size="sm" variant={route === 'plan' ? 'secondary' : 'primary'} onClick={() => setRoute(route === 'plan' ? null : 'plan')}>{route === 'plan' ? 'Stop following' : 'Follow this plan'}</Button></div>
                    <div className="flex flex-wrap gap-1">{runs(plan.plan).slice(0, 400).map((r, i) => <span key={i} className="rounded-md bg-accent-primary/10 border border-accent-primary/30 px-2 py-0.5 text-xs font-mono"><span className="text-text-muted">{i + 1}.</span> x{r.size}{r.count > 1 && <span className="text-text-muted"> ×{r.count}</span>}</span>)}{runs(plan.plan).length > 400 && <span className="text-xs text-text-muted">and {runs(plan.plan).length - 400} more steps.</span>}</div>
                    {plan.target && <p className="text-xs text-text-secondary">Gets that {unit} ({plan.target.free ? 'as a free extra' : 'paid'}), and spends the rest of your {currencyName} for {objective === 'rarity' ? 'the best rarities' : objective === 'filter' ? 'the most that match step 2' : `the most ${unit}s`} around it. The totals count every {unit} the plan summons, that one included.</p>}
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                        <Totals t={plan.totals} label="This plan" cost={planCost(plan.plan)} />
                        {plan.baselines.map((b: any) => <Totals key={b.size} t={b.totals} label={`Always x${b.size}${b.plan.some((x: number) => x !== b.size) ? ', the rest smaller' : ''}`} cost={planCost(b.plan)} />)}
                    </div>
                </div>}
                {huntLive && hunt.found && <div className="rounded-xl border border-accent-primary/30 p-3 space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2"><div className="font-semibold text-sm">The cheapest way: {hunt.cost.toLocaleString()} {currencyName} in {hunt.presses.toLocaleString()} summon{hunt.presses === 1 ? '' : 's'}</div><Button size="sm" variant={route === 'hunt' ? 'secondary' : 'primary'} onClick={() => setRoute(route === 'hunt' ? null : 'hunt')}>{route === 'hunt' ? 'Stop following' : 'Follow this way'}</Button></div>
                    <div className="flex flex-wrap items-center gap-3 rounded-lg bg-bg-input p-2">
                        <PetIcon rarity={hunt.hit.unit.rarity} id={hunt.hit.unit.id} size="w-10 h-10" />
                        <div className="min-w-[9rem]"><div className="text-sm font-semibold">{petName(rarityName(hunt.hit.unit.rarity), hunt.hit.unit.id)}</div><div className="text-[11px] text-text-muted">{rarityName(hunt.hit.unit.rarity)} · {unit} +{(hunt.hit.pos + 1).toLocaleString()} from now{hunt.hit.free ? ', as a free extra' : ', paid'} · number {(hunt.hit.index + 1).toLocaleString()} in the last summon</div></div>
                        <Stats stats={hunt.hit.unit.stats} />
                    </div>
                    <div className="flex flex-wrap gap-1">{runs(hunt.path).slice(0, 400).map((r, i) => <span key={i} className="rounded-md bg-accent-primary/10 border border-accent-primary/30 px-2 py-0.5 font-mono"><span className="text-text-muted">{i + 1}.</span> x{r.size}{r.count > 1 && <span className="text-text-muted"> ×{r.count}</span>}</span>)}{runs(hunt.path).length > 400 && <span className="text-text-muted">and {runs(hunt.path).length - 400} more steps.</span>}</div>
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-2">
                        <span className="text-text-secondary">Want more than this {unit}? Get it and spend the rest of your {currencyName} ({budgetUnits.toLocaleString()} paid {unit}s) for {objective === 'rarity' ? 'the best rarities' : objective === 'filter' ? 'the most that match' : `the most ${unit}s`} around it (set in "Spend a budget").</span>
                        <Button size="sm" variant="secondary" disabled={planning || !budgetUnits} onClick={() => findPlan({ pos: hunt.hit.pos, free: hunt.hit.free, unit: hunt.hit.unit })}><Route size={14} className="mr-1" />Plan around this {unit}</Button>
                    </div>
                    <div className="flex flex-wrap gap-2">{hunt.baselines.map((b: any) => <span key={b.size} className="rounded-lg bg-bg-input px-2 py-1">Always x{b.size}: {b.cost == null ? 'not within reach' : `${b.cost.toLocaleString()} ${currencyName}, ${b.presses.toLocaleString()} summon${b.presses === 1 ? '' : 's'}`}</span>)}</div>
                </div>}
            </Card>
            {following && steps.length > 0 && (() => {
                const done = wizStep >= steps.length, step = steps[Math.min(wizStep, steps.length - 1)];
                const units = timeline.future.filter((u: any) => u.batch >= step.from && u.batch <= step.to);
                const isTarget = (u: any) => (route === 'hunt' && u.n === hunt.hit.pos + 1) || (route === 'plan' && plan?.target && u.n === plan.target.pos + 1);
                const marked = (u: any) => isTarget(u) || (filterSet(filter) && unitMatches(u, filter, model.statRanges));
                const stepCost = (pricing.batches.find(b => b.units === step.size)?.cost ?? 0) * step.count;
                const spentBefore = steps.slice(0, wizStep).reduce((sum, x) => sum + (pricing.batches.find(b => b.units === x.size)?.cost ?? 0) * x.count, 0);
                const compact = units.length > 20, hits = units.filter(marked);
                // Pets: new eggs go last (EggSummonFinalizedAction.Execute appends to PlayerPetCollectionModel.Eggs), and the
                // pets screen (PetCollectionUiView.UpdateUi) sorts by rarity, highest first, with pets before eggs and eggs of a
                // rarity in that list order. So right after its summon a marked egg is this far from the back of its rarity's
                // eggs; hatching an older egg first does not move it, so they are listed oldest first.
                const fromBack = (f: any) => units.filter((u: any) => u.batch === f.batch && u.n > f.n && u.rarity === f.rarity).length + 1;
                const nth = (n: number) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
                const Row = ({ f }: { f: any }) => <div className={cn('flex flex-wrap items-center gap-3 rounded-lg bg-bg-input p-2', marked(f) && 'ring-2 ring-accent-primary')}>
                    <span className="text-xs text-text-muted w-12">+{f.n}</span>
                    <PetIcon rarity={f.rarity} id={f.id} size="w-8 h-8" />
                    <div className="min-w-[9rem]"><div className="text-sm font-semibold">{petName(rarityName(f.rarity), f.id)}{isTarget(f) && <span className="ml-2 text-xs text-accent-primary">the one you want</span>}</div><div className="text-[11px] text-text-muted">{rarityName(f.rarity)}{f.free && <span className="text-accent-primary"> · free extra</span>}{pet && ` · hatch ${hours(hatchTime(f.rarity))}`}</div></div>
                    <Stats stats={f.stats} />
                </div>;
                const title = `Step by step: ${route === 'hunt' ? `the way to one ${unit}` : 'the plan'}`;
                return <>
                <Card className="p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="text-sm"><div className="font-semibold">{title}</div><div className="text-xs text-text-muted">{done ? 'Every step is done.' : `Step ${wizStep + 1} of ${steps.length}: press x${step.size}${step.count > 1 ? ` ${step.count} times` : ' once'}.`}</div></div>
                    <Button size="sm" onClick={() => setWizOpen(true)}>{wizStep === 0 ? 'Start' : 'Open'} the steps</Button>
                </Card>
                {wizOpen && createPortal(<div data-wizard className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4" onClick={e => { if (e.target === e.currentTarget) setWizOpen(false); }}>
                <div role="dialog" aria-modal="true" aria-label={title} className="bg-bg-primary text-text-primary w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-xl border border-border shadow-2xl p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="font-semibold">{title}</h2>
                        <div className="flex items-center gap-2"><span className="text-xs text-text-muted">{done ? 'Done' : `Step ${wizStep + 1} of ${steps.length}`}</span><button aria-label="Close" onClick={() => setWizOpen(false)} className="text-text-muted hover:text-text-primary"><X size={18} /></button></div>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-accent-primary transition-[width] duration-200" style={{ width: `${(Math.min(wizStep, steps.length) / steps.length * 100).toFixed(1)}%` }} /></div>
                    {done ? <div className="space-y-2 text-sm">
                        <p>Every step is done. If each {unit} came out as shown, continue from the new seed: the list starts empty at the level and progress you are at now.</p>
                        <div className="flex flex-wrap gap-2"><Button size="sm" onClick={() => { setWizOpen(false); finishRoute(); }}>Continue from the new seed</Button><Button size="sm" variant="secondary" onClick={() => setWizStep(steps.length - 1)}>Back</Button></div>
                    </div> : <>
                        <div className="rounded-lg border border-accent-primary/40 bg-accent-primary/10 p-3 space-y-1">
                            <div className="text-xs uppercase tracking-wider text-text-muted">Do</div>
                            <div className="text-lg font-semibold">Press x{step.size}{step.count > 1 ? ` ${step.count} times` : ' once'}</div>
                            <div className="text-xs text-text-secondary">Summon{step.count > 1 ? `s ${step.from} to ${step.to}` : ` ${step.from}`} of {routeSizes!.length.toLocaleString()} · {stepCost.toLocaleString()} {currencyName} (spent before this step: {spentBefore.toLocaleString()})</div>
                        </div>
                        <div className="space-y-1">
                            <div className="text-xs uppercase tracking-wider text-text-muted">You will get {units.length.toLocaleString()} {unit}{units.length === 1 ? '' : 's'}{units.some((u: any) => u.free) ? `, ${units.filter((u: any) => u.free).length} free` : ''}{hits.length ? `, ${hits.length} marked` : ''}</div>
                            {compact ? <>
                                <div className="space-y-1">{Array.from({ length: step.count }, (_, i) => step.from + i).map(b => <div key={b} className="flex flex-wrap items-center gap-1"><span className="text-[10px] text-text-muted w-20">Summon {b}</span>{units.filter((u: any) => u.batch === b).map((u: any) => <div key={u.n} title={`+${u.n} ${petName(rarityName(u.rarity), u.id)}, ${rarityName(u.rarity)}${u.free ? ', free extra' : ''}`} className={cn('rounded-lg', marked(u) && 'ring-2 ring-accent-primary')}><PetIcon rarity={u.rarity} id={u.id} size="w-7 h-7" /></div>)}</div>)}</div>
                                {hits.length > 0 && <div className="space-y-1"><div className="text-xs text-text-secondary">Marked in this step:</div>{hits.map((f: any) => <Row key={f.n} f={f} />)}</div>}
                            </> : <div className="space-y-1">{units.map((f: any, i: number) => <div key={f.n}>
                                {step.count > 1 && (i === 0 || units[i - 1].batch !== f.batch) && <div className="mt-2 mb-1 text-[10px] font-bold uppercase tracking-wider text-text-muted">Summon {f.batch} · level {f.level}</div>}
                                <Row f={f} />
                            </div>)}</div>}
                        </div>
                        {pet && hits.length > 0 && <div className="rounded-lg border border-accent-primary/40 p-3 space-y-1">
                            <div className="text-xs uppercase tracking-wider text-text-muted">Then hatch</div>
                            {hits.map((f: any) => <div key={f.n} className="flex flex-wrap items-center gap-2 text-sm"><PetIcon rarity={f.rarity} id={f.id} size="w-7 h-7" /><span>{step.count > 1 ? `After summon ${f.batch}: the ` : 'The '}<b>{nth(fromBack(f))} {rarityName(f.rarity)} egg from the back</b>: {petName(rarityName(f.rarity), f.id)} (+{f.n})</span></div>)}
                            <p className="text-[11px] text-text-muted">In your pets screen, eggs are sorted by rarity and keep the order you summoned them in, so new ones go last. Hatch each one right after its summon, in this order, or put it in a hatch slot: eggs in a hatch slot leave the list. Every later egg of the same rarity pushes it one place back.</p>
                        </div>}
                        <p className="text-[11px] text-text-muted">{filterSet(filter) || route === 'hunt' || plan?.target ? 'Outlined: matches the filter. ' : ''}If what comes out is different, stop: the seed, level, progress or extra chance above is not right.</p>
                        <div className="flex flex-wrap gap-2">
                            <Button size="sm" variant="secondary" disabled={wizStep === 0} onClick={() => setWizStep(n => n - 1)}>Back</Button>
                            <Button size="sm" onClick={() => setWizStep(n => n + 1)}>Done, next step</Button>
                            {steps.length > 1 && <select value={wizStep} onChange={e => setWizStep(Number(e.target.value))} className="bg-bg-input border border-border rounded-lg px-2 py-1 text-xs">{steps.map((x, i) => <option key={i} value={i}>Step {i + 1}: x{x.size}{x.count > 1 ? ` ×${x.count}` : ''}</option>)}</select>}
                        </div>
                    </>}
                </div></div>, document.body)}
                </>;
            })()}
            <Card className="p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    {section(4, `Next ${unit}s you summon`)}
                    <div className="flex flex-wrap gap-2">
                        <Button variant="secondary" size="sm" disabled={!all.length} onClick={() => exportCsv(all, 'all')}><Download size={15} className="mr-1" />CSV, all ({all.length.toLocaleString()})</Button>
                        {filterSet(filter) && <Button variant="secondary" size="sm" disabled={!matching.length} onClick={() => exportCsv(matching, 'matching')}><Download size={15} className="mr-1" />CSV, matching ({matching.length.toLocaleString()})</Button>}
                    </div>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                    <Select label={following ? 'Summon size after the route' : 'Summon size'} value={batchSize} onChange={setBatch}>{sizes.map(n => <option key={n} value={n}>x{n}</option>)}</Select>
                    <label className="block text-xs text-text-secondary space-y-1"><span>{Unit}s to forecast</span><input type="number" min={1} max={AHEAD_MAX} value={ahead} onChange={e => setAhead(e.target.value)} className="w-28 bg-bg-input border border-border rounded-lg px-3 py-2 text-sm" /></label>
                    {filterSet(filter) && <label className="flex items-center gap-2 pb-2 text-xs"><input type="checkbox" checked={onlyMatches} onChange={e => setOnlyMatches(e.target.checked)} />Only the ones that match step 2</label>}
                </div>
                <p className="text-xs text-text-muted">From now, {following ? `following the ${route === 'hunt' ? 'cheapest way' : 'plan'} (always listed to its end), then x${batchSize}` : `summoning x${batchSize} at a time`}, with a {(chance * 100).toFixed(2).replace(/\.?0+$/, '')}% extra chance. Free extras come right after the paid {unit}s of their summon. The CSV has every {unit} forecast here{following ? ', with the step of the route each one comes from' : ''}.</p>
                <div className="space-y-1">{listed.slice(0, page * PAGE).map((f: any, i: number) => { const multi = sizeOf(f.batch) > 1, st = stepOf(f.batch); return <div key={f.n}>
                    {multi && (i === 0 || listed[i - 1].batch !== f.batch) && <div className="mt-2 mb-1 text-[10px] font-bold uppercase tracking-wider text-text-muted">{st != null && <span className="text-accent-primary">Step {st} · </span>}Summon {f.batch} · x{sizeOf(f.batch)} · level {f.level}</div>}
                    <div className={cn('flex flex-wrap items-center gap-3 rounded-lg bg-bg-input p-2', !onlyMatches && isMatch(f) && 'ring-2 ring-accent-primary')}>
                        <span className="text-xs text-text-muted w-12">+{f.n}</span>
                        <PetIcon rarity={f.rarity} id={f.id} size="w-8 h-8" />
                        <div className="min-w-[9rem]"><div className="text-sm font-semibold">{petName(rarityName(f.rarity), f.id)}</div><div className="text-[11px] text-text-muted">{rarityName(f.rarity)}{f.free && <span className="text-accent-primary"> · free extra</span>}{!multi && ` · ${st != null ? `step ${st}, ` : ''}summon ${f.batch}, level ${f.level}`}{pet && ` · hatch ${hours(hatchTime(f.rarity))}`}</div></div>
                        <Stats stats={f.stats} />
                    </div>
                </div>; })}</div>
                {!listed.length && <p className="text-sm text-text-muted">No {unit} in the forecast matches step 2. Forecast more {unit}s or widen it.</p>}
                {listed.length > page * PAGE && <Button variant="secondary" size="sm" onClick={() => setPage(n => n + 1)}>Show {Math.min(PAGE, listed.length - page * PAGE)} more ({(listed.length - page * PAGE).toLocaleString()} left)</Button>}
            </Card>
        </>}
        </>}
    </div>;
}
