"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Download, FileText, Minus, Plus, Printer } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/lib/hooks";
import { hostel, type Resident } from "@/data";
import { initials } from "@/lib/format";
import { roomById, curfewLabel } from "@/lib/selectors";
import { useIsSample } from "@/lib/session";
import { roomKindEn } from "@/lib/format";

export type DocKind = "aadhaar" | "agreement" | "id";

/** A PDF-viewer look around an A4 page rendered in HTML. Download and print use the browser's print-to-PDF. */
export function DocumentViewer({ open, onOpenChange, resident, kind }: { open: boolean; onOpenChange: (o: boolean) => void; resident: Resident; kind: DocKind }) {
  const t = useTranslations("docs");
  const [zoom, setZoom] = useState(0.8);
  const file = `${t(`file.${kind}`)}_${resident.name.replace(/[^A-Za-z]+/g, "_")}.pdf`;
  const print = () => {
    document.title = file.replace(/\.pdf$/, "");
    window.print();
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(88vh,900px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[860px]" showCloseButton>
        <div className="flex items-center gap-3 border-b border-line px-4 py-2.5 pr-12">
          <FileText className="size-4 text-fg-3" aria-hidden />
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-sm font-medium tracking-normal">{file}</DialogTitle>
            <DialogDescription className="text-xs text-fg-3">{t("meta")}</DialogDescription>
          </div>
          <div className="hidden items-center gap-1 sm:flex">
            <Button variant="quiet" size="icon-sm" aria-label={t("zoomOut")} onClick={() => setZoom((z) => Math.max(0.5, z - 0.1))}><Minus /></Button>
            <span className="w-11 text-center text-xs text-fg-2 tnum">{Math.round(zoom * 100)}%</span>
            <Button variant="quiet" size="icon-sm" aria-label={t("zoomIn")} onClick={() => setZoom((z) => Math.min(1.3, z + 0.1))}><Plus /></Button>
          </div>
          <Button variant="quiet" size="sm" onClick={print}><Printer /> <span className="hidden sm:inline">{t("print")}</span></Button>
          <Button variant="primary" size="sm" onClick={print}><Download /> {t("download")}</Button>
        </div>
        <div className="scrollbar-thin flex-1 overflow-auto bg-surface-3 p-6">
          <div className="mx-auto origin-top" style={{ width: 794 * zoom }}>
            <div style={{ transform: `scale(${zoom})`, transformOrigin: "top left", width: 794 }}>
              <div className="print-area bg-white text-[#1a1a1a] shadow-lg" style={{ width: 794, minHeight: 1123, padding: 56, fontFamily: "var(--font-geist), var(--font-ml), sans-serif" }}>
                {kind === "aadhaar" && <AadhaarSummary r={resident} />}
                {kind === "agreement" && <Agreement r={resident} />}
                {kind === "id" && <IdCard r={resident} />}
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const fatherOf = (r: Resident) => (r.parent.relation === "Father" ? r.parent.name : `${r.parent.name} (${r.parent.relation.toLowerCase()})`);

function Field({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="border-b border-[#d9d6cf] py-2">
      <p className="text-[10px] tracking-wide text-[#6b6a64] uppercase">{label}</p>
      <p className={mono ? "font-mono text-[13px]" : "text-[13px]"}>{value || "—"}</p>
    </div>
  );
}

function AadhaarSummary({ r }: { r: Resident }) {
  const f = useFormat();
  return (
    <div>
      <p className="text-[11px] tracking-wide text-[#6b6a64] uppercase">Sample document · masked Aadhaar</p>
      <h2 className="mt-1 text-[20px] font-semibold">Aadhaar (masked)</h2>
      <div className="mt-6 flex gap-6 rounded-md border border-[#d9d6cf] p-5">
        <div className="grid h-[118px] w-[96px] place-items-center bg-[#f4f3f0] text-[26px] font-semibold text-[#3c3b37]">{initials(r.name)}</div>
        <div className="grid flex-1 grid-cols-2 gap-x-8">
          <Field label="Name" value={r.name} />
          <Field label="Date of birth" value={r.dob ? f.date(r.dob) : ""} />
          <Field label="Gender" value={r.gender === "F" ? "Female" : "Male"} />
          <Field label="Aadhaar" value={`XXXX XXXX ${r.kyc.aadhaarLast4}`} mono />
          <Field label="Address" value={`${r.hometown}, Kerala`} />
          <Field label="Added on" value={f.date(r.kyc.verifiedOn ?? r.checkInDate)} />
        </div>
      </div>
      <p className="mt-6 text-[12px] text-[#3c3b37]">A made-up resident&apos;s document in this sample hostel. In your own hostel, staff add a photo or PDF of each resident&apos;s ID, ideally a masked Aadhaar with only the last four digits showing.</p>
    </div>
  );
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

function Agreement({ r }: { r: Resident }) {
  const f = useFormat();
  // sample hostels show an e-signed copy and the demo's mess rebate; a real one prints a copy to sign
  const sample = useIsSample();
  const room = roomById[r.bedId.split("-").slice(0, 2).join("-")];
  return (
    <div className="text-[13px] leading-relaxed">
      <h2 className="text-center text-[18px] font-semibold">Residence agreement</h2>
      <p className="mt-6">This agreement is made on {f.date(r.checkInDate)} between <b>{hostel.name}</b>, {hostel.address} (&ldquo;the hostel&rdquo;), and <b>{r.name}</b> (&ldquo;the resident&rdquo;).</p>
      <ol className="mt-4 list-decimal space-y-2 pl-5">
        <li>The resident is allotted bed {r.bedId} in a {roomKindEn(room.capacity)} room at {f.inr(room.rent)} per month{r.messPlan ? `, with mess at ${f.inr(hostel.messFee)} per month` : ""}.</li>
        <li>Rent is due by the {ordinal(hostel.dueDay)} of every month. Invoices and UPI payment links are sent in the StayOS app.</li>
        <li>A refundable deposit of {f.inr(hostel.deposit)} is held and returned within 15 days of check-out, less any dues.</li>
        <li>Mess meals can be skipped in the app before the cut-off time.{sample ? " A rebate of ₹70 a day applies when away three or more days in a row." : ""}</li>
        <li>The gate closes at {curfewLabel(r.bedId.split("-")[0])}. Late entry needs a gate pass approved by the parent or guardian.</li>
        <li>Either side may end this agreement with 30 days&apos; notice.</li>
      </ol>
      <div className="mt-16 grid grid-cols-2 gap-16 text-[12px]">
        <div className="border-t border-[#1a1a1a] pt-1.5">For {hostel.name}</div>
        <div className="border-t border-[#1a1a1a] pt-1.5">{r.name}{sample ? ` · e-signed ${f.date(r.checkInDate)}` : ""}</div>
      </div>
    </div>
  );
}

function IdCard({ r }: { r: Resident }) {
  return (
    <div>
      <p className="text-[11px] tracking-wide text-[#6b6a64] uppercase">Uploaded by resident · photo of ID card</p>
      <div className="mt-6 w-[420px] overflow-hidden rounded-xl border border-[#d9d6cf]">
        <div className="bg-[#2f3b4c] px-5 py-3 text-[13px] font-semibold text-white">{r.institution.split(" · ")[1] ?? r.institution}</div>
        <div className="flex gap-4 p-5">
          <div className="grid h-[110px] w-[88px] place-items-center bg-[#f4f3f0] text-[24px] font-semibold text-[#3c3b37]">{initials(r.name)}</div>
          <div className="text-[13px]">
            <p className="text-[16px] font-semibold">{r.name}</p>
            <p className="mt-1 text-[#4a4944]">{r.institution.split(" · ")[0]}</p>
            <p className="mt-3 font-mono text-[12px]">ID {r.id.replace("R-", "24")}{r.kyc.aadhaarLast4}</p>
            <p className="text-[12px] text-[#4a4944]">Blood group {r.bloodGroup}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
