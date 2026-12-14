"use client";

// StayOS admin tools on /admin (db/migrations/027): find a hostel, download the list, see when each hostel was last
// used and what it has paid, record a payment when approving, and read what admins did.
import { useState } from "react";
import { ChevronDown, Download, History, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { neon, errorText } from "@/lib/neon";
import { fmtRelative, inr } from "@/lib/format";
import { cn } from "@/lib/utils";

/** What public.admin_hostels() adds to each hostel for these tools. */
export interface HostelUsageFields {
  last_seen: string | null;
  last_activity: string | null;
  last_payment: { amount: number; reference: string | null; at: string } | null;
  paid_total: number;
}

/** The hostel fields these tools read (a subset of what /admin shows). */
interface HostelRow extends Partial<HostelUsageFields> {
  id: string; name: string; city: string; phone: string; owner_name: string; owner_phone: string; owner_email: string | null;
  plan: string; billing_cycle: string | null; subscription_status: string; trial_ends_at: string | null; current_period_end: string | null;
  approval_requested_at: string | null; created_at: string; active: boolean; sample: boolean; members: number; residents: number; beds: number;
}

export interface AdminAction {
  id: number; at: string; admin_email: string; org_id: string | null; org_name: string | null;
  action: "approve" | "extend_trial" | "suspend" | "add_admin" | "remove_admin";
  months: number | null; days: number | null; amount: number | null; reference: string | null; note: string | null; target_email: string | null;
}

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "");
const ago = (iso: string | null | undefined) => (iso ? fmtRelative(iso, Date.now()) : "never");

/** Does the hostel match what was typed: its name, city, owner, email or phone (spaces in phone numbers ignored). */
export function matchesQuery(h: HostelRow, query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const digits = q.replace(/[\s+-]/g, "");
  const text = [h.name, h.city, h.owner_name, h.owner_email ?? ""].join(" ").toLowerCase();
  const phones = [h.owner_phone, h.phone].join(" ").replace(/[\s+-]/g, "");
  return text.includes(q) || (/^\d{3,}$/.test(digits) && phones.includes(digits));
}

/** Where the hostel stands, in words, for the download. */
function statusText(h: HostelRow) {
  if (!h.active) return h.subscription_status === "canceled" ? "Suspended" : h.subscription_status === "trialing" ? "Trial ended" : "Plan ended";
  return h.subscription_status === "trialing" ? "On trial" : "Approved";
}

