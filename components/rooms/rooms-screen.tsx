"use client";

import { Fragment, createContext, useContext, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { motion } from "framer-motion";
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent,
} from "@dnd-kit/core";
import { toast } from "sonner";
import { Clock, GripVertical, Plus, Wrench, ArrowUpDown, Bath, Move, Tag, X } from "lucide-react";
import { Card, PageHeader } from "@/components/common/card";
import { ErrorState, Sk } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useDemo } from "@/lib/store";
import { useSession } from "@/lib/session";
import { setRoomTags } from "@/lib/setup";
import { useUI } from "@/components/shell/ui-store";
import { useBlockName, useFormat, useMediaQuery, useScreenState } from "@/lib/hooks";
import { invoiceState, occupancy, roomById, genderFits, blockIds, blockGender, floorsOf, tagsInUse, hasTag, bedRent } from "@/lib/selectors";
import { todayISO } from "@/lib/clock";
import { initials } from "@/lib/format";
import { rooms, type Bed, type BlockId, type Resident, type Room } from "@/data";

const MAX_TAGS = 8;
const ALL = "__all";
import { cn } from "@/lib/utils";

export function RoomsScreen() {
  const wide = useMediaQuery("(min-width: 768px)", true);
  const t = useTranslations("rooms");
  const tb = useTranslations("bedStatus");
  const tg = useTranslations("blockGender");
  const f = useFormat();
  const params = useSearchParams();
  const blockName = useBlockName();
  const [blockPick, setBlock] = useState<BlockId>((params.get("block") as BlockId) || "A");
  const [floorPick, setFloor] = useState<number>(Number(params.get("floor")) || 1);
  // the hostel's own blocks and floors (Settings → Hostel setup); fall back to the first when the pick isn't there
  const block = blockIds().includes(blockPick) ? blockPick : (blockIds()[0] ?? "A");
  const floors = floorsOf(block);
  const floor = floors.includes(floorPick) ? floorPick : floors[0];
  const highlight = params.get("room");
  const { loading, error, retry } = useScreenState("rooms");
  const beds = useDemo((s) => s.beds);
  const residents = useDemo((s) => s.residents);
  const invoices = useDemo((s) => s.invoices);
  const moveResident = useDemo((s) => s.moveResident);
  const openCheckIn = useUI((s) => s.openCheckIn);
  const [dragging, setDragging] = useState<string | null>(null);
  const [pending, setPending] = useState<{ residentId: string; from: string; to: string } | null>(null);
  // rooms are reference data: listening to the hostel makes this screen show new tags as soon as the hostel loads again
  useSession((s) => s.org);
  const tags = tagsInUse();
  const [tagPick, setTagPick] = useState<string | null>(params.get("tag"));
  const tag = tagPick && tags.some((x) => x.tag === tagPick) ? tagPick : null;
  const [editing, setEditing] = useState<Room | null>(null);
  const tagged = tag ? rooms.filter((r) => hasTag(r, tag)) : [];
  const taggedIds = new Set(tagged.map((r) => r.id));
  const taggedFree = beds.filter((b) => b.status === "vacant" && taggedIds.has(b.roomId)).length;
  const taggedIn = (b: string, fl?: number) => tagged.filter((r) => r.block === b && (fl === undefined || r.floor === fl)).length;

  const today = todayISO();
  const resById = useMemo(() => Object.fromEntries(residents.map((r) => [r.id, r])), [residents]);
  const overdue = useMemo(() => {
    const s = new Set<string>();
    for (const i of invoices) if (i.status === "unpaid" && invoiceState(i, today).state === "overdue") s.add(i.residentId);
    return s;
  }, [invoices, today]);
  const all = occupancy(beds);
  const floorBeds = beds.filter((b) => b.block === block && b.floor === floor);
  const floorOcc = occupancy(floorBeds);
  const floorRooms = rooms.filter((r) => r.block === block && r.floor === floor);
  // rooms in number order, the first half along one side of the corridor and the rest along the other
  const ordered = [...floorRooms].sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
  const half = Math.ceil(ordered.length / 2);
  const topRow = ordered.slice(0, half);
  const bottomRow = ordered.slice(half);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));
  const onDragStart = (e: DragStartEvent) => setDragging(String(e.active.id));
  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null);
    const from = String(e.active.id);
    const to = e.over ? String(e.over.id) : null;
    if (!to || to === from) return;
    const fromBed = beds.find((b) => b.id === from);
    const toBed = beds.find((b) => b.id === to);
    if (!fromBed?.residentId || toBed?.status !== "vacant") return;
    setPending({ residentId: fromBed.residentId, from, to });
  };
  const draggingBed = dragging ? beds.find((b) => b.id === dragging) : null;
  const draggingRes = draggingBed?.residentId ? resById[draggingBed.residentId] : null;

  const pr = pending ? resById[pending.residentId] : null;
  const fromRent = pending ? roomById[pending.from.split("-").slice(0, 2).join("-")].rent : 0;
  const toRent = pending ? roomById[pending.to.split("-").slice(0, 2).join("-")].rent : 0;
  const genderBlock = (b: string, r: Resident | null) => !r || genderFits(b, r.gender);

  return (
    <>
      <PageHeader
        title={t("title")}
        description={loading ? " " : t("subtitle", { occupied: all.occupied, vacant: all.vacant, reserved: all.reserved, maintenance: all.maintenance })}
        actions={<Button variant="primary" onClick={() => openCheckIn()} data-tour="checkin-button"><Plus /> {t("checkIn")}</Button>}
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div role="tablist" aria-label={t("blocks")} className="flex gap-1 rounded-md bg-surface-2 p-0.5">
          {(blockIds() as BlockId[]).map((b) => (
            <button key={b} role="tab" aria-selected={block === b} onClick={() => setBlock(b)} className={cn("min-h-8 rounded-sm px-3 py-1 text-sm font-medium transition-colors", block === b ? "bg-surface text-fg shadow-sm dark:bg-surface-3" : "text-fg-2 hover:text-fg")}>
              {blockName(b)} <span className="text-xs font-normal text-fg-3">· {tg(blockGender(b))}</span>
              {tag && <TagCount n={taggedIn(b)} />}
            </button>
          ))}
        </div>
        <div role="radiogroup" aria-label={t("floor")} className="flex gap-1 rounded-md bg-surface-2 p-0.5">
          {floors.map((fl) => (
            <button key={fl} role="radio" aria-checked={floor === fl} onClick={() => setFloor(fl)} className={cn("h-8 min-w-9 rounded-sm px-2.5 text-sm font-medium transition-colors", floor === fl ? "bg-surface text-fg shadow-sm dark:bg-surface-3" : "text-fg-2 hover:text-fg")}>
              {t("floorShort", { n: fl })}
              {tag && <TagCount n={taggedIn(block, fl)} />}
            </button>
          ))}
        </div>
        {tags.length > 0 && (
          <Select value={tag ?? ALL} onValueChange={(v) => setTagPick(v === ALL ? null : v)}>
            <SelectTrigger size="sm" aria-label={t("tags.filter")} className={cn("w-auto max-w-56", tag && "border-brand text-fg")}>
              <Tag className="size-3.5 text-fg-3" aria-hidden />
              <SelectValue>{tag ?? t("tags.all")}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t("tags.all")}</SelectItem>
              {tags.map((x) => (
                <SelectItem key={x.tag} value={x.tag}>{x.tag} <span className="text-fg-3 tnum">· {x.count}</span></SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-2" aria-label={t("legend")}>
          {(["occupied", "vacant", "reserved", "maintenance"] as const).map((s) => (
            <span key={s} className="inline-flex items-center gap-1.5 text-xs text-fg-2">
              <BedSwatch status={s} /> {tb(s)} <span className="text-fg-3 tnum">{loading ? "" : floorOcc[s]}</span>
            </span>
          ))}
        </div>
      </div>

      {tag && (
        <p className="-mt-1 mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-fg-2" role="status">
          <span>{t("tags.summary", { tag, rooms: tagged.length, free: taggedFree })}</span>
          <Button variant="quiet" size="xs" onClick={() => setTagPick(null)}>{t("tags.clear")}</Button>
        </p>
      )}

      {error ? (
        <Card><ErrorState what={t("what")} onRetry={retry} /></Card>
      ) : (
        <RoomsCtx.Provider value={{ beds, resById, overdue, dragging, highlight, today, tag, editTags: setEditing }}>
        <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
          <Card className="overflow-hidden" data-tour="floorplan">
            <div className="flex items-center justify-between border-b border-line px-5 py-3">
              <p className="text-sm font-semibold text-fg">{t("floorTitle", { block: blockName(block), floor })}</p>
              <p className="hidden items-center gap-1.5 text-xs text-fg-3 sm:flex"><Move className="size-3.5" aria-hidden /> {t("dragHint")}</p>
            </div>
            {/* phones: rooms as a two-column grid of cards; a room of 5 or more beds takes a full row */}
            {!wide ? (
            <div className="grid grid-cols-2 gap-3 p-3">
              {[...topRow, ...bottomRow].map((room) => <RoomCard key={room.id} room={room} loading={loading} anchor cols={phoneCols(room.capacity)} className={room.capacity >= 5 ? "col-span-2" : undefined} />)}
            </div>
            ) : (
            <div className="p-4 sm:p-5">
              <div>
                <FloorRow rooms={topRow} loading={loading} />
                <div className="my-3 flex items-center gap-3" aria-hidden>
                  <span className="flex items-center gap-1 rounded-sm bg-surface-2 px-2 py-1 text-xs text-fg-3"><ArrowUpDown className="size-3" /> {t("stairs")}</span>
                  <div className="h-px flex-1 border-t border-dashed border-line-strong" />
                  <span className="text-xs tracking-wide text-fg-3">{t("corridor")}</span>
                  <div className="h-px flex-1 border-t border-dashed border-line-strong" />
                  <span className="flex items-center gap-1 rounded-sm bg-surface-2 px-2 py-1 text-xs text-fg-3"><Bath className="size-3" /> {t("washrooms")}</span>
                </div>
                <FloorRow rooms={bottomRow} loading={loading} />
              </div>
            </div>
            )}
          </Card>

          <DragOverlay dropAnimation={{ duration: 200, easing: "cubic-bezier(.2,0,0,1)" }}>
            {draggingRes ? (
              <div className="grid h-12 w-10 scale-[1.04] place-items-center rounded-sm bg-brand text-xs font-medium text-white shadow-lg">{initials(draggingRes.name)}</div>
            ) : null}
          </DragOverlay>
        </DndContext>
        </RoomsCtx.Provider>
      )}

      <AlertDialog open={!!pending} onOpenChange={(o) => !o && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pr ? t("moveTitle", { name: pr.name }) : ""}</AlertDialogTitle>
            <AlertDialogDescription>
              {pending && t("moveBody", { from: pending.from, to: pending.to })}{" "}
              {pending && (fromRent === toRent ? t("rentSame", { rent: f.inr(fromRent) }) : t("rentChange", { from: f.inr(fromRent), to: f.inr(toRent) }))}
              {pending && pr && !genderBlock(pending.to[0], pr) && <span className="mt-2 block text-danger-fg">{t("genderWarn")}</span>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={!!(pending && pr && !genderBlock(pending.to[0], pr))}
              onClick={() => pending && moveResident(pending.residentId, pending.to)}
            >
              {t("moveConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <TagEditor room={editing} onClose={() => setEditing(null)} />
    </>
  );

}

/** How many rooms with the chosen tag a block or floor has. */
function TagCount({ n }: { n: number }) {
  return <span className={cn("ml-1.5 text-xs tnum", n ? "font-semibold text-brand" : "font-normal text-fg-3")}>{n}</span>;
}

/** Add or remove a room's tags. Suggests the tags the hostel already uses first, so the same thing is spelled one way. */
function TagEditor({ room, onClose }: { room: Room | null; onClose: () => void }) {
  const t = useTranslations("rooms.tags");
  const tc = useTranslations("rooms");
  const orgId = useSession((s) => s.org?.id);
  const rates = useSession((s) => s.org?.rates);
  const f = useFormat();
  const [draft, setDraft] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [forRoom, setForRoom] = useState<string | null>(null);
  if (room && room.id !== forRoom) {
    setForRoom(room.id);
    setDraft(room.tags ?? []);
    setText("");
  }
  const has = (x: string) => draft.some((d) => d.toLowerCase() === x.toLowerCase());
  const full = draft.length >= MAX_TAGS;
  const suggestions = [...new Set([...tagsInUse().map((x) => x.tag), ...t("suggest").split(",")])].filter((x) => !has(x)).slice(0, 12);
  const add = (raw: string) => {
    const x = raw.trim().replace(/\s+/g, " ").slice(0, 24);
    if (x && !has(x) && !full) setDraft([...draft, x]);
    setText("");
  };
  const close = () => { setForRoom(null); onClose(); };

  async function save() {
    if (!room || !orgId) return;
    const final = text.trim() && !has(text.trim()) && !full ? [...draft, text.trim().replace(/\s+/g, " ")] : draft;
    setBusy(true);
    try {
      await setRoomTags(orgId, room.id, final);
      toast(t("saved", { room: room.id }));
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={!!room} onOpenChange={(o) => !o && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{room ? t("title", { room: room.id }) : ""}</DialogTitle>
          <DialogDescription>{t("body")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <ul className="flex min-h-8 flex-wrap items-center gap-1.5" aria-label={t("current")}>
            {draft.length === 0 && <li className="text-small text-fg-3">{t("none")}</li>}
            {draft.map((x) => (
              <li key={x} className="inline-flex items-center gap-1 rounded-md bg-brand-tint py-1 pr-1 pl-2.5 text-small text-brand-tint-fg">
                {x}
                <button type="button" onClick={() => setDraft(draft.filter((d) => d !== x))} aria-label={t("remove", { tag: x })} className="grid size-6 place-items-center rounded-sm hover:bg-brand/15">
                  <X className="size-3.5" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          <form className="grid gap-1.5" onSubmit={(e) => { e.preventDefault(); add(text); }}>
            <Label htmlFor="tag-new">{t("label")}</Label>
            <div className="flex gap-2">
              <Input id="tag-new" value={text} onChange={(e) => setText(e.target.value)} maxLength={24} placeholder={t("placeholder")} autoComplete="off" disabled={full} />
              <Button type="submit" variant="secondary" disabled={full || !text.trim()}>{t("add")}</Button>
            </div>
            {full && <p className="text-xs text-fg-3">{t("max", { n: MAX_TAGS })}</p>}
          </form>
          {suggestions.length > 0 && !full && (
            <div className="grid gap-1.5">
              <p className="text-xs text-fg-3">{t("suggestions")}</p>
              <div className="flex flex-wrap gap-1.5">
                {suggestions.map((x) => (
                  <button key={x} type="button" onClick={() => add(x)} className="inline-flex h-8 items-center gap-1 rounded-md border border-dashed border-line-strong px-2.5 text-small text-fg-2 transition-colors hover:border-brand hover:text-fg">
                    <Plus className="size-3" aria-hidden /> {x}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        {room && (() => {
          // a priced tag (AC on the rate card) changes what each bed costs: say so before saving
          const next = bedRent(rates, room.capacity, draft);
          return next !== null && next !== room.rent ? (
            <p className="rounded-md bg-warning-tint px-3 py-2 text-small text-warning-fg" role="status">{t("rentChange", { from: f.inr(room.rent), to: f.inr(next) })}</p>
          ) : null;
        })()}
        <DialogFooter>
          <Button variant="quiet" onClick={close}>{tc("cancel")}</Button>
          <Button variant="primary" onClick={save} disabled={busy}>{t("save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Ctx = {
  beds: Bed[];
  resById: Record<string, Resident>;
  overdue: Set<string>;
  dragging: string | null;
  highlight: string | null;
  today: string;
  /** the tag the rooms are filtered by: rooms without it are dimmed */
  tag: string | null;
  editTags: (room: Room) => void;
};
const RoomsCtx = createContext<Ctx>(null as unknown as Ctx);

/** Beds across a room card on the floor plan: up to 4 in one line, more in two lines (three past 16). */
const bedCols = (n: number) => (n <= 4 ? n : Math.min(8, Math.ceil(n / 2)));
/** Beds across a card on a phone: 4 as two pairs, bigger rooms in even lines of up to 6. */
const phoneCols = (n: number) => (n <= 3 ? n : n === 4 ? 2 : Math.ceil(n / Math.ceil(n / 6)));
/** A card's natural width: its beds (40px each, 6px apart) plus padding, never narrower than its number and rent need. */
const cardWidth = (n: number) => Math.max(164, 46 * bedCols(n) + 20);

/** One side of the corridor. Rooms keep their natural width and wrap onto more lines rather than squeezing. */
function FloorRow({ rooms: list, loading: l }: { rooms: typeof rooms; loading: boolean }) {
  return (
    <div className="flex flex-wrap gap-3">
      {list.map((room) => {
        const w = cardWidth(room.capacity);
        return <RoomCard key={room.id} room={room} loading={l} anchor cols={bedCols(room.capacity)} style={{ flex: `1 1 ${w}px`, maxWidth: w + 96 }} />;
      })}
    </div>
  );
}

function RoomCard({ room, loading: l, className, style, cols, anchor = false }: { room: (typeof rooms)[number]; loading: boolean; className?: string; style?: React.CSSProperties; cols?: number; anchor?: boolean }) {
  const { beds, resById, overdue, dragging, highlight, tag, editTags } = useContext(RoomsCtx);
  const t = useTranslations("rooms");
  const f = useFormat();
  const tags = room.tags ?? [];
  const off = !!tag && !hasTag(room, tag);
  return (
    <div
      id={anchor ? `room-${room.id}` : undefined}
      className={cn(
        "min-w-0 rounded-xl border bg-surface p-3 transition-[border-color,opacity] hover:border-line-strong md:rounded-lg",
        highlight === room.id ? "border-brand ring-2 ring-brand/20" : tag && !off ? "border-brand/60" : "border-line",
        off && "opacity-40",
        className
      )}
      style={style}
    >
      <div className="mb-2.5 flex items-baseline justify-between gap-2">
        <span className="font-mono text-small font-medium whitespace-nowrap text-fg">{room.id}</span>
        <span className="shrink-0 text-xs text-fg-3" title={t("perBedLong", { amount: f.inr(room.rent) })}>{t("perBed", { amount: f.inrCompact(room.rent) })}</span>
      </div>
      <div className="-mt-2 mb-2 flex min-w-0 items-center gap-0.5">
        <p className="min-w-0 flex-1 truncate text-xs text-fg-3">{t("type.size", { n: room.capacity })}</p>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => editTags(room)}
              aria-label={t("tags.edit", { room: room.id })}
              className="-my-1 -mr-1.5 grid size-6 shrink-0 place-items-center rounded-sm text-fg-3 transition-colors hover:bg-surface-2 hover:text-fg"
            >
              <Tag className="size-3.5" aria-hidden />
            </button>
          </TooltipTrigger>
          <TooltipContent>{t("tags.edit", { room: room.id })}</TooltipContent>
        </Tooltip>
      </div>
      {tags.length > 0 && (
        <ul className="-mt-1 mb-2 flex flex-wrap gap-1" aria-label={t("tags.on", { room: room.id })}>
          {tags.map((x) => (
            <li key={x} className={cn("max-w-full truncate rounded-sm px-1.5 py-0.5 text-xs leading-tight", tag && x.toLowerCase() === tag.toLowerCase() ? "bg-brand-tint text-brand-tint-fg" : "bg-surface-2 text-fg-2")}>{x}</li>
          ))}
        </ul>
      )}
      <div className={cols ? "grid gap-1.5" : "flex flex-wrap gap-1.5"} style={cols ? { gridTemplateColumns: `repeat(${cols}, 2.5rem)` } : undefined}>
        {beds.filter((b) => b.roomId === room.id).map((b) =>
          l ? <Sk key={b.id} className="h-12 w-10 rounded-sm" /> : (
            <BedTile key={b.id} bed={b} resident={b.residentId ? resById[b.residentId] : undefined} overdue={!!b.residentId && overdue.has(b.residentId)} dimmed={!!dragging && b.status !== "vacant" && b.id !== dragging} />
          )
        )}
      </div>
    </div>
  );
}

function BedTile({ bed, resident, overdue: od, dimmed }: { bed: Bed; resident?: Resident; overdue: boolean; dimmed: boolean }) {
  const t = useTranslations("rooms");
  const tb = useTranslations("bedStatus");
  const f = useFormat();
  const { today } = useContext(RoomsCtx);
  const openResident = useUI((s) => s.openResident);
  const openBed = useUI((s) => s.openBed);
  const label = t("bedAria", {
    bed: `${bed.roomId} ${t("bed", { n: bed.label })}`,
    status: tb(bed.status),
    name: resident?.name ?? "none",
    overdue: od ? "yes" : "no",
  });
  const onClick = () => (resident ? openResident(resident.id) : openBed(bed.id));
  if (bed.status === "occupied" && resident) return <OccupiedTile bed={bed} resident={resident} overdue={od} label={label} onClick={onClick} dimmed={dimmed} />;
  if (bed.status === "vacant") return <VacantTile bed={bed} label={label} onClick={onClick} />;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          onClick={onClick}
          aria-label={label}
          className={cn(
            "grid h-12 w-10 place-items-center rounded-sm transition-opacity",
            bed.status === "reserved" ? "border border-warning bg-warning-tint text-warning-fg" : "bg-hatch text-fg-3",
            dimmed && "opacity-40"
          )}
        >
          {bed.status === "reserved" ? <Clock className="size-4" aria-hidden /> : <Wrench className="size-4" aria-hidden />}
        </button>
      </TooltipTrigger>
      <TooltipContent>{bed.status === "reserved" ? t("reservedFor", { name: bed.reservation?.name ?? "", date: f.day(bed.reservation?.from ?? today) }) : bed.maintenanceNote}</TooltipContent>
    </Tooltip>
  );
}

function OccupiedTile({ bed, resident, overdue: od, label, onClick, dimmed }: { bed: Bed; resident: Resident; overdue: boolean; label: string; onClick: () => void; dimmed: boolean }) {
  const t = useTranslations("rooms");
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: bed.id });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <motion.button
          layoutId={`res-${resident.id}`}
          ref={setNodeRef}
          {...attributes}
          {...listeners}
          onClick={onClick}
          aria-label={label}
          aria-roledescription={t("draggable")}
          transition={{ type: "spring", stiffness: 420, damping: 36 }}
          className={cn(
            "group relative grid h-12 w-10 cursor-grab touch-none place-items-center rounded-sm bg-brand text-xs font-medium text-white transition-opacity active:cursor-grabbing",
            isDragging && "opacity-30",
            dimmed && "opacity-40"
          )}
        >
          {initials(resident.name)}
          <GripVertical className="absolute bottom-0.5 size-3 opacity-0 transition-opacity group-hover:opacity-60" aria-hidden />
          {od && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-danger ring-1 ring-white" aria-hidden />}
        </motion.button>
      </TooltipTrigger>
      <TooltipContent>{resident.name}{od ? ` · ${t("overdue")}` : ""}</TooltipContent>
    </Tooltip>
  );
}

function VacantTile({ bed, label, onClick }: { bed: Bed; label: string; onClick: () => void }) {
  const { dragging } = useContext(RoomsCtx);
  const { setNodeRef, isOver } = useDroppable({ id: bed.id });
  return (
    <button
      ref={setNodeRef}
      onClick={onClick}
      aria-label={label}
      data-tour={`bed-${bed.id}`}
      className={cn(
        "group grid h-12 w-10 place-items-center rounded-sm border-[1.5px] border-dashed text-fg-3 transition-colors",
        isOver ? "border-brand bg-brand-tint text-brand-tint-fg" : dragging ? "border-brand/70 text-brand-text" : "border-line-input hover:border-brand hover:text-brand-text"
      )}
    >
      <Plus className={cn("size-4 transition-opacity", isOver || dragging ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100")} aria-hidden />
    </button>
  );
}

export function BedSwatch({ status }: { status: Bed["status"] }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block h-3.5 w-3 rounded-xs",
        status === "occupied" && "bg-brand",
        status === "vacant" && "border border-dashed border-line-input",
        status === "reserved" && "border border-warning bg-warning-tint",
        status === "maintenance" && "bg-hatch"
      )}
    />
  );
}

export function RoomsFallback() {
  return <Fragment />;
}
