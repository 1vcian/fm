import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Plus, Trash2, ChevronLeft, ChevronRight, Check, X, HelpCircle, ImagePlus, Loader2 } from 'lucide-react';
import { Button } from '../UI/Button';
import { ItemThumbnail } from './ItemPicker';
import { SLOTS, Roll, blankRoll, bonusOptions, statCount, statName } from './model';
import { cn, getAgeBgStyle, getAgeIconStyle } from '../../lib/utils';
import { resolveTextureVersion } from '../../utils/ascensionUtils';
import { useItemReader } from './useItemReader';

const selectClass = 'w-full bg-bg-input border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent-primary';

export function Select({ label, value, onChange, children }: { label: string; value: string | number; onChange: (value: string) => void; children: ReactNode }) {
    return (
        <label className="block text-xs text-text-secondary space-y-1">
            <span>{label}</span>
            <select aria-label={label} className={selectClass} value={value} onChange={e => onChange(e.target.value)}>{children}</select>
        </label>
    );
}

interface RollEditorProps {
    title: string;
    rolls: Roll[];
    selected: number;
    onSelect: (index: number) => void;
    onChange: (rolls: Roll[]) => void;
    config: any;
    ascension: number;
    version: string;
    forgeLevel: string | number;
    artwork: (age: number, type: number, idx: number, config: any) => string | null;
    historyOpen: boolean;
    onHistoryToggle: (open: boolean) => void;
    maxRolls?: number;
}

const PERCENT = /^\d+(?:[.,]\d{1,4})?$/;

/** True when a roll has everything the search can use: skipped, or every substat slot named with a valid value. */
export function rollComplete(roll: Roll, config: any, ascension: number) {
    if (roll.skip) return true;
    const count = statCount(config, ascension, roll.age);
    const filled = roll.stats.filter(s => String(s.k) !== '' && PERCENT.test(String(s.percent).replace(/^-/, '').trim())).length;
    return count === 0 ? String(roll.idx) !== '' || String(roll.displayLevel ?? '').trim() !== '' : filled === count;
}

const sectionLabel = 'text-[11px] font-bold uppercase tracking-wider text-text-muted';
const chip = 'rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors';

