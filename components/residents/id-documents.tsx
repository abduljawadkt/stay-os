"use client";

// A resident's ID documents (Aadhaar, passport, driving licence…) in place of KYC and police verification. Staff add a
// photo or PDF, open it, or remove it; the file itself is fetched only to be opened (lib/documents.ts, migration 023).
// Sample hostels also show their made-up resident's sample Aadhaar, which isn't a stored file.
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Download, ExternalLink, Eye, FileText, Image as ImageIcon, Plus, Trash2, X } from "lucide-react";
import { Card, CardHeader } from "@/components/common/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useSession, useIsSample } from "@/lib/session";
import { useFormat } from "@/lib/hooks";
import { DOC_KINDS, DocFileError, addDocument, deleteDocument, documentFile, listDocuments, type IdDocKind, type IdDocument } from "@/lib/documents";
import type { Resident } from "@/data";
import { cn } from "@/lib/utils";

const SELECT = "h-11 w-full rounded-md border border-input bg-surface px-2.5 text-base md:h-9 md:text-sm focus-visible:border-brand focus-visible:ring-3 focus-visible:ring-brand/20 focus-visible:outline-none disabled:opacity-60";
const ACCEPT = "image/*,application/pdf,.pdf";
const kb = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);

/** A file problem in words the owner understands. */
export function useDocError() {
  const t = useTranslations("idDocs");
  return (e: unknown) => (e instanceof DocFileError ? t(e.reason === "big" ? "errBig" : "errType") : e instanceof Error ? e.message : String(e));
}

