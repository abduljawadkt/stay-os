// The owner's hostel setup (Settings → Hostel setup): the rate card, blocks, meal cut-offs, rooms and beds.
// Each call goes to an owner-only database function (db/migrations/016), then loads the hostel again in place so every
// screen shows the new setup. Other open devices load it again on their next pull.
import { neon, errorText } from "./neon";
import { reloadOrg } from "./session";
import type { Gender, Meal, Rates } from "@/data";
import type { RoomLine } from "./rooms-csv";
import type { ResidentLine } from "./residents-csv";

/** A room has 1 to 20 beds (db/migrations/019). */
export const MAX_BEDS = 20;
export const BED_COUNTS = Array.from({ length: MAX_BEDS }, (_, i) => i + 1);

export interface BlockSetup { id: string; name: string; gender: Gender; curfew: string }

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await neon().rpc(fn, args);
  if (error) throw new Error(errorText(error));
  await reloadOrg();
  return data as T;
}

/** Rent per bed by room size, and per bed in rooms with a priced tag such as AC. Every room follows. */
export const setRates = (orgId: string, rates: Rates) => call<Rates>("set_rates", { p_org: orgId, p_rates: rates });
export const setBlocks = (orgId: string, blocks: BlockSetup[]) => call<BlockSetup[]>("set_blocks", { p_org: orgId, p_blocks: blocks });
/** Cut-offs as stored: "10:00", or "21:00 previous day". */
export const setCutoffs = (orgId: string, cutoffs: Record<Meal, string>) => call<Record<Meal, string>>("set_cutoffs", { p_org: orgId, p_cutoffs: cutoffs });
export const addRoom = (orgId: string, room: { block: string; floor: number; number: string; beds: number }) =>
  call<string>("add_room", { p_org: orgId, p_block: room.block, p_floor: room.floor, p_number: room.number, p_type: String(room.beds) });
export const setRoomBeds = (orgId: string, roomId: string, beds: number) => call<null>("set_room", { p_org: orgId, p_room: roomId, p_type: String(beds) });
export const removeRoom = (orgId: string, roomId: string) => call<null>("remove_room", { p_org: orgId, p_room: roomId });
/** A room's own rent per bed, or null to follow the rate card again (db/migrations/021). */
export const setRoomRent = (orgId: string, roomId: string, rent: number | null) =>
  call<number>("set_room_rent", { p_org: orgId, p_room: roomId, p_rent: rent });
/** A room's tags (AC, Balcony…). The owner or a warden; saved trimmed, each once, up to 8 (db/migrations/017). */
export const setRoomTags = (orgId: string, roomId: string, tags: string[]) =>
  call<string[]>("set_room_tags", { p_org: orgId, p_room: roomId, p_tags: tags });

/** What a rooms file would change (db/migrations/018). A problem's row is its line in the file; null when it is about
 * a room the file leaves out. */
export interface RoomsFilePlan {
  add: { id: string; row: number; floor: number; beds: number; bath: string; tags: string[]; rent: number | null }[];
  change: { id: string; row: number; floor?: [number, number]; beds?: [number, number]; bath?: [string, string]; tags?: [string[], string[]]; rent?: [number | null, number | null] }[];
  missing: { id: string; taken: number }[];
  unchanged: number;
  problems: { row: number | null; code: string; detail?: string }[];
  added?: number; changed?: number; removed?: number;
}
/** Checks a rooms file against the hostel; changes nothing. */
export async function checkRoomsFile(orgId: string, lines: RoomLine[], remove: boolean) {
  const { data, error } = await neon().rpc("import_rooms", { p_org: orgId, p_rows: lines, p_remove: remove, p_apply: false });
  if (error) throw new Error(errorText(error));
  return data as RoomsFilePlan;
}
/** Makes every change in a rooms file at once, or none if anything is wrong. */
export const applyRoomsFile = (orgId: string, lines: RoomLine[], remove: boolean) =>
  call<RoomsFilePlan>("import_rooms", { p_org: orgId, p_rows: lines, p_remove: remove, p_apply: true });

/** What a residents file would change (db/migrations/022). */
export interface ResidentsFilePlan {
  add: { row: number; name: string; bed: string; phone: string }[];
  change: { row: number; id: string; name: string; changes: Record<string, [unknown, unknown]> }[];
  unchanged: number;
  problems: { row: number | null; code: string; detail?: string }[];
  added?: number; changed?: number;
}
/** Checks a residents file against the hostel; changes nothing. */
export async function checkResidentsFile(orgId: string, lines: ResidentLine[]) {
  const { data, error } = await neon().rpc("import_residents", { p_org: orgId, p_rows: lines, p_apply: false });
  if (error) throw new Error(errorText(error));
  return data as ResidentsFilePlan;
}
/** Adds and updates everyone in a residents file at once, or nobody if anything is wrong. */
export const applyResidentsFile = (orgId: string, lines: ResidentLine[]) =>
  call<ResidentsFilePlan>("import_residents", { p_org: orgId, p_rows: lines, p_apply: true });

/** The next free block letter, or null when A to Z are all used. */
export function nextBlockId(ids: string[]) {
  for (let c = 65; c <= 90; c++) if (!ids.includes(String.fromCharCode(c))) return String.fromCharCode(c);
  return null;
}
