"use client";

// The StayOS admin list on /admin: who can open this page, adding someone by email, removing them
// (db/migrations/027: an admin can't remove themselves, so one always stays). Below it, what admins did lately.
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ShieldCheck, UserPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { neon, errorText } from "@/lib/neon";
import { ActionHistory } from "@/components/admin/admin-tools";

interface Admin { email: string; added_at: string; you: boolean; has_account: boolean; verified: boolean }

export function AdminsSection() {
  const [admins, setAdmins] = useState<Admin[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: e } = await neon().rpc("admin_list");
    if (e) setError(errorText(e));
    else setAdmins((data ?? []) as Admin[]);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const add = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!email.trim()) return;
    setBusy(true);
    const { data, error: e } = await neon().rpc("admin_add", { p_email: email });
    setBusy(false);
    if (e) return toast.error(errorText(e));
    setAdmins((data ?? []) as Admin[]);
    toast(`${email.trim().toLowerCase()} is now an admin. They sign up with that email to open this page.`);
    setEmail("");
  };

  const remove = async (who: string) => {
    setRemoving(null);
    const { data, error: e } = await neon().rpc("admin_remove", { p_email: who });
    if (e) return toast.error(errorText(e));
    setAdmins((data ?? []) as Admin[]);
    toast(`${who} is no longer an admin`);
  };

  return (
    <section className="mt-10" aria-labelledby="admins-title">
      <h2 id="admins-title" className="text-xl font-semibold tracking-[-0.01em] text-fg">Admins</h2>
      <p className="mt-1 text-sm text-fg-2">People who can open this page and approve hostels. Someone you add signs up with that email and verifies it.</p>

      <div className="mt-4 rounded-2xl border border-line bg-surface p-4 sm:p-5">
        {error ? (
          <p className="text-sm text-danger-fg" role="alert">{error}</p>
        ) : admins === null ? (
          <p className="text-sm text-fg-3">Loading admins…</p>
        ) : (
          <ul className="divide-y divide-line">
            {admins.map((a) => (
              <li key={a.email} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 first:pt-0">
                <ShieldCheck className="size-4 shrink-0 text-fg-3" aria-hidden />
                <span className="min-w-0 flex-1 truncate text-sm text-fg">{a.email}</span>
                {a.you && <Badge variant="brand">You</Badge>}
                {!a.has_account ? <Badge variant="warning">Not signed up yet</Badge> : !a.verified ? <Badge variant="warning">Email not verified</Badge> : null}
                {!a.you && (
                  <Button variant="quiet" size="sm" className="text-danger-fg" onClick={() => setRemoving(a.email)} aria-label={`Remove ${a.email} as an admin`}>
                    <X /> Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}

        <form onSubmit={add} className="mt-3 flex items-center gap-2 border-t border-line pt-3">
          <label className="sr-only" htmlFor="new-admin">Email of the new admin</label>
          <Input id="new-admin" type="email" inputMode="email" autoComplete="off" placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} className="h-10 md:h-9" />
          <Button type="submit" variant="secondary" loading={busy} disabled={busy || !email.trim()}><UserPlus /> Add admin</Button>
        </form>
      </div>

      <div className="mt-4 rounded-2xl border border-line bg-surface p-4 sm:p-5">
        <ActionHistory orgId={null} label="Recent admin actions" />
      </div>

      <AlertDialog open={removing !== null} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing} as an admin?</AlertDialogTitle>
            <AlertDialogDescription>They can no longer open this page or approve hostels. You can add them again later.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => removing && remove(removing)}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
