"use client";

// Residents → Bulk update: everyone at once from a spreadsheet. Staff download the residents as a CSV file, change details
// or add new people (lines without an ID) in Excel or Google Sheets, upload it, see every change it would make, and apply
// them together. The database checks each line and makes all the changes or none (lib/residents-csv.ts, migration 022).
import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertTriangle, Download, FileSpreadsheet, Upload } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useDemo } from "@/lib/store";
import { useSession } from "@/lib/session";
import { errorText } from "@/lib/neon";
import { downloadCsv } from "@/lib/export";
import { todayISO } from "@/lib/clock";
import { MAX_RESIDENTS_IN_FILE, readResidentsFile, residentsCsvRows, type ResidentLine } from "@/lib/residents-csv";
import type { FileProblem } from "@/lib/rooms-csv";
import { applyResidentsFile, checkResidentsFile, type ResidentsFilePlan } from "@/lib/setup";
import { hostel } from "@/data";

const PROBLEMS = [
  "line", "unknown_id", "checked_out", "name", "gender", "phone", "phone_exists", "phone_twice", "bed", "bed_maintenance", "bed_reserved", "bed_taken",
  "bed_twice", "gender_block", "check_in", "future", "dob", "blood", "occupation", "relation", "parent_phone", "mess", "deposit", "twice",
];
const FIELDS = ["name", "gender", "phone", "bed", "check_in", "dob", "blood", "hometown", "occupation", "institution", "parent", "mess", "deposit"];
const SHOW = 60;

interface Picked { key: number; name: string; lines: ResidentLine[]; plan: ResidentsFilePlan }

export function ResidentsBulk() {
  const t = useTranslations("residents.bulk");
  const orgId = useSession((s) => s.org?.id);
  const shared = useSession((s) => s.org?.is_demo ?? false);
  const residents = useDemo((s) => s.residents);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [reading, setReading] = useState(false);
  const [picked, setPicked] = useState<Picked | null>(null);

  const fileProblem = (p: FileProblem) =>
    p.kind === "columns" ? t("bad.columns", { cols: p.missing.join(", ") }) : p.kind === "many" ? t("bad.many", { n: p.n, max: MAX_RESIDENTS_IN_FILE }) : t(`bad.${p.kind}`);

  function download() {
    const name = hostel.name.replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "") || "hostel";
    downloadCsv(`${name}_residents_${todayISO()}.csv`, residentsCsvRows(residents));
  }

  async function pick(file: File | undefined) {
    if (input.current) input.current.value = ""; // so the same file can be picked again once it is fixed
    if (!file || !orgId) return;
    setReading(true);
    try {
      const read = await readResidentsFile(file);
      if ("problem" in read) {
        toast.error(fileProblem(read.problem));
        return;
      }
      const plan = await checkResidentsFile(orgId, read.lines);
      setOpen(false);
      setPicked({ key: Date.now(), name: file.name, lines: read.lines, plan });
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setReading(false);
    }
  }

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}><FileSpreadsheet /> {t("button")}</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-[560px]">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("body")}</DialogDescription>
          </DialogHeader>
          <ol className="grid gap-4 text-sm text-fg">
            <li className="grid gap-2">
              <span><span className="mr-1.5 font-semibold tnum">1.</span>{t("step1")}</span>
              <Button type="button" variant="secondary" className="justify-self-start" onClick={download}><Download /> {t("download")}</Button>
            </li>
            <li><span className="mr-1.5 font-semibold tnum">2.</span>{t("step2")}</li>
            <li className="grid gap-2">
              <span><span className="mr-1.5 font-semibold tnum">3.</span>{t("step3")}</span>
              <Button type="button" variant="primary" className="justify-self-start" loading={reading} disabled={shared || !orgId} onClick={() => input.current?.click()}>
                <Upload /> {t("upload")}
              </Button>
              <input ref={input} type="file" accept=".csv,text/csv,.txt,text/plain" hidden onChange={(e) => pick(e.target.files?.[0])} />
            </li>
          </ol>
          {shared && <p className="rounded-md bg-surface-2 px-3 py-2 text-small text-fg-2">{t("demoNote")}</p>}
          <div className="grid gap-1.5 text-xs text-fg-3">
            <p>{t("columns")}</p>
            <p>{t("newNote")}</p>
            <p>{t("keepNote")}</p>
          </div>
        </DialogContent>
      </Dialog>
      {picked && <Review key={picked.key} picked={picked} onClose={() => setPicked(null)} />}
    </>
  );
}

