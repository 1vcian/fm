/**
 * Clan node ids ("globalId"): the number that keys a clan node in profile.techTree.Clan, the shared
 * clan_tree rows, share links and the exchange format.
 *
 * The id is the node type's index in src/data/clanNodeOrder.json, an append-only list that
 * scripts/update_config_manifest.ts builds from every version's GuildTechTreePositionLibrary (see
 * generateClanNodeOrder there). Up to 2026_11_16_09_55 it equals the old "categories in order, Nodes
 * joined" position; from 2026_12_21_11_23, whose three new egg timer nodes sit in the second category,
 * the new nodes get ids after the existing ones instead of moving them. A type the list does not have
 * yet (a config added before the list was regenerated) gets the next ids, in category order.
 */
import CLAN_NODE_ORDER from '../data/clanNodeOrder.json';

const ORDER: string[] = (CLAN_NODE_ORDER as { order: string[] }).order;
const ID_BY_TYPE = new Map(ORDER.map((type, id) => [type, id]));

export interface ClanNodeRef { type: string; globalId: number; category: string }

type PositionLibrary = Record<string, { Nodes?: unknown[] } | null | undefined> | null | undefined;

/** Every node of the library in category order, with its stable id. */
export function clanNodes(positionLibrary: PositionLibrary): ClanNodeRef[] {
    const out: ClanNodeRef[] = [];
    let next = ORDER.length;
    for (const category of Object.keys(positionLibrary || {})) {
        for (const raw of positionLibrary?.[category]?.Nodes || []) {
            const type = String(raw);
            out.push({ type, category, globalId: ID_BY_TYPE.get(type) ?? next++ });
        }
    }
    return out;
}

/** id -> type for the library (a sparse array: ids of types this version lacks are holes). */
export function clanNodeList(positionLibrary: PositionLibrary): string[] {
    const list: string[] = [];
    for (const n of clanNodes(positionLibrary)) list[n.globalId] = n.type;
    return list;
}

/** The stable id of a node type in this library, or null when the library has no such node. */
export function clanNodeId(positionLibrary: PositionLibrary, type: string): number | null {
    return clanNodes(positionLibrary).find(n => n.type === type)?.globalId ?? null;
}
