import { newProfileUuid } from '../services/profileIdMigration';

export interface ItemSlot {
    age: number; // Tier/Level bracket (corresponds to "Age" in JSON)
    idx: number; // Index within the tier (corresponds to "Idx" in JSON)
    level: number;
    rarity: string; // "Common", "Rare", "Epic", "Legendary", "Ultimate", "Mythic" - display or derived, but useful for filtering
    secondaryStats: {
        statId: string;
        value: number;
    }[];
    skin?: EquippedSkin;
}

/**
 * A skin as worn by an item. `stats` are the rolled values (SkinsLibrary PossibleStats range),
 * `level` the skin's upgrade level (absent = 0, what every skin had before levels were tracked).
 * `savedId` links it to the archive entry it was equipped from (profile.skins.saved).
 */
export interface EquippedSkin {
    idx: number;
    type?: string; // Cache the skin type (e.g. "Helmet", "Armour") for easier lookup
    stats: { [statType: string]: number };
    level?: number;
    savedId?: string;
}

/** One skin in the skin archive: a SkinsLibrary SkinId with its rolled stats and level. */
export interface SavedSkin {
    id: string;
    type: string; // SkinsLibrary SkinId.Type: "Weapon" | "Helmet" | "Armour"
    idx: number;
    stats: { [statType: string]: number };
    level: number;
    customName?: string;
}

export interface PetSlot {
    rarity: string;
    id: number;
    level: number;
    evolution: number;
    ascensionLevel?: number;
    secondaryStats?: {
        statId: string;
        value: number;
    }[];
    customName?: string;
    hp?: number;
}

export interface MountSlot {
    rarity: string;
    id: number;
    level: number;
    evolution: number;
    ascensionLevel?: number;
    skills: number[];
    secondaryStats?: {
        statId: string;
        value: number;
    }[];
    customName?: string;
    hp?: number;
}

export interface SkillSlot {
    id: string; // e.g., "Meat"
    rarity: string;
    level: number;
    evolution: number;
    ascensionLevel?: number;
}

export interface UserProfile {
    id: string; // Unique identifier for the profile
    name: string;
    iconIndex: number; // Index in CardIcons.png spritesheet (8x8 = 64 icons)
    version: number;
    isShared?: boolean;
    /**
     * A preset profile (Profiles > Presets), loaded from parsed_configs/<version>/ProfilePresets.json:
     * read-only (ProfileContext ignores every edit), never synced to the account. A clone is a
     * normal profile.
     */
    preset?: { key: string; version: string };
    /** Last time any tech tree (Forge/Power/SkillsPetTech/Clan) was edited — stamped centrally in
     *  ProfileContext so the Profile tree spoiler can flag stale (>2d) tree data. */
    techTreeUpdatedAt?: number;

    items: {
        Weapon: ItemSlot | null;
        Helmet: ItemSlot | null;
        Body: ItemSlot | null;
        Gloves: ItemSlot | null;
        Belt: ItemSlot | null;
        Necklace: ItemSlot | null;
        Ring: ItemSlot | null;
        Shoe: ItemSlot | null; // Note: Review if "Shoes" or "Shoe" in JSON keys
    };

    savedItems: {
        [slot: string]: (ItemSlot & { customName?: string })[];
    };

    techTree: {
        Forge: { [nodeId: number]: number };
        Power: { [nodeId: number]: number };
        SkillsPetTech: { [nodeId: number]: number };
        Clan: { [nodeId: number]: number };
    };

    pets: {
        active: PetSlot[];
        collection: {
            [key: string]: PetSlot; // Key: `${rarity}_${id}`
        };
        savedBuilds: PetSlot[];
    };

    mount: {
        active: MountSlot | null;
        collection: { [key: string]: MountSlot };
        savedBuilds: MountSlot[];
    };

    /** Skin archive. Optional: profiles saved before it existed load without it. */
    skins?: {
        saved: SavedSkin[];
    };

    skills: {
        equipped: SkillSlot[];
        collection: { [key: string]: SkillSlot };
        passives: { [skillId: string]: number }; // skillId -> level (0 = not owned)
    };