function Review({ picked, onClose }: { picked: Picked; onClose: () => void }) {
  const t = useTranslations("residents.bulk");
  const orgId = useSession((s) => s.org?.id)!;
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const { plan } = picked;
  const total = plan.add.length + plan.change.length;
  const problemText = (code: string, detail?: string) => t(`problem.${PROBLEMS.includes(code) ? code : "other"}`, { detail: detail ?? "" });
  const show = (field: string, v: unknown): string => {
    if (v === null || v === undefined || v === "") return t("value.empty");
    if (field === "mess") return v ? t("value.yes") : t("value.no");
    if (field === "occupation") return v === "professional" ? t("value.professional") : t("value.student");
    if (field === "parent" && typeof v === "object") {
      const p = v as { name?: string; relation?: string; phone?: string };
      return [p.name, p.relation, p.phone].filter(Boolean).join(", ") || t("value.empty");
    }
    return String(v);
  };

  function close() {
    setOpen(false);
    setTimeout(onClose, 200);
  }
  async function apply() {
    setBusy(true);
    try {
      const done = await applyResidentsFile(orgId, picked.lines);
      toast(t("applied", { added: done.added ?? 0, changed: done.changed ?? 0 }));
      close();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-[600px]">
        <DialogHeader>
          <DialogTitle>{t("reviewTitle")}</DialogTitle>
          <DialogDescription>{t("reviewBody", { file: picked.name })}</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          {plan.problems.length > 0 && (
            <div role="alert" className="rounded-lg border border-danger/30 bg-danger-tint p-3">
              <p className="flex items-center gap-2 text-sm font-medium text-danger-fg">
                <AlertTriangle className="size-4 shrink-0" aria-hidden /> {t("problemsTitle", { n: plan.problems.length })}
              </p>
              <ul className="mt-2 grid gap-1.5 text-small text-fg">
                {plan.problems.slice(0, SHOW).map((p, i) => (
                  <li key={i} className="min-w-0 break-words">
                    {p.row !== null && <><span className="font-medium tnum">{t("line", { n: p.row })}:</span>{" "}</>}
                    {problemText(p.code, p.detail)}
                  </li>
                ))}
                {plan.problems.length > SHOW && <li className="text-fg-3">{t("more", { n: plan.problems.length - SHOW })}</li>}
              </ul>
            </div>
          )}
          <ul className="grid gap-1 text-sm" aria-label={t("summary")}>
            {plan.add.length > 0 && <li className="text-fg">{t("sum.add", { n: plan.add.length })}</li>}
            {plan.change.length > 0 && <li className="text-fg">{t("sum.change", { n: plan.change.length })}</li>}
            {plan.unchanged > 0 && <li className="text-fg-2">{t("sum.same", { n: plan.unchanged })}</li>}
          </ul>
          {total === 0 && plan.problems.length === 0 && <p className="text-small text-fg-2">{t("nothing")}</p>}
          {plan.add.length > 0 && <p className="text-xs text-fg-3">{t("newNote")}</p>}
          {total > 0 && (
            <details className="rounded-lg border border-line">
              <summary className="cursor-pointer px-3 py-2 text-small font-medium text-fg-2 hover:text-fg">{t("details")}</summary>
              <div className="grid max-h-72 gap-3 overflow-y-auto border-t border-line px-3 py-2.5 text-small">
                {plan.add.length > 0 && (
                  <div>
                    <p className="text-xs font-medium tracking-wide text-fg-3 uppercase">{t("listAdd")}</p>
                    <ul className="mt-1 grid gap-0.5 text-fg-2">
                      {plan.add.slice(0, SHOW).map((a) => (
                        <li key={a.row}><span className="text-fg">{a.name}</span> · <span className="font-mono">{a.bed}</span> · {a.phone}</li>
                      ))}
                      {plan.add.length > SHOW && <li className="text-fg-3">{t("more", { n: plan.add.length - SHOW })}</li>}
                    </ul>
                  </div>
                )}
                {plan.change.length > 0 && (
                  <div>
                    <p className="text-xs font-medium tracking-wide text-fg-3 uppercase">{t("listChange")}</p>
                    <ul className="mt-1 grid gap-0.5 text-fg-2">
                      {plan.change.slice(0, SHOW).map((c) => (
                        <li key={c.row} className="min-w-0 break-words">
                          <span className="text-fg">{c.name}</span> <span className="font-mono text-xs">{c.id}</span>:{" "}
                          {FIELDS.filter((f) => c.changes[f]).map((f) => `${t(`field.${f}`)} ${show(f, c.changes[f][0])} → ${show(f, c.changes[f][1])}`).join("; ")}
                        </li>
                      ))}
                      {plan.change.length > SHOW && <li className="text-fg-3">{t("more", { n: plan.change.length - SHOW })}</li>}
                    </ul>
                  </div>
                )}
              </div>
            </details>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={close}>{t("cancel")}</Button>
          <Button type="button" variant="primary" loading={busy} disabled={plan.problems.length > 0 || total === 0} onClick={apply}>{t("apply", { n: total })}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
