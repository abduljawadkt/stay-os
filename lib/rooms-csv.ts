// Rooms as a spreadsheet (Settings → Hostel setup): the owner downloads the hostel's rooms as a CSV file, changes it in
// Excel or Google Sheets, and uploads it again. This file only reads and writes the CSV; the database checks every
// line and makes the changes (import_rooms, db/migrations/018).
import { rooms, type Room } from "@/data";

/** The columns, in the order the download has them. The upload finds them by name, in any order. */
export const ROOMS_CSV_HEADER = ["Block", "Floor", "Room", "Beds", "Bathroom", "Tags", "Rent"];
export const MAX_ROOMS_IN_FILE = 2000;
export const MAX_FILE_BYTES = 1_000_000;

/** One line of the file, as the database takes it. bath, tags and rent are left out when the file has no such column;
 * an empty rent means the room follows the rate card. */
export interface RoomLine { row: number; block: string; floor: string; number: string; beds: string; bath?: string; tags?: string[]; rent?: string }

export type FileProblem =
  | { kind: "excel" }
  | { kind: "big" }
  | { kind: "empty" }
  | { kind: "columns"; missing: string[] }
  | { kind: "many"; n: number };

const byNumber = (a: Room, b: Room) =>
  a.block.localeCompare(b.block) || a.floor - b.floor || a.number.localeCompare(b.number, undefined, { numeric: true });

/** The hostel's rooms as CSV lines, header first. Rent is the room's own rent per bed, empty where it follows the rate card. */
export function roomsCsvRows(): (string | number)[][] {
  return [ROOMS_CSV_HEADER, ...[...rooms].sort(byNumber).map((r) => [r.block, r.floor, r.number, r.capacity, r.bath, (r.tags ?? []).join(", "), r.ownRent ?? ""])];
}

/** Lines and cells of a CSV text. Commas, semicolons (Excel in some countries) or tabs; quoted cells may hold any of
 * them, line breaks and doubled quotes. Each line keeps its line number in the file, so problems can point at it. */
export function parseCsv(text: string): { line: number; cells: string[] }[] {
  const src = text.replace(/^﻿/, "");
  const first = src.slice(0, src.search(/\r?\n|$/));
  const count = (ch: string) => first.split(ch).length - 1;
  const sep = count("\t") > count(",") && count("\t") >= count(";") ? "\t" : count(";") > count(",") ? ";" : ",";
  const out: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else { if (ch === "\n") line++; cell += ch; }
    } else if (ch === '"' && cell.trim() === "") { quoted = true; cell = ""; }
    else if (ch === sep) { cells.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      cells.push(cell);
      out.push({ line: start, cells });
      cells = []; cell = ""; line++; start = line;
    } else cell += ch;
  }
  if (cell !== "" || cells.length) { cells.push(cell); out.push({ line: start, cells }); }
  return out.filter((l) => l.cells.some((c) => c.trim() !== ""));
}

// Column names people are likely to use for each column, compared without spaces, dots or capitals
const COLUMNS: Record<keyof Omit<RoomLine, "row">, string[]> = {
  block: ["block"],
  floor: ["floor"],
  number: ["room", "roomnumber", "roomno", "number", "no"],
  beds: ["beds", "bed", "sharing", "type", "bedsinroom"],
  bath: ["bathroom", "bath", "washroom", "toilet"],
  tags: ["tags", "tag"],
  rent: ["rent", "rentperbed", "rate", "price"],
};
const REQUIRED = { block: "Block", floor: "Floor", number: "Room", beds: "Beds" } as const;
const key = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

/** "Double room", "2 beds", "6-bed dorm" → what the database takes: 2, double, 6… */
function bedsOf(s: string) {
  const v = s.trim().toLowerCase();
  const n = v.match(/^(\d+)/);
  if (n) return n[1];
  const w = ["single", "double", "triple", "six"].find((x) => v.startsWith(x));
  return w ?? (/dorm/.test(v) ? "six" : s.trim());
}
/** "Attached bathroom", "Shared" → attached or common */
function bathOf(s: string) {
  const v = s.trim().toLowerCase();
  return v.startsWith("attach") ? "attached" : v.startsWith("common") || v.startsWith("shared") ? "common" : s.trim();
}

/** Reads an uploaded file into room lines, or says why it can't. */
export async function readRoomsFile(file: File): Promise<{ lines: RoomLine[] } | { problem: FileProblem }> {
  if (/\.(xlsx|xls|numbers|ods)$/i.test(file.name)) return { problem: { kind: "excel" } };
  if (file.size > MAX_FILE_BYTES) return { problem: { kind: "big" } };
  const text = await file.text();
  if (text.startsWith("PK")) return { problem: { kind: "excel" } };
  const table = parseCsv(text);
  if (table.length < 2) return { problem: { kind: "empty" } };
  const head = table[0].cells.map(key);
  // the first name on each list that the file uses: "Beds" wins over "Type" when a file has both
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([k, names]) => [k, names.map((n) => head.indexOf(n)).find((i) => i >= 0) ?? -1])) as Record<keyof typeof COLUMNS, number>;
  const missing = (Object.keys(REQUIRED) as (keyof typeof REQUIRED)[]).filter((k) => at[k] < 0).map((k) => REQUIRED[k]);
  if (missing.length) return { problem: { kind: "columns", missing } };
  const body = table.slice(1);
  if (body.length > MAX_ROOMS_IN_FILE) return { problem: { kind: "many", n: body.length } };
  const get = (cells: string[], i: number) => (i >= 0 ? (cells[i] ?? "").trim() : "");
  const lines = body.map(({ line, cells }) => {
    const out: RoomLine = { row: line, block: get(cells, at.block), floor: get(cells, at.floor), number: get(cells, at.number), beds: bedsOf(get(cells, at.beds)) };
    if (at.bath >= 0) out.bath = bathOf(get(cells, at.bath));
    if (at.tags >= 0) out.tags = get(cells, at.tags).split(/[,;|]/).map((x) => x.trim()).filter(Boolean);
    if (at.rent >= 0) out.rent = get(cells, at.rent);
    return out;
  });
  return { lines };
}