export function RollEditor({ title, rolls, selected, onSelect, onChange, config, ascension, version, artwork, maxRolls = 100 }: RollEditorProps) {
    const active = rolls[selected] ?? rolls[0];
    const texture = resolveTextureVersion(version === 'legacy211' ? '2026_10_27_09_45' : version);
    const strip = useRef<HTMLDivElement>(null);
    const focusNext = useRef<string | null>(null);
    const reader = useItemReader();
    const fileRef = useRef<HTMLInputElement>(null);
    const [reading, setReading] = useState<{ done: number; total: number } | null>(null);
    const [readNotes, setReadNotes] = useState<string[]>([]);

    // Screenshots of item popups, in the order chosen: the first fills this forge when it is still empty, the rest are added after the last one.
    async function readScreens(files: File[]) {
        if (!files.length || !reader.ready) return;
        const empty = (r: Roll) => !r.skip && r.stats.every(s => String(s.k) === '' && !s.percent) && String(r.idx) === '';
        let list = [...rolls], at = empty(active) ? selected : -1;
        const notes: string[] = [];
        setReading({ done: 0, total: files.length });
        for (let n = 0; n < files.length; n++) {
            try {
                const { roll, warnings } = await reader.read(files[n]);
                const filled: Roll = { ...blankRoll(roll.age ?? active.age, roll.type ?? active.type), ...roll } as Roll;
                if (at >= 0) { list[at] = filled; at = -1; } else if (list.length < maxRolls) list = [...list, filled];
                warnings.forEach(w => notes.push(`${files[n].name}: ${w}`));
            } catch (e) { notes.push(`${files[n].name}: ${(e as Error).message}`); }
            setReading({ done: n + 1, total: files.length });
        }
        onChange(list);
        onSelect(empty(active) ? selected : Math.max(0, list.length - 1));
        setReadNotes(notes);
        setReading(null);
    }

    // After a substat is picked, move the cursor to its value box.
    useEffect(() => {
        if (!focusNext.current) return;
        document.getElementById(focusNext.current)?.focus();
        focusNext.current = null;
    });
    useEffect(() => {
        strip.current?.querySelector<HTMLElement>(`[data-roll="${selected}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [selected]);

    const itemName = (r: Roll) => String(r.idx) === '' ? 'Not sure which ' + SLOTS[r.type].toLowerCase() : config.names[`${r.age}:${r.type}:${r.idx}`] ?? 'Item unavailable in this data';
    const patchRoll = (patch: Partial<Roll>) => onChange(rolls.map((r, i) => i === selected ? { ...r, ...patch } : r));
    const count = statCount(config, ascension, active.age);
    const slots = Math.max(count, active.stats.length);
    const stats = Array.from({ length: slots }, (_, i) => active.stats[i] ?? { k: '', percent: '' });
    const setStat = (index: number, patch: Partial<Roll['stats'][number]>) => {
        const next = stats.map((s, i) => i === index ? { ...s, ...patch } : { ...s });
        patchRoll({ stats: next });
    };
    const locked = (age: number) => (config.ageUnlockAscension?.[age] ?? 0) > ascension;
    const indices: number[] = (config.items[active.age] ?? []).find((g: any) => g.type === active.type)?.indices ?? [];
    const complete = rollComplete(active, config, ascension);
    const isLast = selected >= rolls.length - 1;

    const addRoll = () => {
        if (rolls.length >= maxRolls) return;
        onChange([...rolls, blankRoll(active.age, active.type)]);
        onSelect(rolls.length);
    };
    const next = () => (isLast ? addRoll() : onSelect(selected + 1));
    const removeRoll = () => {
        const list = rolls.filter((_, i) => i !== selected);
        onChange(list.length ? list : [blankRoll()]);
        onSelect(Math.max(0, Math.min(selected, list.length - 1)));
    };
    const inputId = (i: number) => `forge-${title.length}-${selected}-stat-${i}`;

    return (
        <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
                <h2 className="text-lg font-semibold">{title}</h2>
                <div className="flex items-center gap-2">
                    <span className="text-xs text-text-muted">{rolls.filter(r => rollComplete(r, config, ascension)).length} of {rolls.length} complete</span>
                    <Button variant="secondary" size="sm" disabled={!reader.ready || !!reading} onClick={() => fileRef.current?.click()} title="Screenshots of the item popups, in the order you forged them">
                        {reading ? <><Loader2 size={14} className="mr-1 animate-spin" />Reading {reading.done}/{reading.total}</> : <><ImagePlus size={14} className="mr-1" />Read screenshots</>}
                    </Button>
                    <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={e => { const files = [...(e.target.files ?? [])].sort((a, b) => a.lastModified - b.lastModified || a.name.localeCompare(b.name)); e.target.value = ''; readScreens(files); }} />
                </div>
            </div>
            {readNotes.length > 0 && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-2 text-[11px] text-amber-200 space-y-0.5">
                    <div className="flex justify-between gap-2"><span className="font-semibold">Check these forges</span><button onClick={() => setReadNotes([])} className="text-text-muted hover:text-text-primary"><X size={12} /></button></div>
                    {readNotes.map((n, i) => <div key={i}>{n}</div>)}
                </div>
            )}
            <p className="text-[11px] text-text-muted -mt-2">Tip: select the screenshots of the item popups all at once, in the order you forged them. Every value read is filled in for you to check.</p>

            {/* Every forge in order: tap one to edit it. */}
            <div ref={strip} className="flex gap-2 overflow-x-auto pb-1">
                {rolls.map((r, i) => {
                    const done = rollComplete(r, config, ascension);
                    return (
                        <button key={i} data-roll={i} aria-current={selected === i ? 'step' : undefined} onClick={() => onSelect(i)} title={`Forge #${i + 1}: ${r.skip ? 'unknown' : itemName(r)}`}
                            className={cn('relative shrink-0 w-16 rounded-xl border p-1.5 flex flex-col items-center gap-1', selected === i ? 'border-accent-primary bg-accent-primary/10' : 'border-border hover:bg-white/5')}>
                            <span className="rounded-lg" style={r.skip ? undefined : getAgeBgStyle(r.age)}>
                                <ItemThumbnail size="w-10 h-10" src={!r.skip && String(r.idx) !== '' ? artwork(r.age, r.type, Number(r.idx), config) : null} name={r.skip ? 'Unknown' : itemName(r)} />
                            </span>
                            <span className="text-[10px] text-text-secondary">#{i + 1}</span>
                            <span className={cn('absolute top-1 right-1 w-4 h-4 rounded-full flex items-center justify-center', done ? 'bg-green-500/90' : 'bg-white/10')}>{done && <Check size={10} strokeWidth={3} />}</span>
                        </button>
                    );
                })}
                <button onClick={addRoll} disabled={rolls.length >= maxRolls} aria-label="Add forge" className="shrink-0 w-16 rounded-xl border border-dashed border-border text-text-muted hover:text-accent-primary hover:border-accent-primary/60 flex flex-col items-center justify-center gap-1 disabled:opacity-40">
                    <Plus size={18} /><span className="text-[10px]">Add</span>
                </button>
            </div>

            <div className="rounded-xl border border-border bg-black/10 p-3 sm:p-4 space-y-4">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1">
                        <Button aria-label="Previous forge" variant="ghost" size="sm" disabled={selected === 0} onClick={() => onSelect(selected - 1)}><ChevronLeft size={18} /></Button>
                        <h3 className="font-semibold whitespace-nowrap">Forge #{selected + 1}</h3>
                        <Button aria-label="Next forge" variant="ghost" size="sm" disabled={isLast} onClick={() => onSelect(selected + 1)}><ChevronRight size={18} /></Button>
                    </div>
                    <div className="flex items-center gap-1">
                        <button onClick={() => patchRoll({ skip: !active.skip })} className={cn(chip, 'whitespace-nowrap', active.skip ? 'border-accent-primary text-accent-primary bg-accent-primary/10' : 'border-border text-text-secondary hover:text-text-primary')} title="Keeps the position of a forge you did not see, so the ones after it stay in order">
                            <HelpCircle size={12} className="inline mr-1 -mt-0.5" />Didn't see it
                        </button>
                        <button aria-label={`Remove forge ${selected + 1}`} onClick={removeRoll} className="p-2 text-text-muted hover:text-red-400"><Trash2 size={16} /></button>
                    </div>
                </div>

                {active.skip ? (
                    <p className="text-sm text-text-secondary">This forge is counted but not checked: the forges after it keep their positions.</p>
                ) : (
                    <>
                        <div className="space-y-2">
                            <div className={sectionLabel}>Age</div>
                            <div className="flex flex-wrap gap-1.5">
                                {config.ageNames.map((name: string, a: number) => locked(a) ? null : (
                                    <button key={a} onClick={() => patchRoll({ age: a, idx: '' })} aria-pressed={active.age === a}
                                        className={cn(chip, 'flex items-center gap-1.5', active.age === a ? 'border-accent-primary text-text-primary' : 'border-border text-text-secondary hover:text-text-primary hover:border-white/30')}
                                        style={active.age === a ? getAgeBgStyle(a) : undefined}>
                                        <span style={getAgeIconStyle(a, 16, texture)} className="shrink-0 rounded-sm" />{name}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div className="space-y-2">
                            <div className={sectionLabel}>Equipment</div>
                            <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5">
                                {SLOTS.map((name, t) => {
                                    const first = (config.items[active.age] ?? []).find((g: any) => g.type === t)?.indices?.[0];
                                    return (
                                        <button key={t} onClick={() => patchRoll({ type: t, idx: '' })} aria-pressed={active.type === t}
                                            className={cn('rounded-xl border p-1.5 flex flex-col items-center gap-1', active.type === t ? 'border-accent-primary bg-accent-primary/10' : 'border-border hover:bg-white/5')}>
                                            <ItemThumbnail size="w-9 h-9" src={first == null ? null : artwork(active.age, t, first, config)} name={name} />
                                            <span className="text-[10px] text-text-secondary">{name}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        <div className="space-y-2">
                            <div className="flex items-baseline justify-between gap-2">
                                <div className={sectionLabel}>Item <span className="normal-case font-normal tracking-normal">(optional, narrows the next predictions)</span></div>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                                <button onClick={() => patchRoll({ idx: '' })} aria-pressed={String(active.idx) === ''} className={cn('rounded-xl border px-2 flex items-center gap-1 text-[11px]', String(active.idx) === '' ? 'border-accent-primary bg-accent-primary/10 text-text-primary' : 'border-border text-text-secondary hover:bg-white/5')}>Not sure</button>
                                {indices.map(idx => {
                                    const name = config.names[`${active.age}:${active.type}:${idx}`];
                                    const ranged = active.type === 5 ? config.weapons?.[`${active.age}:${idx}`] : null;
                                    return (
                                        <button key={idx} onClick={() => patchRoll({ idx })} aria-pressed={String(active.idx) === String(idx)} title={name}
                                            className={cn('rounded-xl border p-1 pr-2 flex items-center gap-1.5', String(active.idx) === String(idx) ? 'border-accent-primary bg-accent-primary/10' : 'border-border hover:bg-white/5')}>
                                            <span className="rounded-lg" style={getAgeBgStyle(active.age)}><ItemThumbnail size="w-9 h-9" src={artwork(active.age, active.type, idx, config)} name={name} /></span>
                                            <span className="text-left leading-tight"><span className="block text-[11px]">{name}</span>{ranged != null && <span className="block text-[10px] text-text-muted">{ranged ? 'Ranged' : 'Melee'}</span>}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        <div className="space-y-2">
                            <div className={sectionLabel}>Substats {count > 0 && <span className="normal-case font-normal tracking-normal">({count} on this item, type the values exactly as shown)</span>}</div>
                            {count === 0 && !active.stats.length && <p className="text-xs text-text-muted">No substats at this age before ascension. Pick the item, or enter its level below.</p>}
                            <div className="grid gap-2">
                                {stats.map((s, i) => {
                                    const options = bonusOptions(config, active, i).filter(o => o.id !== '');
                                    const range = String(s.k) !== '' ? config.statRanges[Number(s.k)] : null;
                                    const valid = PERCENT.test(String(s.percent).replace(/^-/, '').trim());
                                    if (String(s.k) === '') return (
                                        <div key={i} className="rounded-lg border border-dashed border-border p-2">
                                            <div className="text-[11px] text-text-muted mb-1.5">Substat {i + 1}: pick it</div>
                                            <div className="flex flex-wrap gap-1">
                                                {options.map(o => (
                                                    <button key={o.id} disabled={(o as { disabled?: boolean }).disabled} onClick={() => { focusNext.current = inputId(i); setStat(i, { k: o.id, percent: '' }); }}
                                                        className={cn(chip, 'border-border text-text-secondary hover:text-text-primary hover:border-accent-primary/60 disabled:opacity-30 disabled:pointer-events-none')}>{o.name}</button>
                                                ))}
                                            </div>
                                        </div>
                                    );
                                    return (
                                        <div key={i} className={cn('rounded-lg border p-2 flex flex-wrap items-center gap-2', valid ? 'border-green-500/40 bg-green-500/5' : 'border-border')}>
                                            <button onClick={() => setStat(i, { k: '', percent: '' })} className={cn(chip, 'border-accent-primary/50 text-text-primary bg-accent-primary/10 flex items-center gap-1')} title="Change substat">
                                                {statName(s.k)}<X size={12} className="opacity-60" />
                                            </button>
                                            <label className="flex items-center gap-1.5 flex-1 min-w-[8rem]">
                                                <input id={inputId(i)} aria-label={`Forge ${selected + 1} ${statName(s.k)} percentage`} type="text" inputMode="decimal" value={s.percent}
                                                    onFocus={e => e.target.select()}
                                                    onChange={e => { if (/^-?[0-9.,]*$/.test(e.target.value)) setStat(i, { percent: e.target.value }); }}
                                                    onKeyDown={e => { if (e.key === 'Enter') { const nextEmpty = stats.findIndex((t, j) => j > i && String(t.k) !== ''); if (nextEmpty >= 0) document.getElementById(inputId(nextEmpty))?.focus(); else if (rollComplete(active, config, ascension)) next(); } }}
                                                    placeholder="e.g. 9.67" className="w-full bg-bg-input border border-border rounded-md px-2.5 py-1.5 text-base font-mono focus:border-accent-primary outline-none" />
                                                <span className="text-text-muted text-sm">%</span>
                                            </label>
                                            {range && <span className="text-[10px] text-text-muted">{+(range.lower * 100).toFixed(2)} to {+(range.upper * 100).toFixed(2)}%</span>}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        <details className="text-xs">
                            <summary className="cursor-pointer text-text-muted">Item level (optional)</summary>
                            <input type="number" min={1} max={149} value={active.displayLevel ?? ''} onChange={e => patchRoll({ displayLevel: e.target.value })} placeholder="Level shown on the item" className="mt-2 w-40 bg-bg-input border border-border rounded-md px-2.5 py-1.5 text-sm focus:border-accent-primary outline-none" />
                        </details>
                    </>
                )}

                <div className="flex items-center justify-between gap-2 pt-1 border-t border-border">
                    <span className={cn('text-xs', complete ? 'text-green-400' : 'text-text-muted')}>{complete ? 'Forge complete' : 'Fill in the substats to use this forge'}</span>
                    <Button size="sm" onClick={next} disabled={isLast && rolls.length >= maxRolls}>{isLast ? <><Plus size={15} className="mr-1" />Next forge</> : <>Next forge<ChevronRight size={15} className="ml-1" /></>}</Button>
                </div>
            </div>
        </div>
    );
}
