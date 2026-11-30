import { useMemo } from 'react';
import { readScreenshotAs } from '../../utils/ocr/guidedSync';
import { buildGameDictionaries } from '../../utils/ocr/gameLocalization';
import { loadLangChoice, resolveLang } from '../../utils/ocr/ocrLanguage';
import { setOcrLanguage } from '../../utils/ocr/ocrEngine';
import { useGameData } from '../../hooks/useGameData';
import { useGameLimits } from '../../hooks/useGameLimits';
import { SLOTS, STAT_IDS, type Roll } from './model';

/** The OCR's slot names (AutoItemMapping) as the predictor's SLOTS index. */
const OCR_SLOT: Record<string, number> = { Helmet: 0, Body: 1, Gloves: 2, Necklace: 3, Ring: 4, Weapon: 5, Shoe: 6, Belt: 7 };

export interface ItemScreenRead { roll: Partial<Roll>; warnings: string[]; confidence: number }

/**
 * The item popup reader used by AutoSync (readItem), turned into a forge roll: age, slot, item, level and
 * substats as printed. Everything read is a suggestion for the user to check.
 */
export function useItemReader(): { ready: boolean; read: (file: File) => Promise<ItemScreenRead> } {
    const { data: autoItemMapping } = useGameData<any>('AutoItemMapping.json');
    const { data: skillLibrary } = useGameData<any>('SkillLibrary.json');
    const { data: spriteMapping } = useGameData<any>('ManualSpriteMapping.json');
    const { data: localization } = useGameData<any>('Localization.json');
    const { data: secondaryStatLibrary } = useGameData<any>('SecondaryStatLibrary.json');
    const limits = useGameLimits();

    return useMemo(() => {
        const ready = !!(autoItemMapping && skillLibrary && spriteMapping && secondaryStatLibrary && limits);
        if (!ready) return { ready: false, read: async () => { throw new Error('The screenshot reader is still loading.'); } };
        const lang = resolveLang(loadLangChoice());
        const dicts = { ...buildGameDictionaries({ autoItemMapping, skillLibrary, spriteMapping, secondaryStatLibrary, localization, langs: [...new Set(['en', lang])] }), limits };
        return {
            ready: true,
            read: async (file: File) => {
                setOcrLanguage(lang);
                const r = await readScreenshotAs(file, 'item', dicts);
                const item = r.item;
                if (!item) throw new Error('No item found in this screenshot.');
                const warnings = [...r.warnings];
                const roll: Partial<Roll> = { age: item.ageIdx, idx: '', displayLevel: item.level ?? '' };
                const key = item.itemKey?.split('_');
                const slot = key ? OCR_SLOT[key[1]] : item.slot ? OCR_SLOT[item.slot] : undefined;
                if (slot != null) roll.type = slot; else warnings.push('Equipment slot not read: pick it.');
                if (key && slot != null) roll.idx = Number(key[2]);
                roll.stats = item.substats.filter(s => s.statId).map(s => {
                    const k = STAT_IDS.indexOf(s.statId!);
                    return { k: k >= 0 ? String(k) : '', percent: String(+s.value.toFixed(4)) };
                }).filter(s => s.k !== '');
                if (roll.stats.length < item.substats.length) warnings.push('Some substats were not recognised: check them.');
                if (slot != null && roll.idx === '') warnings.push(`Item not recognised: pick the ${SLOTS[slot].toLowerCase()} if you want.`);
                return { roll, warnings, confidence: r.confidence };
            },
        };
    }, [autoItemMapping, skillLibrary, spriteMapping, localization, secondaryStatLibrary, limits]);
}
