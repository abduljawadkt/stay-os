// Residents as a spreadsheet (Residents → Bulk update): staff download everyone living in the hostel as a CSV file,
// change details or add new people in Excel or Google Sheets, and upload it again. This file only reads and writes the
// CSV; the database checks every line and makes the changes (import_residents, db/migrations/022).
import { MAX_FILE_BYTES, parseCsv, type FileProblem } from "./rooms-csv";
import type { Resident } from "@/data";

/** The columns, in the order the download has them. The upload finds them by name, in any order. */
export const RESIDENTS_CSV_HEADER = [
  "ID", "Name", "Gender", "Phone", "Bed", "Check-in date", "Date of birth", "Blood group", "Hometown", "Occupation",
  "Institution or company", "Parent or guardian", "Relation", "Parent phone", "Mess", "Deposit",
];
export const MAX_RESIDENTS_IN_FILE = 2000;

type Field = "id" | "name" | "gender" | "phone" | "bed" | "check_in" | "dob" | "blood" | "hometown" | "occupation" | "institution"
  | "parent_name" | "parent_relation" | "parent_phone" | "mess" | "deposit";
/** One line of the file, as the database takes it: only the columns the file has. */
export type ResidentLine = { row: number } & Partial<Record<Field, string>>;

/** Everyone living here now (not those who checked out), as CSV lines, header first. */
export function residentsCsvRows(list: Resident[]): (string | number)[][] {
  return [
    RESIDENTS_CSV_HEADER,
    ...list
      .filter((r) => r.status !== "checked_out")
      .sort((a, b) => a.bedId.localeCompare(b.bedId, undefined, { numeric: true }))
      .map((r) => [r.id, r.name, r.gender, r.phone, r.bedId, r.checkInDate, r.dob ?? "", r.bloodGroup, r.hometown, r.occupation, r.institution,
        r.parent?.name ?? "", r.parent?.relation ?? "", r.parent?.phone ?? "", r.messPlan ? "yes" : "no", r.deposit]),
  ];
}

// Column names people are likely to use, compared without spaces, dots or capitals; the first that the file uses wins
const COLUMNS: Record<Field, string[]> = {
  id: ["id", "residentid"],
  name: ["name", "residentname", "studentname", "fullname"],
  gender: ["gender", "sex"],
  phone: ["phone", "mobile", "phonenumber", "mobilenumber", "contact", "residentphone"],
  bed: ["bed", "bedno", "bedid"],
  check_in: ["checkindate", "checkin", "joiningdate", "dateofjoining", "joined"],
  dob: ["dateofbirth", "dob", "birthdate"],
  blood: ["bloodgroup", "blood"],
  hometown: ["hometown", "native", "nativeplace", "place"],
  occupation: ["occupation", "studentorworking"],
  institution: ["institutionorcompany", "institution", "college", "company", "collegeorcompany"],
  parent_name: ["parentorguardian", "parent", "parentname", "guardian", "guardianname"],
  parent_relation: ["relation", "parentrelation"],
  parent_phone: ["parentphone", "guardianphone", "parentmobile", "parentcontact"],
  mess: ["mess", "messplan", "food"],
  deposit: ["deposit", "securitydeposit"],
};
const key = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

/** 2026-11-28 from 2026-11-28, 28-11-2026, 28/11/2026 or 28.11.2026 (day first, as written in India; 11/28/2026 is
 * read month first only when the first number can't be a month). Anything else is left for the database to refuse. */
export function isoDate(s: string) {
  const v = s.trim();
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(v)) {
    const [y, m, d] = v.split("-");
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  const m = v.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (!m) return v;
  let [day, month] = [Number(m[1]), Number(m[2])];
  if (month > 12 && day <= 12) [day, month] = [month, day];
  return `${m[3]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Reads an uploaded residents file into lines, or says why it can't. */
export async function readResidentsFile(file: File): Promise<{ lines: ResidentLine[] } | { problem: FileProblem }> {
  if (/\.(xlsx|xls|numbers|ods)$/i.test(file.name)) return { problem: { kind: "excel" } };
  if (file.size > MAX_FILE_BYTES) return { problem: { kind: "big" } };
  const text = await file.text();
  if (text.startsWith("PK")) return { problem: { kind: "excel" } };
  const table = parseCsv(text);
  if (table.length < 2) return { problem: { kind: "empty" } };
  const head = table[0].cells.map(key);
  const at = Object.fromEntries(
    (Object.entries(COLUMNS) as [Field, string[]][]).map(([k, names]) => [k, names.map((n) => head.indexOf(n)).find((i) => i >= 0) ?? -1]),
  ) as Record<Field, number>;
  // without an ID column every line is a new person, so the columns a new person needs must be there
  const needed: [Field, string][] = at.id >= 0 ? [["id", "ID"]] : [["name", "Name"], ["gender", "Gender"], ["phone", "Phone"], ["bed", "Bed"]];
  const missing = needed.filter(([k]) => at[k] < 0).map(([, label]) => label);
  if (missing.length) return { problem: { kind: "columns", missing } };
  const body = table.slice(1);
  if (body.length > MAX_RESIDENTS_IN_FILE) return { problem: { kind: "many", n: body.length } };
  const lines = body.map(({ line, cells }) => {
    const out: ResidentLine = { row: line };
    for (const k of Object.keys(COLUMNS) as Field[]) {
      if (at[k] < 0) continue;
      const v = (cells[at[k]] ?? "").trim();
      out[k] = k === "check_in" || k === "dob" ? isoDate(v) : v;
    }
    return out;
  });
  return { lines };
}
