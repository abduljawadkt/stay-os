"use client";

// Settings → Hostel setup: what was fixed when the hostel was created. Rent for each room type, the blocks (name, men or
// women, gate time), the rooms and their beds, and until when residents can change a meal. Owner only; the shared live
// demo shows it read-only. Saving goes through lib/setup.ts, which loads the hostel again so every screen follows.
import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Plus, Trash2, X } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Card, CardHeader } from "@/components/common/card";
import { Field } from "@/components/auth/auth-shell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useDemo } from "@/lib/store";
import { useSession } from "@/lib/session";
import { useBlockName, useFormat, useRoomKind } from "@/lib/hooks";
import { MEALS, bedRent, cutoffParts, floorsOf, hasTag, tagsInUse } from "@/lib/selectors";
import { BED_COUNTS, MAX_BEDS, addRoom, nextBlockId, removeRoom, setBlocks, setCutoffs, setRates, setRoomBeds, setRoomRent, type BlockSetup } from "@/lib/setup";
import { RoomsFile } from "./rooms-file";
import { hostel, messMenu, rooms, type Gender, type Meal, type Rates, type Room } from "@/data";
import { cn } from "@/lib/utils";

const SELECT = "h-11 w-full rounded-md border border-input bg-surface px-2.5 text-base md:h-9 md:text-sm focus-visible:border-brand focus-visible:ring-3 focus-visible:ring-brand/20 focus-visible:outline-none disabled:opacity-60";

/** The database explains in English; say the common ones in the app's language. */
function useSetupError() {
  const t = useTranslations("settings.setup.err");
  return (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    let m: RegExpMatchArray | null;
    if ((m = msg.match(/bed (.+) is taken/))) return t("taken", { bed: m[1] });
    if ((m = msg.match(/room (.+) is already there/))) return t("exists", { room: m[1] });
    if ((m = msg.match(/block (.+) still has rooms/))) return t("blockHasRooms", { block: m[1] });
    if (/room numbers are up to/.test(msg)) return t("number");
    if (/live demo is shared/.test(msg)) return t("demo");
    if (/the file has problems/.test(msg)) return t("fileChanged");
    return msg;
  };
}