    misc: {
        forgeLevel: number;
        forgeAscensionLevel?: number;
        petAscensionLevel?: number;
        skillAscensionLevel?: number;
        mountAscensionLevel?: number;
        /** Seasonal fairy event: selected fairy (null = none) and its upgrade level. */
        fairy?: {
            name: import('../utils/fairies').FairyName | null;
            level: number;
        };
        /** Mount merges still performable from mounts already obtained (war points input). */
        mountMergesReady?: number;
        /** Pet merges still performable from pets already hatched (war points input). */
        petMergesReady?: number;
        dungeonLevels: {
            [dungeonId: string]: number; // e.g. "Dungeon_Hammer" -> 50
        };
        eggSlots: number;
        eggStage?: number; // Persisted selection for Drop Rates tab
        dungeonKeys?: number; // Persisted for Drop Predictor
        researchLevel: number;
        forgeCalculator?: {
            hammers: string;
            targetGold: string;
            mode: 'hammers' | 'gold';
            usePlayerItems?: boolean;
            autoForgeSummons?: number;
            autoForgeInterval?: number;
        };
        /** Forge Predictor: the last recovered seed position, so it follows the account across devices. */
        forgePredictor?: {
            version: string;
            ascension: number;
            forgeLevel: number;
            startSeed: string;
            currentSeed: string;
            job: unknown;
            next: unknown;
            savedAt: string;
        };
        /** Forge Predictor, Pets, Mounts and Skills: the entries, the seed and the plan inputs of this profile. */
        petPredictor?: Record<string, unknown>;
        mountPredictor?: Record<string, unknown>;
        skillPredictor?: Record<string, unknown>;
        skillCalculatorLevel?: number;
        skillCalculatorTickets?: number;
        // Resource counts also edited from the Clan/Profile "Resources" panel. These are the
        // SAME keys the individual calculators read, so the panel and the calculators stay in sync.
        coins?: number;         // no calculator consumes it yet (informational)
        guildPotions?: number;  // no calculator consumes it yet (informational)
        ownedEggs?: { [rarity: string]: number }; // shared with the Egg hatch calculator
        mountCalculatorLevel?: number;
        mountCalculatorProgress?: number;
        mountCalculatorWinders?: number;
        eggSummonLevel?: number;
        eggSummonProgress?: number;
        eggshellCount?: number;
        techPotions?: number;
        dungeonKeyCounts?: {
            Hammer: number;
            Skill: number;
            Egg: number;
            Potion: number;
        };
        gemCount: number;
        useGemsInCalculators: boolean;
        simulateAscensionInCalculators: boolean;
        techPlanQueue?: { type: 'node' | 'delay'; tree?: string; nodeId?: number; nodeType?: string; delayMinutes?: number }[];
        techPlanStartDate?: string;
        plannerSleepStart?: string;
        plannerSleepEnd?: string;
        plannerMaxWait?: number;
        plannerMinWaitBetweenNodes?: number;
        techPlanMetadata?: { isAuto: boolean; config?: any };
        useSkinWindup?: boolean;
        /**
         * Helmet and armour skin visibility (the game's per-type SkinVisibility, absent = shown):
         * only the look changes. The weapon's is useSkinWindup, which also picks the attack row.
         */
        skinVisible?: { Helmet?: boolean; Body?: boolean };
    };
}

/**
 * Generate a unique profile id.
 *
 * This is a **UUID**, not the old `profile_<epoch>_<random>` string, because the id doubles as
 * the primary key of `public.profiles`, whose `id` column is `uuid` — the old format made every
 * first sync fail with `22P02 invalid input syntax for type uuid` (BACKEND_PLAN.md §7b).
 * Existing local profiles are rewritten once by `ensureProfileIdsMigrated()`
 * (`src/services/profileIdMigration.ts`), which also documents why renaming ids is safe.
 *
 * The generator lives in that module so the migration and the mint can never disagree.
 */
export function generateProfileId(): string {
    return newProfileUuid();
}

export const INITIAL_PROFILE: UserProfile = {
    id: '',
    name: "Profile 1",
    iconIndex: 0,
    version: 1,
    items: {
        Weapon: null,
        Helmet: null,
        Body: null,
        Gloves: null,
        Belt: null,
        Necklace: null,
        Ring: null,
        Shoe: null,
    },
    savedItems: {},
    techTree: {
        Forge: {},
        Power: {},
        SkillsPetTech: {},
        Clan: {},
    },
    pets: {
        active: [],
        collection: {},
        savedBuilds: [],
    },
    mount: {
        active: null,
        collection: {},
        savedBuilds: [],
    },
    skins: {
        saved: [],
    },
    skills: {
        equipped: [],
        collection: {},
        passives: {},
    },
    misc: {
        forgeLevel: 1,
        dungeonLevels: {},
        eggSlots: 2,
        eggStage: 1,
        dungeonKeys: 1,
        researchLevel: 1,
        forgeCalculator: {
            hammers: '0',
            targetGold: '0',
            mode: 'hammers',
            autoForgeSummons: 1,
            autoForgeInterval: 2.43
        },
        skillCalculatorLevel: 1,
        skillCalculatorTickets: 0,
        mountCalculatorLevel: 1,
        mountCalculatorProgress: 0,
        mountCalculatorWinders: 0,
        techPotions: 0,
        coins: 0,
        guildPotions: 0,
        dungeonKeyCounts: {
            Hammer: 0,
            Skill: 0,
            Egg: 0,
            Potion: 0
        },
        gemCount: 0,
        useGemsInCalculators: false,
        simulateAscensionInCalculators: true,
        techPlanQueue: [],
        techPlanStartDate: '',
        plannerSleepStart: '23:00',
        plannerSleepEnd: '07:00',
        plannerMaxWait: 120,
        plannerMinWaitBetweenNodes: 1,
        techPlanMetadata: { isAuto: false },
        useSkinWindup: true
    }
};
