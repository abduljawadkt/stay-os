"use client";

// Settings → Hostel setup → Rooms and beds: many rooms at once from a spreadsheet. The owner downloads the rooms as a
// CSV file, changes or adds lines in Excel or Google Sheets, uploads it, sees every change it would make, and applies
// them together. The database checks each line and makes all the changes or none (lib/rooms-csv.ts, db/migrations/018).
import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertTriangle, Download, Upload } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useSession } from "@/lib/session";
import { useFormat } from "@/lib/hooks";
import { downloadCsv } from "@/lib/export";
import { MAX_ROOMS_IN_FILE, readRoomsFile, roomsCsvRows, type FileProblem, type RoomLine } from "@/lib/rooms-csv";
import { applyRoomsFile, checkRoomsFile, type RoomsFilePlan } from "@/lib/setup";
import { hostel } from "@/data";

const PROBLEMS = ["line", "block", "floor", "number", "beds", "bath", "rent", "tags_list", "tags_text", "tags_hidden", "tags_long", "tags_many", "twice", "taken", "remove_taken"];
const SHOW = 60;

interface Picked { key: number; name: string; lines: RoomLine[]; plan: RoomsFilePlan }

export function RoomsFile({ disabled, errText }: { disabled: boolean; errText: (e: unknown) => string }) {
  const t = useTranslations("settings.setup.rooms.file");
  const orgId = useSession((s) => s.org?.id)!;
  const input = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [picked, setPicked] = useState<Picked | null>(null);

  const fileProblem = (p: FileProblem) =>
    p.kind === "columns" ? t("bad.columns", { cols: p.missing.join(", ") }) : p.kind === "many" ? t("bad.many", { n: p.n, max: MAX_ROOMS_IN_FILE }) : t(`bad.${p.kind}`);

  function download() {
    const name = hostel.name.replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "") || "hostel";
    downloadCsv(`${name}_rooms.csv`, roomsCsvRows());
  }

  async function pick(file: File | undefined) {
    if (input.current) input.current.value = ""; // so the same file can be picked again once it is fixed
    if (!file) return;
    setReading(true);
    try {
      const read = await readRoomsFile(file);
      if ("problem" in read) {
        toast.error(fileProblem(read.problem));
        return;
      }
      const plan = await checkRoomsFile(orgId, read.lines, false);
      setPicked({ key: Date.now(), name: file.name, lines: read.lines, plan });
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setReading(false);
    }
  }

  return (
    <section aria-labelledby="rooms-file-title" className="rounded-lg border border-line p-4">
      <h3 id="rooms-file-title" className="text-sm font-medium text-fg">{t("title")}</h3>
      <p className="mt-1 text-small text-fg-2">{t("body")}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" variant="secondary" onClick={download}><Download /> {t("download")}</Button>
        <Button type="button" variant="secondary" loading={reading} disabled={disabled} onClick={() => input.current?.click()}><Upload /> {t("upload")}</Button>
        <input ref={input} type="file" accept=".csv,text/csv,.txt,text/plain" hidden onChange={(e) => pick(e.target.files?.[0])} />
      </div>
      <p className="mt-3 text-xs text-fg-3">{t("columns")}</p>
      {picked && <Review key={picked.key} picked={picked} errText={errText} onClose={() => setPicked(null)} />}
    </section>
  );
}