/** One CSV cell: quoted, and never read as a formula by a spreadsheet. */
function cell(v: unknown) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** Download every hostel as a spreadsheet (CSV), whatever the search or tab shows. */
export function downloadHostels(hostels: HostelRow[]) {
  const head = ["Hostel", "City", "Owner", "Owner email", "Phone", "Status", "Plan", "Billing", "Trial ends", "Approved until", "Approval asked",
    "Residents", "Beds", "People", "Last seen", "Last activity", "Paid total (₹)", "Last payment (₹)", "Last payment reference", "Last payment on", "Sample data", "Since"];
  const iso = (v: string | null | undefined) => (v ? v.slice(0, 10) : "");
  const rows = hostels.map((h) => [h.name, h.city, h.owner_name, h.owner_email, h.owner_phone || h.phone, statusText(h), h.plan, h.billing_cycle,
    iso(h.trial_ends_at), iso(h.current_period_end), iso(h.approval_requested_at), h.residents, h.beds, h.members, iso(h.last_seen), iso(h.last_activity),
    h.paid_total ?? 0, h.last_payment?.amount ?? "", h.last_payment?.reference ?? "", iso(h.last_payment?.at), h.sample ? "yes" : "no", iso(h.created_at)]);
  const csv = [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["﻿", csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `stayos-hostels-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Search box and the download, above the hostel list. */
export function HostelToolbar({ query, onQuery, hostels }: { query: string; onQuery: (q: string) => void; hostels: HostelRow[] | null }) {
  return (
    <div className="mt-4 flex items-center gap-2">
      <div className="relative min-w-0 flex-1">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-fg-3" aria-hidden />
        <Input type="search" value={query} onChange={(e) => onQuery(e.target.value)} placeholder="Search hostel, city, owner, email or phone"
          aria-label="Search hostels" className="pl-8" />
      </div>
      <Button variant="secondary" disabled={!hostels?.length} onClick={() => hostels && downloadHostels(hostels)} aria-label="Download all hostels as a spreadsheet">
        <Download /> <span className="hidden sm:inline">Download CSV</span>
      </Button>
    </div>
  );
}

/** When the hostel was last used, and what it has paid, on its card. */
export function HostelUsage({ h }: { h: HostelRow }) {
  const quiet = h.active && h.last_seen !== undefined && (!h.last_seen || Date.now() - new Date(h.last_seen).getTime() > 7 * 86400000);
  return (
    <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-small text-fg-3">
      <span className={cn(quiet && "font-medium text-warning-fg")}>Last signed in {ago(h.last_seen)}</span>
      <span>Last activity {ago(h.last_activity)}</span>
      {h.last_payment ? (
        <span>
          Paid {inr(h.last_payment.amount)} on {day(h.last_payment.at)}{h.last_payment.reference ? ` (${h.last_payment.reference})` : ""}
          {(h.paid_total ?? 0) > h.last_payment.amount ? ` · ${inr(h.paid_total ?? 0)} in all` : ""}
        </span>
      ) : (
        <span>No payment recorded</span>
      )}
    </p>
  );
}

/** Amount paid and its reference, entered with an approval. */
export function PaymentFields({ id, amount, onAmount, reference, onReference }: {
  id: string; amount: string; onAmount: (v: string) => void; reference: string; onReference: (v: string) => void;
}) {
  return (
    <>
      <label className="sr-only" htmlFor={`amt-${id}`}>Amount paid in rupees</label>
      <Input id={`amt-${id}`} inputMode="numeric" placeholder="Paid ₹" value={amount} onChange={(e) => onAmount(e.target.value.replace(/[^\d]/g, "").slice(0, 8))}
        className="h-10 w-28 md:h-9" />
      <label className="sr-only" htmlFor={`ref-${id}`}>Payment reference</label>
      <Input id={`ref-${id}`} placeholder="UPI / bank ref" value={reference} onChange={(e) => onReference(e.target.value.slice(0, 120))}
        className="h-10 w-40 md:h-9" />
    </>
  );
}

/** One admin action, in words. */
export function actionText(a: AdminAction, withHostel = false) {
  const where = withHostel && a.org_name ? ` ${a.org_name}` : "";
  switch (a.action) {
    case "approve":
      return `Approved${where} for ${a.months} month${a.months === 1 ? "" : "s"}${a.amount !== null ? `, paid ${inr(a.amount)}` : ""}${a.reference ? ` (${a.reference})` : ""}`;
    case "extend_trial":
      return `Extended${where ? ` the trial of${where}` : " the trial"} by ${a.days} days`;
    case "suspend":
      return `Suspended${where}`;
    case "add_admin":
      return `Made ${a.target_email} an admin`;
    case "remove_admin":
      return `Removed ${a.target_email} as an admin`;
  }
}

/** What admins did, loaded when opened: for one hostel, or for everything when orgId is null. */
export function ActionHistory({ orgId, label = "History" }: { orgId: string | null; label?: string }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AdminAction[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (!next) return;
    setError(null);
    const { data, error: e } = await neon().rpc("admin_history", { p_org: orgId, p_limit: orgId ? 100 : 50 });
    if (e) setError(errorText(e));
    else setItems((data ?? []) as AdminAction[]);
  };

  return (
    <div className="mt-3">
      <button type="button" onClick={toggle} aria-expanded={open}
        className="inline-flex items-center gap-1.5 rounded-md text-sm font-medium text-fg-2 hover:text-fg focus-visible:ring-3 focus-visible:ring-brand/20 focus-visible:outline-none">
        <History className="size-4" aria-hidden /> {label}
        <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && (
        <div className="mt-2">
          {error ? (
            <p className="text-sm text-danger-fg" role="alert">{error}</p>
          ) : items === null ? (
            <p className="text-sm text-fg-3">Loading…</p>
          ) : items.length === 0 ? (
            <p className="text-sm text-fg-3">Nothing recorded yet.</p>
          ) : (
            <ol className="space-y-2 border-l border-line pl-3">
              {items.map((a) => (
                <li key={a.id} className="text-sm">
                  <p className="text-fg">{actionText(a, orgId === null)}</p>
                  <p className="text-small text-fg-3">{day(a.at)} · {a.admin_email}{a.note ? ` · ${a.note}` : ""}</p>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}