export function HostelSetup() {
  const t = useTranslations("settings.setup");
  const shared = useSession((s) => s.org?.is_demo ?? false);
  const org = useSession((s) => s.org);
  return (
    <div className="space-y-5">
      {shared && <p className="rounded-lg border border-line bg-surface-2 px-4 py-3 text-small text-fg-2">{t("demoNote")}</p>}
      <RateCard key={JSON.stringify(org?.rates ?? null)} disabled={shared} />
      <Blocks disabled={shared} />
      <Rooms disabled={shared} />
      <Cutoffs disabled={shared} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// The rate card: what one bed costs a month, by how many beds the room has, and in rooms with a priced tag such as AC
type CardForm = { beds: Record<string, string>; options: { tag: string; beds: Record<string, string> }[] };
const MAX_OPTIONS = 6;
const RUPEES = /^\d{1,7}$/;

function RateCard({ disabled }: { disabled: boolean }) {
  const t = useTranslations("settings.setup.rates");
  const kind = useRoomKind();
  const org = useSession((s) => s.org)!;
  const errText = useSetupError();
  const saved: Rates = org.rates ?? {
    beds: { 1: org.rent_by_type?.single ?? 0, 2: org.rent_by_type?.double ?? 0, 3: org.rent_by_type?.triple ?? 0, 6: org.rent_by_type?.six ?? 0 },
    options: [],
  };
  const str = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]));
  const [form, setForm] = useState<CardForm>(() => ({ beds: str(saved.beds), options: saved.options.map((o) => ({ tag: o.tag, beds: str(o.beds) })) }));
  const [newTag, setNewTag] = useState("");
  const [busy, setBusy] = useState(false);

  const inUse = [...new Set(rooms.map((r) => r.capacity))];
  const sizes = [...new Set([...Object.keys(form.beds).map(Number), ...inUse])].filter((n) => n >= 1 && n <= MAX_BEDS).sort((a, b) => a - b);
  const roomsOf = (n: number) => rooms.filter((r) => r.capacity === n);
  const badCell = (v: string | undefined, required: boolean) => (!v?.trim() ? required : !RUPEES.test(v.trim()) || Number(v) > 1000000);
  const missing = sizes.some((n) => !form.beds[n]?.trim());
  const invalid = sizes.some((n) => form.beds[n]?.trim() && badCell(form.beds[n], true)) || form.options.some((o) => sizes.some((n) => badCell(o.beds[n], false)));
  const tag = newTag.trim().replace(/\s+/g, " ");
  const tagProblem = !tag ? null : tag.length > 24 ? "long" : form.options.some((o) => o.tag.toLowerCase() === tag.toLowerCase()) ? "exists" : form.options.length >= MAX_OPTIONS ? "max" : null;
  const suggestions = [...new Set(["AC", ...tagsInUse().map((x) => x.tag)])].filter((x) => !form.options.some((o) => o.tag.toLowerCase() === x.toLowerCase())).slice(0, 8);

  const setBase = (n: number, v: string) => setForm((f) => ({ ...f, beds: { ...f.beds, [n]: v.replace(/[^\d]/g, "") } }));
  const setOpt = (i: number, n: number, v: string) =>
    setForm((f) => ({ ...f, options: f.options.map((o, j) => (j === i ? { ...o, beds: { ...o.beds, [n]: v.replace(/[^\d]/g, "") } } : o)) }));
  function addOption(e: React.FormEvent) {
    e.preventDefault();
    if (!tag || tagProblem) return;
    setForm((f) => ({ ...f, options: [...f.options, { tag, beds: {} }] }));
    setNewTag("");
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (missing || invalid) return;
    const num = (o: Record<string, string>) => Object.fromEntries(sizes.filter((n) => o[n]?.trim()).map((n) => [String(n), Number(o[n])]));
    setBusy(true);
    try {
      await setRates(org.id, { beds: num(form.beds), options: form.options.map((o) => ({ tag: o.tag, beds: num(o.beds) })) });
      toast(t("saved"));
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setBusy(false);
    }
  }

  const cell = "h-11 w-24 rounded-md border border-input bg-surface px-2.5 text-base tnum md:h-9 md:text-sm focus-visible:border-brand focus-visible:ring-3 focus-visible:ring-brand/20 focus-visible:outline-none disabled:opacity-60 aria-invalid:border-danger";
  return (
    <Card>
      <CardHeader title={t("title")} meta={t("body")} />
      <form onSubmit={save} className="space-y-4 px-5 pb-5">
        <div className="-mx-1 overflow-x-auto px-1">
          <table className="min-w-max border-separate border-spacing-x-0 border-spacing-y-1 text-sm">
            <caption className="pb-1 text-left text-xs text-fg-3">{t("unit")}</caption>
            <thead>
              <tr className="text-left text-xs font-medium text-fg-2">
                <th scope="col" className="py-1 pr-6 font-medium">{t("size")}</th>
                <th scope="col" className="py-1 pr-3 font-medium">{t("standard")}</th>
                {form.options.map((o, i) => (
                  <th key={o.tag} scope="col" className="py-1 pr-3 font-medium">
                    <span className="inline-flex items-center gap-1 rounded-md bg-brand-tint py-0.5 pr-0.5 pl-2 text-brand-tint-fg">
                      {o.tag}
                      <button type="button" disabled={disabled} onClick={() => setForm((f) => ({ ...f, options: f.options.filter((_, j) => j !== i) }))}
                        aria-label={t("removeOption", { tag: o.tag })} className="grid size-6 place-items-center rounded-sm hover:bg-brand/15">
                        <X className="size-3.5" aria-hidden />
                      </button>
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sizes.map((n) => {
                const here = roomsOf(n);
                const size = kind({ capacity: n });
                return (
                  <tr key={n}>
                    <th scope="row" className="min-w-28 py-1 pr-6 text-left align-top font-normal">
                      <span className="flex items-center gap-1 text-sm font-medium text-fg">
                        {size}
                        {here.length === 0 && (
                          <button type="button" disabled={disabled} onClick={() => setForm((f) => { const beds = { ...f.beds }; delete beds[n]; return { ...f, beds }; })}
                            aria-label={t("removeSize", { size })} className="grid size-6 place-items-center rounded-sm text-fg-3 hover:bg-surface-2 hover:text-fg">
                            <X className="size-3.5" aria-hidden />
                          </button>
                        )}
                      </span>
                      <span className="block text-xs text-fg-3">
                        {t("roomsN", { n: here.length })}{here.some((r) => r.ownRent != null) ? ` · ${t("ownN", { n: here.filter((r) => r.ownRent != null).length })}` : ""}
                      </span>
                    </th>
                    <td className="py-1 pr-3 align-top">
                      <input className={cell} inputMode="numeric" value={form.beds[n] ?? ""} disabled={disabled} aria-label={t("cellStandard", { size })}
                        aria-invalid={badCell(form.beds[n], true) || undefined} onChange={(e) => setBase(n, e.target.value)} />
                    </td>
                    {form.options.map((o, i) => (
                      <td key={o.tag} className="py-1 pr-3 align-top">
                        <input className={cell} inputMode="numeric" value={o.beds[n] ?? ""} placeholder={form.beds[n] ?? ""} disabled={disabled}
                          aria-label={t("cellOption", { size, tag: o.tag })} aria-invalid={badCell(o.beds[n], false) || undefined} onChange={(e) => setOpt(i, n, e.target.value)} />
                        <span className="block pt-0.5 text-xs text-fg-3">{t("taggedN", { n: here.filter((r) => hasTag(r, o.tag)).length })}</span>
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {sizes.length === 0 && <p className="text-small text-fg-3">{t("noRooms")}</p>}
        {(missing || invalid) && <p className="text-small text-danger-fg" role="alert">{missing ? t("missing") : t("invalid")}</p>}
        {form.options.length > 1 && <p className="text-small text-fg-3">{t("both")}</p>}
        {rooms.some((r) => r.ownRent != null) && <p className="text-small text-fg-3">{t("ownNote")}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary" loading={busy} disabled={disabled || missing || invalid}>{t("save")}</Button>
        </div>
      </form>
      <form onSubmit={addOption} className="mx-5 mb-5 grid gap-1.5 rounded-lg bg-surface-2/60 p-4">
        <Label htmlFor="rate-option">{t("addOption")}</Label>
        <div className="flex flex-wrap gap-2">
          <input id="rate-option" list="rate-option-tags" className={cn(SELECT, "w-40")} placeholder={t("optionPlaceholder")} maxLength={24} value={newTag} disabled={disabled}
            onChange={(e) => setNewTag(e.target.value)} aria-describedby="rate-option-hint" aria-invalid={!!tagProblem || undefined} />
          <datalist id="rate-option-tags">{suggestions.map((x) => <option key={x} value={x} />)}</datalist>
          <Button type="submit" variant="secondary" disabled={disabled || !tag || !!tagProblem}><Plus /> {t("add")}</Button>
        </div>
        <p id="rate-option-hint" className={cn("text-xs", tagProblem ? "text-danger-fg" : "text-fg-3")}>
          {tagProblem === "exists" ? t("optionExists") : tagProblem === "max" ? t("optionMax", { n: MAX_OPTIONS }) : tagProblem === "long" ? t("optionLong") : t("optionHint")}
        </p>
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------------------
function Blocks({ disabled }: { disabled: boolean }) {
  const t = useTranslations("settings.setup.blocks");
  const tg = useTranslations("blockGender");
  const orgId = useSession((s) => s.org?.id)!;
  const beds = useDemo((s) => s.beds);
  const residents = useDemo((s) => s.residents);
  const errText = useSetupError();
  const [rows, setRows] = useState<BlockSetup[]>(() => hostel.blocks.map(({ id, name, gender, curfew }) => ({ id, name, gender, curfew })));
  const [busy, setBusy] = useState(false);
  const roomsIn = (id: string) => rooms.filter((r) => r.block === id).length;
  const bedsIn = (id: string) => beds.filter((b) => b.block === id).length;
  /** People living in a block who aren't of the gender it is set for. */
  const others = (row: BlockSetup) => residents.filter((r) => r.status !== "checked_out" && r.bedId.split("-")[0] === row.id && r.gender !== row.gender).length;
  const set = (id: string, patch: Partial<BlockSetup>) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const badRow = rows.find((r) => !r.name.trim() || r.name.trim().length > 40 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.curfew));
  const nextId = nextBlockId(rows.map((r) => r.id));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (badRow) return;
    setBusy(true);
    try {
      await setBlocks(orgId, rows.map((r) => ({ ...r, name: r.name.trim() })));
      toast(t("saved"));
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader title={t("title")} meta={t("body")} />
      <form onSubmit={save} className="space-y-3 px-5 pb-5">
        {rows.map((row) => {
          const n = roomsIn(row.id);
          const mixed = others(row);
          return (
            <fieldset key={row.id} className="rounded-lg border border-line p-4" disabled={disabled}>
              <legend className="sr-only">{t("legend", { block: row.id })}</legend>
              <div className="flex items-center justify-between gap-3">
                <p className="flex items-center gap-2 text-sm font-medium text-fg">
                  <span className="grid size-7 place-items-center rounded-md bg-surface-2 font-mono text-xs" aria-hidden>{row.id}</span>
                  {t("size", { rooms: n, beds: bedsIn(row.id) })}
                </p>
                {n === 0 && rows.length > 1 && (
                  <Button type="button" variant="quiet" size="sm" onClick={() => setRows((rs) => rs.filter((r) => r.id !== row.id))} aria-label={t("remove", { block: row.id })}>
                    <Trash2 /> {t("removeShort")}
                  </Button>
                )}
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto_8rem] sm:items-end">
                <Field id={`blk-name-${row.id}`} label={t("name")} value={row.name} maxLength={40} onChange={(e) => set(row.id, { name: e.target.value })}
                  error={!row.name.trim() ? t("nameMissing") : undefined} />
                <div className="space-y-1.5">
                  <p className="text-sm font-medium text-fg" id={`blk-g-${row.id}`}>{t("for")}</p>
                  <div role="radiogroup" aria-labelledby={`blk-g-${row.id}`} className="grid grid-cols-2 rounded-[10px] bg-surface-2 p-0.5">
                    {(["M", "F"] as Gender[]).map((g) => (
                      <button key={g} type="button" role="radio" aria-checked={row.gender === g} onClick={() => set(row.id, { gender: g })}
                        className={cn("h-10 rounded-lg px-4 text-sm font-medium transition-colors md:h-8", row.gender === g ? "bg-surface text-fg shadow-sm dark:bg-surface-3" : "text-fg-2")}>
                        {tg(g)}
                      </button>
                    ))}
                  </div>
                </div>
                <Field id={`blk-cf-${row.id}`} type="time" label={t("curfew")} value={row.curfew} onChange={(e) => set(row.id, { curfew: e.target.value })} />
              </div>
              {mixed > 0 && <p className="mt-2 text-small text-warning-fg">{t("mixed", { n: mixed, gender: row.gender === "M" ? "F" : "M" })}</p>}
            </fieldset>
          );
        })}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" loading={busy} disabled={disabled || !!badRow}>{t("save")}</Button>
          {nextId && (
            <Button type="button" variant="secondary" disabled={disabled} onClick={() => setRows((rs) => [...rs, { id: nextId, name: `Block ${nextId}`, gender: "M", curfew: "22:00" }])}>
              <Plus /> {t("add")}
            </Button>
          )}
        </div>
        <p className="text-small text-fg-3">{t("note")}</p>
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------------------
function Rooms({ disabled }: { disabled: boolean }) {
  const t = useTranslations("settings.setup.rooms");
  const f = useFormat();
  const blockName = useBlockName();
  const orgId = useSession((s) => s.org?.id)!;
  const beds = useDemo((s) => s.beds);
  const residents = useDemo((s) => s.residents);
  const errText = useSetupError();
  const blockList = hostel.blocks.map((b) => b.id);
  const [blockPick, setBlock] = useState(blockList[0] ?? "A");
  const block = blockList.includes(blockPick) ? blockPick : (blockList[0] ?? "A");
  const floors = floorsOf(block);
  const [floorPick, setFloor] = useState(floors[0]);
  const floor = floors.includes(floorPick) ? floorPick : floors[0];
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ floor: string; number: string; beds: number }>({ floor: String(floor), number: "", beds: 2 });

  const taken = useMemo(() => {
    const live = new Set(residents.filter((r) => r.status !== "checked_out").map((r) => r.bedId));
    const out: Record<string, number> = {};
    for (const b of beds) if (b.status === "occupied" || b.status === "reserved" || b.residentId || live.has(b.id)) out[b.roomId] = (out[b.roomId] ?? 0) + 1;
    return out;
  }, [beds, residents]);
  const list = rooms.filter((r) => r.block === block && r.floor === floor).sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
  const draftFloor = Number(draft.floor);
  // the next free number on the floor being added to: 105 after 104, or 301 on an empty third floor
  function suggestedNumber() {
    const on = rooms.filter((r) => r.block === block && r.floor === draftFloor).map((r) => Number(r.number)).filter(Number.isFinite);
    let n = on.length ? Math.max(...on) + 1 : draftFloor * 100 + 1;
    while (rooms.some((r) => r.id === `${block}-${n}`)) n++;
    return String(n);
  }
  const draftNumber = (draft.number.trim() || suggestedNumber()).toUpperCase();
  const draftBad = !/^[A-Z0-9]{1,6}$/.test(draftNumber) ? "number" : !(draftFloor >= 1 && draftFloor <= 20) ? "floor" : rooms.some((r) => r.id === `${block}-${draftNumber}`) ? "exists" : null;

  async function run(key: string, fn: () => Promise<unknown>, ok: string) {
    setBusy(key);
    try {
      await fn();
      toast(ok);
      return true;
    } catch (err) {
      toast.error(errText(err));
      return false;
    } finally {
      setBusy(null);
    }
  }
  const pickFloor = (fl: number) => { setFloor(fl); setDraft((d) => ({ ...d, floor: String(fl) })); };

  return (
    <Card>
      <CardHeader title={t("title")} meta={t("body")} />
      <div className="space-y-4 px-5 pb-5">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-full space-y-1.5 sm:w-56">
            <Label htmlFor="rm-block">{t("block")}</Label>
            <select id="rm-block" className={SELECT} value={block} onChange={(e) => { setBlock(e.target.value); pickFloor(floorsOf(e.target.value)[0]); }}>
              {blockList.map((b) => <option key={b} value={b}>{blockName(b)}</option>)}
            </select>
          </div>
          <div role="radiogroup" aria-label={t("floor")} className="no-scrollbar flex max-w-full gap-1 overflow-x-auto rounded-md bg-surface-2 p-0.5">
            {floors.map((fl) => (
              <button key={fl} type="button" role="radio" aria-checked={floor === fl} onClick={() => pickFloor(fl)}
                className={cn("h-9 min-w-10 shrink-0 rounded-sm px-2.5 text-sm font-medium transition-colors md:h-8", floor === fl ? "bg-surface text-fg shadow-sm dark:bg-surface-3" : "text-fg-2 hover:text-fg")}>
                {t("floorN", { n: fl })}
              </button>
            ))}
          </div>
        </div>

        {list.length === 0 ? (
          <p className="rounded-md border border-dashed border-line px-4 py-6 text-center text-small text-fg-3">{t("empty")}</p>
        ) : (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {list.map((r) => {
              const used = taken[r.id] ?? 0;
              return (
                <li key={r.id} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1.5 px-3 py-2.5 sm:grid-cols-[4.5rem_9rem_8rem_1fr_auto]">
                  <span className="col-start-1 row-start-1 font-mono text-sm font-medium text-fg">{r.id}</span>
                  <select aria-label={t("typeOf", { room: r.id })} className={cn(SELECT, "col-start-1 row-start-2 sm:col-start-2 sm:row-start-1")} value={r.capacity} disabled={disabled || busy !== null}
                    onChange={(e) => { const n = Number(e.target.value); run(r.id, () => setRoomBeds(orgId, r.id, n), t("changed", { room: r.id, n })); }}>
                    {BED_COUNTS.map((n) => <option key={n} value={n}>{t("bedsN", { n })}</option>)}
                  </select>
                  <RentBox room={r} disabled={disabled || busy !== null} className="col-start-2 row-start-2 sm:col-start-3 sm:row-start-1"
                    onSave={(rent) => run(r.id, () => setRoomRent(orgId, r.id, rent), rent === null ? t("rentCleared", { room: r.id }) : t("rentSaved", { room: r.id, amount: f.inr(rent) }))} />
                  <span className="col-span-2 row-start-3 min-w-0 text-small text-fg-3 sm:col-span-1 sm:col-start-4 sm:row-start-1">
                    {t("usage", { taken: used, beds: r.capacity })} · {t("perBed", { amount: f.inr(r.rent) })}{r.ownRent != null ? ` · ${t("own")}` : ""}
                  </span>
                  <Button type="button" variant="quiet" size="icon" className="col-start-2 row-start-1 sm:col-start-5" aria-label={used ? t("removeTaken", { room: r.id }) : t("remove", { room: r.id })} title={used ? t("removeTaken", { room: r.id }) : undefined}
                    disabled={disabled || used > 0 || busy !== null} onClick={() => setConfirm(r.id)}>
                    <Trash2 />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        <form className="grid gap-3 rounded-lg bg-surface-2/60 p-4 sm:grid-cols-[6rem_8rem_1fr_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (draftBad) return;
            run("add", () => addRoom(orgId, { block, floor: draftFloor, number: draftNumber, beds: draft.beds }), t("added", { room: `${block}-${draftNumber}` }))
              .then((ok) => { if (ok) { setFloor(draftFloor); setDraft((d) => ({ ...d, number: "" })); } });
          }}>
          <Field id="rm-floor" label={t("floor")} inputMode="numeric" value={draft.floor} disabled={disabled}
            onChange={(e) => setDraft((d) => ({ ...d, floor: e.target.value.replace(/[^\d]/g, "").slice(0, 2) }))} />
          <Field id="rm-number" label={t("number")} placeholder={draftFloor >= 1 && draftFloor <= 20 ? suggestedNumber() : ""} value={draft.number} disabled={disabled} maxLength={6}
            onChange={(e) => setDraft((d) => ({ ...d, number: e.target.value }))}
            error={draft.number && draftBad === "number" ? t("numberHint") : draft.number && draftBad === "exists" ? t("exists") : draftBad === "floor" && draft.floor ? t("floorHint") : undefined} />
          <div className="space-y-1.5">
            <Label htmlFor="rm-type">{t("type")}</Label>
            <select id="rm-type" className={SELECT} value={draft.beds} disabled={disabled} onChange={(e) => setDraft((d) => ({ ...d, beds: Number(e.target.value) }))}>
              {BED_COUNTS.map((n) => <option key={n} value={n}>{t("bedsN", { n })}</option>)}
            </select>
          </div>
          <Button type="submit" variant="primary" loading={busy === "add"} disabled={disabled || !!draftBad || busy !== null}><Plus /> {t("add")}</Button>
        </form>
        <p className="text-small text-fg-3">{t("note")}</p>
        <RoomsFile disabled={disabled} errText={errText} />
      </div>

      <AlertDialog open={!!confirm} onOpenChange={(v) => !v && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("confirmTitle", { room: confirm ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t("confirmBody", { beds: rooms.find((r) => r.id === confirm)?.capacity ?? 0 })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => { const id = confirm!; setConfirm(null); run(id, () => removeRoom(orgId, id), t("removed", { room: id })); }}>
              {t("confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

/** A room's own rent per bed. Empty means the rate card's, shown faint; Enter or leaving the box saves. */
function RentBox({ room, disabled, className, onSave }: { room: Room; disabled: boolean; className?: string; onSave: (rent: number | null) => void }) {
  const t = useTranslations("settings.setup.rooms");
  const rates = useSession((s) => s.org?.rates);
  const saved = room.ownRent == null ? "" : String(room.ownRent);
  const [value, setValue] = useState(saved);
  const [was, setWas] = useState(saved);
  if (saved !== was) { setWas(saved); setValue(saved); }
  const bad = value !== "" && (!/^\d{1,7}$/.test(value) || Number(value) > 1000000);
  function commit() {
    if (bad || value === saved) return;
    onSave(value === "" ? null : Number(value));
  }
  return (
    <input className={cn(SELECT, "tnum", className)} inputMode="numeric" value={value} disabled={disabled} placeholder={String(bedRent(rates, room.capacity, room.tags ?? []) ?? "")}
      aria-label={t("ownRent", { room: room.id })} title={bad ? t("rentInvalid") : t("ownRent", { room: room.id })} aria-invalid={bad || undefined}
      onChange={(e) => setValue(e.target.value.replace(/[^\d]/g, "").slice(0, 7))} onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }} />
  );
}

// ---------------------------------------------------------------------------
function Cutoffs({ disabled }: { disabled: boolean }) {
  const t = useTranslations("settings.setup.cutoffs");
  const tm = useTranslations("meals");
  const orgId = useSession((s) => s.org?.id)!;
  const errText = useSetupError();
  const [form, setForm] = useState<Record<Meal, { time: string; dayBefore: boolean }>>(() =>
    Object.fromEntries(MEALS.map((m) => { const p = cutoffParts(messMenu.cutoffs[m]); return [m, { time: p.time.padStart(5, "0"), dayBefore: p.dayBefore }]; })) as Record<Meal, { time: string; dayBefore: boolean }>);
  const [busy, setBusy] = useState(false);
  const bad = MEALS.find((m) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(form[m].time));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (bad) return;
    setBusy(true);
    try {
      await setCutoffs(orgId, Object.fromEntries(MEALS.map((m) => [m, `${form[m].time}${form[m].dayBefore ? " previous day" : ""}`])) as Record<Meal, string>);
      toast(t("saved"));
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader title={t("title")} meta={t("body")} />
      <form onSubmit={save} className="space-y-3 px-5 pb-5">
        {MEALS.map((m) => (
          <div key={m} className="grid grid-cols-[1fr_9rem] items-center gap-x-3 gap-y-1 sm:grid-cols-[10rem_9rem_1fr]">
            <Label htmlFor={`cut-${m}`} className="text-sm text-fg">{tm(m)}</Label>
            <input id={`cut-${m}`} type="time" value={form[m].time} disabled={disabled} aria-invalid={bad === m || undefined}
              onChange={(e) => setForm((fm) => ({ ...fm, [m]: { ...fm[m], time: e.target.value } }))}
              className={cn(SELECT, "tnum")} />
            <label className="col-span-2 flex items-center gap-2 text-small text-fg-2 sm:col-span-1">
              <Checkbox checked={form[m].dayBefore} disabled={disabled} onCheckedChange={(v) => setForm((fm) => ({ ...fm, [m]: { ...fm[m], dayBefore: v === true } }))} />
              {t("dayBefore")}
            </label>
          </div>
        ))}
        <Button type="submit" variant="primary" loading={busy} disabled={disabled || !!bad}>{t("save")}</Button>
        <p className="text-small text-fg-3">{t("note")}</p>
      </form>
    </Card>
  );
}