function Review({ picked, errText, onClose }: { picked: Picked; errText: (e: unknown) => string; onClose: () => void }) {
  const t = useTranslations("settings.setup.rooms.file");
  const orgId = useSession((s) => s.org?.id)!;
  const [open, setOpen] = useState(true);
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const { plan } = picked;

  const problems = [
    ...plan.problems,
    ...(remove ? plan.missing.filter((m) => m.taken > 0).map((m) => ({ row: null, code: "remove_taken", detail: m.id })) : []),
  ];
  const removing = remove ? plan.missing.length : 0;
  const total = plan.add.length + plan.change.length + removing;
  const beds = (n: number) => t("bedsN", { n });
  const bath = (b: string) => (b === "common" ? t("bath.common") : t("bath.attached"));
  const tags = (x: string[]) => (x.length ? x.join(", ") : t("noTags"));
  const f = useFormat();
  const rent = (x: number | null) => (x === null ? t("rateCard") : t("rentN", { amount: f.inr(x) }));
  const problemText = (code: string, detail?: string) => t(`problem.${PROBLEMS.includes(code) ? code : "other"}`, { detail: detail ?? "" });

  function close() {
    setOpen(false);
    setTimeout(onClose, 200);
  }
  async function apply() {
    setBusy(true);
    try {
      const done = await applyRoomsFile(orgId, picked.lines, remove);
      toast(t("applied", { added: done.added ?? 0, changed: done.changed ?? 0, removed: done.removed ?? 0 }));
      close();
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{t("reviewTitle")}</DialogTitle>
          <DialogDescription>{t("reviewBody", { file: picked.name })}</DialogDescription>
        </DialogHeader>

        <div className="grid min-w-0 gap-4">
          {problems.length > 0 && (
            <div role="alert" className="rounded-lg border border-danger/30 bg-danger-tint p-3">
              <p className="flex items-center gap-2 text-sm font-medium text-danger-fg">
                <AlertTriangle className="size-4 shrink-0" aria-hidden /> {t("problemsTitle", { n: problems.length })}
              </p>
              <ul className="mt-2 grid gap-1.5 text-small text-fg">
                {problems.slice(0, SHOW).map((p, i) => (
                  <li key={i} className="min-w-0 break-words">
                    {p.row !== null && <><span className="font-medium tnum">{t("line", { n: p.row })}:</span>{" "}</>}
                    {problemText(p.code, p.detail)}
                  </li>
                ))}
                {problems.length > SHOW && <li className="text-fg-3">{t("more", { n: problems.length - SHOW })}</li>}
              </ul>
            </div>
          )}

          <ul className="grid gap-1 text-sm" aria-label={t("summary")}>
            {plan.add.length > 0 && <li className="text-fg">{t("sum.add", { n: plan.add.length })}</li>}
            {plan.change.length > 0 && <li className="text-fg">{t("sum.change", { n: plan.change.length })}</li>}
            {removing > 0 && <li className="text-fg">{t("sum.remove", { n: removing })}</li>}
            {plan.unchanged > 0 && <li className="text-fg-2">{t("sum.same", { n: plan.unchanged })}</li>}
          </ul>
          {total === 0 && problems.length === 0 && <p className="text-small text-fg-2">{t("nothing")}</p>}

          {plan.missing.length > 0 && (
            <div className="grid gap-1">
              <label className="flex items-start gap-2 text-sm text-fg">
                <Checkbox className="mt-0.5" checked={remove} onCheckedChange={(v) => setRemove(v === true)} />
                <span>{t("removeMissing", { n: plan.missing.length })}</span>
              </label>
              {!remove && <p className="pl-6 text-xs text-fg-3">{t("keepNote")}</p>}
            </div>
          )}

          {(plan.add.length > 0 || plan.change.length > 0 || removing > 0) && (
            <details className="group rounded-lg border border-line">
              <summary className="cursor-pointer px-3 py-2 text-small font-medium text-fg-2 hover:text-fg">{t("details")}</summary>
              <div className="grid max-h-72 gap-3 overflow-y-auto border-t border-line px-3 py-2.5 text-small">
                {plan.add.length > 0 && (
                  <Group title={t("listAdd")} more={plan.add.length - SHOW}>
                    {plan.add.slice(0, SHOW).map((a) => (
                      <li key={a.id}><span className="font-mono text-fg">{a.id}</span> · {t("floorN", { n: a.floor })} · {beds(a.beds)} · {bath(a.bath)}{a.tags.length ? ` · ${a.tags.join(", ")}` : ""}{a.rent !== null ? ` · ${rent(a.rent)}` : ""}</li>
                    ))}
                  </Group>
                )}
                {plan.change.length > 0 && (
                  <Group title={t("listChange")} more={plan.change.length - SHOW}>
                    {plan.change.slice(0, SHOW).map((c) => (
                      <li key={c.id}>
                        <span className="font-mono text-fg">{c.id}</span>:{" "}
                        {[
                          c.beds && t("ch.beds", { from: c.beds[0], to: c.beds[1] }),
                          c.floor && t("ch.floor", { from: c.floor[0], to: c.floor[1] }),
                          c.bath && t("ch.bath", { from: bath(c.bath[0]), to: bath(c.bath[1]) }),
                          c.tags && t("ch.tags", { from: tags(c.tags[0]), to: tags(c.tags[1]) }),
                          c.rent && t("ch.rent", { from: rent(c.rent[0]), to: rent(c.rent[1]) }),
                        ].filter(Boolean).join("; ")}
                      </li>
                    ))}
                  </Group>
                )}
                {removing > 0 && (
                  <Group title={t("listRemove")} more={plan.missing.length - SHOW}>
                    {plan.missing.slice(0, SHOW).map((m) => <li key={m.id} className="font-mono">{m.id}</li>)}
                  </Group>
                )}
              </div>
            </details>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={close}>{t("cancel")}</Button>
          <Button type="button" variant="primary" loading={busy} disabled={problems.length > 0 || total === 0} onClick={apply}>{t("apply", { n: total })}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Group({ title, more, children }: { title: string; more: number; children: React.ReactNode }) {
  const t = useTranslations("settings.setup.rooms.file");
  return (
    <div>
      <p className="text-xs font-medium tracking-wide text-fg-3 uppercase">{title}</p>
      <ul className="mt-1 grid gap-0.5 text-fg-2">
        {children}
        {more > 0 && <li className="text-fg-3">{t("more", { n: more })}</li>}
      </ul>
    </div>
  );
}
