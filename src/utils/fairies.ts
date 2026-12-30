/**
 * Fairies: the seasonal LiveOps feature added in 2.9.0. Mechanics read from libil2cpp.so of
 * 2.13.0 (config 2026_12_21_11_23):
 *
 *   FairyHelpers.GetSteps (RVA 0x7C7C394):
 *     steps = (int)((Stats.GetTotal(node) - Stats.GetPart(Fairy, node)) / TrackedStat.FixedValue)
 *             a plain division of fixed point numbers (millionths), rounded down: the 0.001
 *             tolerance and the display rounding of the earlier builds are gone. No tracked stat
 *             (a flat fairy) is one step.
 *     node is the whole StatNode (stat, layer, condition, target). Only the item, pet and mount
 *     substats have the tracked nodes (SecondaryStatLibrary), so the total is the substat pool.
 *   FairyHelpers.GetBonusAtLevel (0x7C7C768): FixedValue + BonusPerLevel * (level - 1)
 *   FairyHelpers.GetBonus (0x7C7C544): steps * bonus, at most MaxValue when that is not 0
 *     (HasMax 0x7C7C814). The limit is on what the fairy gives, not on the target's total.
 *   Stats.IsIncludedInPowerCalculation (0x7C04F0C): never for StatSource.Fairy.
 *
 * The rows are NOT in the client config archive: they arrive inside FairiesEventConfig.Stats
 * with the live event (ServerGameConfig LiveOps template), in the order of
 * FairiesVisualConfig.Fairies: Mira, Tira, Lora. SEASON_STATS is the event live from 2026-12-29
 * 11:00 to 2027-02-22 11:00 UTC, as the server sent it on 2026-12-30. It must be replaced each
 * season.
 */

export type FairyName = 'Mira' | 'Tira' | 'Lora';

export const FAIRIES: { name: FairyName; texture: string }[] = [
    { name: 'Lora', texture: 'FairyIconLora.png' },
    { name: 'Mira', texture: 'FairyIconMira.png' },
    { name: 'Tira', texture: 'FairyIconTira.png' },
];

/** Only for the screenshot card reader (ocr/cardReader.ts), which gets no configs: the top level of FairyUpgradesLibrary (levels 2..20 in 2026_10_08_09_03). UI code reads the library. */
export const FAIRY_MAX_LEVEL = 20;

/**
 * statEngine secondaryStats pools a fairy can grant into (SecondaryStatType in game).
 * reflectChance has no pool and lands on the final stat.
 */
export type FairyTargetStat = 'criticalChance' | 'blockChance' | 'reflectChance' | 'criticalDamageReduction' | 'nthAttackDamageMulti' | 'damageMulti'
    | 'lifeSteal' | 'rangedDamageMulti' | 'doubleDamageChance';

/** statEngine secondaryStats pools a fairy can read. */
export type FairyRequiredStat = 'skillDamageMulti' | 'skillCooldownMulti' | 'healthMulti' | 'attackSpeed' | 'lifeSteal';

export interface SeasonFairyStat {
    /** statEngine secondaryStats pool the fairy grants into (SecondaryStatType in game). */
    targetStat: FairyTargetStat;
    targetLabel: string;
    /** Stats[0].FixedValue: what one step gives at level 1. */
    targetStatBonus: number;
    /** BonusPerLevel. */
    targetStatBonusPerLevel: number;
    /** statEngine secondaryStats pool the conversion reads (TrackedStat); null for a flat fairy. */
    requiredStat: FairyRequiredStat | null;
    requiredLabel: string;
    /** TrackedStat.FixedValue: how much of it makes a step. */
    requiredStatValueDivider: number;
    /** Skill Cooldown substats are reductions, so their steps read as "-1%" in game. */
    requiredStatIsReduction?: boolean;
    /** Stats[0].MaxValue: the most the fairy can give; null when it has none (0 in the data). */
    maxBonus: number | null;
}