/** The resident's page: every ID document on file, and adding another. */
export function IdDocuments({ resident: r, onSample }: { resident: Resident; onSample?: () => void }) {
  const t = useTranslations("idDocs");
  const f = useFormat();
  const orgId = useSession((s) => s.org?.id);
  const shared = useSession((s) => s.org?.is_demo ?? false);
  const sample = useIsSample();
  const errText = useDocError();
  const [docs, setDocs] = useState<IdDocument[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [kind, setKind] = useState<IdDocKind>("aadhaar");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<IdDocument | null>(null);
  const [remove, setRemove] = useState<IdDocument | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function load() {
    if (!orgId) return;
    try {
      setDocs(await listDocuments(orgId, r.id));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  useEffect(() => {
    setDocs(null);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, r.id]);

  async function add(file: File | undefined) {
    if (input.current) input.current.value = "";
    if (!file || !orgId) return;
    setBusy(true);
    try {
      await addDocument(orgId, r.id, kind, file);
      toast(t("added", { kind: t(`kind.${kind}`) }));
      await load();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  }
  async function confirmRemove() {
    const d = remove;
    setRemove(null);
    if (!d || !orgId) return;
    try {
      await deleteDocument(orgId, d.id);
      toast(t("removed", { kind: t(`kind.${d.kind}`) }));
      await load();
    } catch (e) {
      toast.error(errText(e));
    }
  }

  const sampleAadhaar = sample && r.kyc?.status === "verified" && onSample;
  const empty = docs !== null && docs.length === 0 && !sampleAadhaar;
  return (
    <Card>
      <CardHeader title={t("title")} meta={t("meta")} />
      <div className="space-y-4 px-5 pb-5">
        {docs === null && !failed && <p className="text-small text-fg-3">{t("loading")}</p>}
        {failed && <p className="text-small text-danger-fg" role="alert">{t("loadFailed")}</p>}
        {empty && <p className="rounded-md border border-dashed border-warning/50 bg-warning-tint/40 px-4 py-3 text-small text-warning-fg">{t("none")}</p>}
        {(sampleAadhaar || (docs && docs.length > 0)) && (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {sampleAadhaar && (
              <li className="flex items-center gap-3 px-3 py-2.5">
                <span className="grid size-9 shrink-0 place-items-center rounded-md bg-surface-2 text-fg-2"><ImageIcon className="size-4" aria-hidden /></span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-fg">{t("kind.aadhaar")}</p>
                  <p className="truncate text-xs text-fg-3">{t("sample")}</p>
                </div>
                <Button variant="quiet" size="sm" onClick={onSample}><Eye /> {t("view")}</Button>
              </li>
            )}
            {docs?.map((d) => (
              <li key={d.id} className="flex items-center gap-3 px-3 py-2.5">
                <span className="grid size-9 shrink-0 place-items-center rounded-md bg-surface-2 text-fg-2">
                  {d.mime === "application/pdf" ? <FileText className="size-4" aria-hidden /> : <ImageIcon className="size-4" aria-hidden />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-fg">{t(`kind.${d.kind}`)}</p>
                  <p className="truncate text-xs text-fg-3">{d.fileName} · {kb(d.size)} · {f.date(d.uploadedAt.slice(0, 10))}</p>
                </div>
                <Button variant="quiet" size="sm" onClick={() => setOpen(d)}><Eye /> {t("view")}</Button>
                <Button variant="quiet" size="icon" aria-label={t("remove", { kind: t(`kind.${d.kind}`) })} onClick={() => setRemove(d)}><Trash2 /></Button>
              </li>
            ))}
          </ul>
        )}

        <div className="grid gap-2 rounded-lg bg-surface-2/60 p-4 sm:grid-cols-[12rem_auto] sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor={`doc-kind-${r.id}`}>{t("kindLabel")}</Label>
            <select id={`doc-kind-${r.id}`} className={SELECT} value={kind} disabled={shared || busy} onChange={(e) => setKind(e.target.value as IdDocKind)}>
              {DOC_KINDS.map((k) => <option key={k} value={k}>{t(`kind.${k}`)}</option>)}
            </select>
          </div>
          <Button type="button" variant="primary" className="justify-self-start" loading={busy} disabled={shared || !orgId} onClick={() => input.current?.click()}>
            <Plus /> {t("add")}
          </Button>
          <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => add(e.target.files?.[0])} />
          <p className="text-xs text-fg-3 sm:col-span-2">{shared ? t("demoNote") : t("hint")}</p>
        </div>
      </div>

      {open && orgId && <DocumentPreview orgId={orgId} doc={open} onClose={() => setOpen(null)} />}
      <AlertDialog open={!!remove} onOpenChange={(o) => !o && setRemove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("removeTitle", { kind: remove ? t(`kind.${remove.kind}`) : "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t("removeBody", { file: remove?.fileName ?? "" })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirmRemove}>{t("removeConfirm")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

/** Opens one document: a photo inline, a PDF in the browser's viewer; both can be downloaded. */
function DocumentPreview({ orgId, doc, onClose }: { orgId: string; doc: IdDocument; onClose: () => void }) {
  const t = useTranslations("idDocs");
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let made: string | null = null;
    documentFile(orgId, doc.id)
      .then((d) => {
        // a blob: URL opens PDFs in every browser's own viewer, where a data: URL may be refused
        const bytes = Uint8Array.from(atob(d.data.split(",")[1] ?? ""), (c) => c.charCodeAt(0));
        made = URL.createObjectURL(new Blob([bytes], { type: d.mime }));
        setUrl(made);
      })
      .catch(() => setFailed(true));
    return () => { if (made) URL.revokeObjectURL(made); };
  }, [orgId, doc.id]);
  const pdf = doc.mime === "application/pdf";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[760px]">
        <DialogHeader>
          <DialogTitle>{t(`kind.${doc.kind}`)}</DialogTitle>
          <DialogDescription className="truncate">{doc.fileName}</DialogDescription>
        </DialogHeader>
        <div className={cn("grid min-h-48 place-items-center overflow-hidden rounded-lg border border-line bg-surface-2", pdf && "sm:h-[65dvh]")}>
          {failed ? <p className="text-small text-danger-fg">{t("loadFailed")}</p>
            : !url ? <p className="text-small text-fg-3">{t("loading")}</p>
            : pdf ? (
              <>
                {/* phones (Chrome on Android shows no PDF inside a page) open it in their own viewer instead */}
                <iframe title={doc.fileName} src={url} className="hidden size-full sm:block" />
                <div className="flex flex-col items-center gap-3 p-6 text-center sm:hidden">
                  <FileText className="size-8 text-fg-3" aria-hidden />
                  <p className="text-small text-fg-2">{t("pdfHint")}</p>
                </div>
              </>
            )
            : <img src={url} alt={t(`kind.${doc.kind}`)} className="max-h-[65dvh] w-full object-contain" />}
        </div>
        {url && (
          <div className="flex flex-wrap justify-end gap-2">
            {pdf && <Button variant="primary" asChild><a href={url} target="_blank" rel="noopener noreferrer"><ExternalLink /> {t("openPdf")}</a></Button>}
            <Button variant="secondary" asChild><a href={url} download={doc.fileName}><Download /> {t("download")}</a></Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Files chosen at check-in, sent once the resident exists. */
export interface PendingDoc { kind: IdDocKind; file: File }

/** Choosing ID documents at check-in. Nothing is sent until the resident is checked in. */
export function DocPicker({ value, onChange, sampleNote }: { value: PendingDoc[]; onChange: (v: PendingDoc[]) => void; sampleNote?: boolean }) {
  const t = useTranslations("idDocs");
  const shared = useSession((s) => s.org?.is_demo ?? false);
  const [kind, setKind] = useState<IdDocKind>("aadhaar");
  const input = useRef<HTMLInputElement>(null);
  const pick = (file: File | undefined) => {
    if (input.current) input.current.value = "";
    if (!file) return;
    if (file.type === "application/pdf" && file.size > 1_500_000) return toast.error(t("errBig"));
    if (!file.type.startsWith("image/") && file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) return toast.error(t("errType"));
    onChange([...value, { kind, file }]);
  };
  return (
    <div className="space-y-3">
      {(sampleNote || value.length > 0) && (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {sampleNote && (
            <li className="flex items-center gap-3 px-3 py-2.5">
              <span className="grid size-9 shrink-0 place-items-center rounded-md bg-success-tint text-success-fg"><ImageIcon className="size-4" aria-hidden /></span>
              <div className="min-w-0 flex-1"><p className="text-sm font-medium text-fg">{t("kind.aadhaar")}</p><p className="text-xs text-fg-3">{t("sample")}</p></div>
            </li>
          )}
          {value.map((d, i) => (
            <li key={i} className="flex items-center gap-3 px-3 py-2.5">
              <span className="grid size-9 shrink-0 place-items-center rounded-md bg-surface-2 text-fg-2">
                {d.file.type === "application/pdf" ? <FileText className="size-4" aria-hidden /> : <ImageIcon className="size-4" aria-hidden />}
              </span>
              <div className="min-w-0 flex-1"><p className="text-sm font-medium text-fg">{t(`kind.${d.kind}`)}</p><p className="truncate text-xs text-fg-3">{d.file.name} · {kb(d.file.size)}</p></div>
              <Button variant="quiet" size="icon" aria-label={t("unpick", { file: d.file.name })} onClick={() => onChange(value.filter((_, j) => j !== i))}><X /></Button>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-2 sm:grid-cols-[12rem_auto] sm:items-end">
        <div className="space-y-1.5">
          <Label htmlFor="ci-doc-kind">{t("kindLabel")}</Label>
          <select id="ci-doc-kind" className={SELECT} value={kind} disabled={shared} onChange={(e) => setKind(e.target.value as IdDocKind)}>
            {DOC_KINDS.map((k) => <option key={k} value={k}>{t(`kind.${k}`)}</option>)}
          </select>
        </div>
        <Button type="button" variant="secondary" className="justify-self-start" disabled={shared} onClick={() => input.current?.click()} data-tour="doc-add">
          <Plus /> {t("choose")}
        </Button>
        <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => pick(e.target.files?.[0])} />
      </div>
      <p className="text-xs text-fg-3">{shared ? t("demoNote") : t("hint")}</p>
    </div>
  );
}