export const SEASON_STATS: Record<FairyName, SeasonFairyStat> = {
    Mira: {
        targetStat: 'lifeSteal',
        targetLabel: 'Life Steal',
        targetStatBonus: 0.0211,
        targetStatBonusPerLevel: 0.0025,
        requiredStat: 'healthMulti',
        requiredLabel: 'Health',
        requiredStatValueDivider: 0.05,
        maxBonus: null,
    },
    Tira: {
        targetStat: 'rangedDamageMulti',
        targetLabel: 'Ranged Damage',
        targetStatBonus: 0.0122,
        targetStatBonusPerLevel: 0.0017,
        requiredStat: 'attackSpeed',
        requiredLabel: 'Attack Speed',
        requiredStatValueDivider: 0.1,
        maxBonus: null,
    },
    Lora: {
        targetStat: 'doubleDamageChance',
        targetLabel: 'Double Chance',
        targetStatBonus: 0.0335,
        targetStatBonusPerLevel: 0.0035,
        requiredStat: 'lifeSteal',
        requiredLabel: 'Life Steal',
        requiredStatValueDivider: 0.1,
        maxBonus: null,
    },
};

/**
 * The preset builds files (scripts/build_presets.ts), newest first: the season they were searched
 * with, the first version they exist for, and the substat perfections (% of the top roll)
 * published for it. Versions before all of them have ProfilePresets.json (100% only).
 */
const PRESET_SEASONS: { id: string; since: string; perfections: number[] }[] = [
    { id: 'fairies_2026_12', since: '2026_12_21_11_23', perfections: [100] },
    { id: 'fairies_2026_11', since: '2026_10_27_09_45', perfections: [80, 85, 90, 95, 100] },
];
const presetSeason = (version: string | null | undefined) => PRESET_SEASONS.find(s => !!version && version >= s.since);

/** The perfections a version's preset builds come in. */
export const presetPerfections = (version: string | null | undefined) => presetSeason(version)?.perfections ?? [100];

/** "ProfilePresets.json", "ProfilePresets.fairies_2026_11.p90.json": the file of a version at a perfection. */
export const presetsFileBase = (version: string | null | undefined, perfection = 100) => {
    const season = presetSeason(version);
    return `ProfilePresets${season ? `.${season.id}` : ''}${perfection < 100 ? `.p${perfection}` : ''}.json`;
};

/** As presetsFileBase, falling back to 100% when the perfection is not published. */
export const presetsFileName = (version: string | null | undefined, perfection = 100) =>
    presetsFileBase(version, presetPerfections(version).includes(perfection) ? perfection : 100);

/** The bonus one step grants at a given fairy level (binary: base + growth x (level - 1)). */
export function fairyPerStep(cfg: SeasonFairyStat, level: number): number {
    return cfg.targetStatBonus + cfg.targetStatBonusPerLevel * (Math.max(1, level) - 1);
}

/** Fixed point as the game divides (FD6, millionths): 0.3 / 0.1 is 3 steps, never 2.9999. */
const millionths = (v: number) => Math.round(v * 1e6);

/** What the fairy gives for a required total (GetSteps, GetBonus). */
export function fairyRawBonus(cfg: SeasonFairyStat, level: number, requiredTotal: number): number {
    const steps = cfg.requiredStatValueDivider
        ? Math.max(0, Math.floor(millionths(requiredTotal) / millionths(cfg.requiredStatValueDivider)))
        : 1;
    const bonus = steps * fairyPerStep(cfg, level);
    return cfg.maxBonus === null ? bonus : Math.min(bonus, cfg.maxBonus);
}

/** A share as a percentage with up to two decimals: "2.11%", "5%". */
export const fairyPct = (v: number) => `${Math.round(v * 1e4) / 100}%`;

/** "+X Target" (flat) or "+X Target per +Y Required equipped", plus ", up to +Z" with a limit. */
export function fairySummary(cfg: SeasonFairyStat, level: number): string {
    const gain = `+${fairyPct(fairyPerStep(cfg, level))} ${cfg.targetLabel}`;
    const per = cfg.requiredStatValueDivider && cfg.requiredStat
        ? ` per ${cfg.requiredStatIsReduction ? '-' : '+'}${fairyPct(cfg.requiredStatValueDivider)} ${cfg.requiredLabel} equipped`
        : '';
    return gain + per + (cfg.maxBonus === null ? '' : `, up to +${fairyPct(cfg.maxBonus)}`);
}
