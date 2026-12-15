// Signs in as each demo account through Neon Auth and checks what row-level security lets it see and do.
//   npm run db:check
import dotenv from "dotenv";
dotenv.config({ path: ".env.local", quiet: true });
const AUTH = process.env.NEXT_PUBLIC_NEON_AUTH_URL, API = process.env.NEXT_PUBLIC_NEON_DATA_API_URL;
const DEMO = "00000000-0000-0000-0000-0000000000d0";
const ORIGIN = { origin: "http://localhost:3000" };

async function login(email) {
  let r;
  // Neon Auth limits sign-ins in a burst: when it says 429, wait as long as it asks (or 15 s) and try again
  for (let attempt = 0; ; attempt++) {
    r = await fetch(`${AUTH}/sign-in/email`, { method: "POST", headers: { ...ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ email, password: "stayos-demo-2026" }) });
    if (r.status !== 429 || attempt >= 8) break;
    const wait = Math.min(60, Number(r.headers.get("retry-after")) || 15);
    await new Promise((done) => setTimeout(done, wait * 1000));
  }
  if (!r.ok) throw new Error(`sign-in ${email}: ${r.status}`);
  const cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const jwt = (await fetch(`${AUTH}/get-session`, { headers: { ...ORIGIN, cookie } })).headers.get("set-auth-jwt");
  if (!jwt) throw new Error(`no token for ${email}`);
  emailOf.set(jwt, email);
  return jwt;
}
// Tokens are short-lived and a run that waits out sign-in limits can outlast one: an expired token is renewed once
const emailOf = new Map(), renewed = new Map();
async function api(jwt, path, init = {}) {
  jwt = renewed.get(jwt) ?? jwt;
  const send = (token) => fetch(`${API}/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", prefer: "return=minimal", ...(init.headers || {}) } });
  let r = await send(jwt);
  if (r.status === 401 && emailOf.has(jwt)) {
    const old = jwt;
    jwt = await login(emailOf.get(old));
    for (const [k, v] of renewed) if (v === old) renewed.set(k, jwt);
    renewed.set(old, jwt);
    r = await send(jwt);
  }
  const text = await r.text();
  return { status: r.status, data: text ? JSON.parse(text) : null };
}

const tables = ["beds", "residents", "invoices", "expenses", "staff", "complaints", "gate_events", "meal_optouts", "activity", "wa_threads"];
const rows = [];
let failures = 0;
const expect = (label, ok) => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${label}`); };

for (const [role, email] of [["owner", "owner@demo.stayos.space"], ["warden", "warden@demo.stayos.space"], ["resident", "anjali@demo.stayos.space"], ["parent", "parent@demo.stayos.space"]]) {
  const jwt = await login(email);
  const row = { role };
  for (const t of tables) {
    const r = await api(jwt, `${t}?select=id&org_id=eq.${DEMO}`);
    row[t] = r.status === 200 ? r.data.length : `ERR ${r.status}`;
  }
  rows.push(row);
  if (role === "resident" || role === "parent") {
    const exp = await api(jwt, "expenses", { method: "POST", body: JSON.stringify({ org_id: DEMO, id: "CHECK", date: "2026-11-27", category: "food", vendor: "x", amount: 1 }) });
    expect(`${role} cannot add expenses`, exp.status === 403);
    const cmp = await api(jwt, "complaints", { method: "POST", body: JSON.stringify({ org_id: DEMO, id: "CHECK", resident_id: "R-1001", room_id: "A-101", category: "other", title: "x", channel: "app", status: "new", created_at: "2026-11-27T10:00:00+05:30", sla_hours: 4 }) });
    expect(`${role} cannot file a complaint as another resident`, cmp.status === 403);
    const plan = await api(jwt, "rpc/checkout_plan", { method: "POST", body: JSON.stringify({ p_org: DEMO, p_plan: "scale", p_cycle: "monthly" }) });
    expect(`${role} cannot change the plan`, plan.status >= 400);
    expect(`${role} sees only own invoices`, row.invoices > 0 && row.invoices < 20);
    expect(`${role} sees no expenses or salaries`, row.expenses === 0 && row.staff === 0);
    // activity about their own resident only (db/migrations/009)
    const mine = await api(jwt, "activity?on_conflict=org_id,id", { method: "POST", headers: { prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ org_id: DEMO, id: `CHECK-${role}`, at: "2026-11-27T10:00:00+05:30", kind: "optout", data: { residentId: "R-1042", meals: ["lunch"] } }) });
    expect(`${role} can record activity about their own resident`, mine.status < 300);
    const other = await api(jwt, "activity", { method: "POST", body: JSON.stringify({ org_id: DEMO, id: `CHECK-${role}-other`, at: "2026-11-27T10:00:00+05:30", kind: "optout", data: { residentId: "R-1001", meals: ["lunch"] } }) });
    expect(`${role} cannot record activity about another resident`, other.status === 403);
    // where each meal is had (db/migrations/015)
    if (role === "resident") {
      const row = (meal_at) => ({ org_id: DEMO, id: "CHECK-MP", resident_id: "R-1042", date: "2026-12-20", meals: [], reason: "", source: "app", meal_at });
      const save = (body) => api(jwt, "meal_optouts?on_conflict=org_id,id", { method: "POST", headers: { prefer: "resolution=merge-duplicates,return=representation" }, body: JSON.stringify(body) });
      const ok = await save(row({ breakfast: "institute", lunch: "block:B", dinner: "hostel" }));
      expect("resident can choose where each meal is had", ok.status < 300 && ok.data?.[0]?.meal_at?.lunch === "block:B");
      expect("lunch at a block counts as lunch at the hostel for older apps", ok.data?.[0]?.lunch_at === "hostel");
      const bad = await save(row({ dinner: "kitchen" }));
      expect("a made-up meal place is refused", bad.status >= 400);
      const old = await save({ ...row({}), lunch_at: "institute" });
      expect("an older app setting lunch keeps both in step", old.status < 300 && old.data?.[0]?.lunch_at === "institute" && !old.data?.[0]?.meal_at?.lunch);
      // residents can't delete; the office can
      await api(await login("owner@demo.stayos.space"), `meal_optouts?org_id=eq.${DEMO}&id=eq.CHECK-MP`, { method: "DELETE" });
    }
  } else {
    expect(`${role} sees the whole hostel`, row.residents > 300 && row.invoices > 1000);
    // expenses are the owner's (db/migrations/008)
    if (role === "warden") {
      expect("warden sees no expenses", row.expenses === 0);
      const exp = await api(jwt, "expenses", { method: "POST", body: JSON.stringify({ org_id: DEMO, id: "CHECK", date: "2026-11-27", category: "food", vendor: "x", amount: 1 }) });
      expect("warden cannot add expenses", exp.status === 403);
    } else expect("owner sees the expenses", row.expenses > 100);
    // staff pay is the owner's too (db/migrations/014): wardens see staff and attendance, never salary or advance
    const pay = await api(jwt, `staff_pay?select=salary&org_id=eq.${DEMO}`);
    const staffRows = await api(jwt, `staff?select=id,salary,advance,attendance&org_id=eq.${DEMO}`);
    const snap = await api(jwt, "rpc/org_snapshot", { method: "POST", body: JSON.stringify({ p_org: DEMO }) });
    const snapPaid = (snap.data?.staff ?? []).filter((x) => x.salary > 0 || x.advance > 0).length;
    // live updates (public.changes_since) since this moment: the staff row saved below comes back through them
    const changes = { method: "POST", body: JSON.stringify({ p_org: DEMO, p_since: new Date().toISOString() }) };
    const since = (await api(jwt, "rpc/changes_since", changes)).data?.now;
    const liveStaff = async () => (await api(jwt, "rpc/changes_since", { method: "POST", body: JSON.stringify({ p_org: DEMO, p_since: since }) })).data?.staff ?? [];
    expect(`${role}: the staff table itself holds no pay`, staffRows.data?.length > 0 && staffRows.data.every((x) => x.salary === 0 && x.advance === 0));
    if (role === "warden") {
      expect("warden can't read staff pay", pay.status === 200 && pay.data.length === 0);
      expect("warden's hostel data has no salaries", snapPaid === 0 && snap.data?.staff?.length > 0);
      // the app saves the whole staff row when a warden marks attendance; the pay in it must be ignored
      const s0 = staffRows.data[0];
      const owner = await login("owner@demo.stayos.space");
      const before = (await api(owner, `staff_pay?select=salary,advance&org_id=eq.${DEMO}&staff_id=eq.${s0.id}`)).data?.[0];
      const up = await api(jwt, "staff?on_conflict=org_id,id", { method: "POST", headers: { prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ ...(await api(jwt, `staff?select=*&org_id=eq.${DEMO}&id=eq.${s0.id}`)).data[0], salary: 1, advance: 999 }) });
      const after = (await api(owner, `staff_pay?select=salary,advance&org_id=eq.${DEMO}&staff_id=eq.${s0.id}`)).data?.[0];
      const kept = up.status < 300 && before && after && after.salary === before.salary && after.advance === before.advance;
      expect("a warden saving a staff row can't change pay", kept);
      if (!kept) console.log("     ", up.status, JSON.stringify(up.data)?.slice(0, 200), JSON.stringify(before), JSON.stringify(after));
      const live = await liveStaff();
      expect("warden's live updates carry no salaries", live.some((x) => x.id === s0.id) && live.every((x) => x.salary === 0 && x.advance === 0));
    } else {
      expect("owner reads staff pay", pay.status === 200 && pay.data.length > 0 && pay.data.every((x) => x.salary > 0));
      expect("owner's hostel data has the salaries", snapPaid === snap.data?.staff?.length && snapPaid > 0);
      const s0 = staffRows.data[0];
      const full = (await api(jwt, `staff?select=*&org_id=eq.${DEMO}&id=eq.${s0.id}`)).data[0];
      const was = (await api(jwt, `staff_pay?select=salary,advance&org_id=eq.${DEMO}&staff_id=eq.${s0.id}`)).data[0];
      const save = (body) => api(jwt, "staff?on_conflict=org_id,id", { method: "POST", headers: { prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(body) });
      await save({ ...full, salary: was.salary + 500, advance: was.advance });
      const changed = (await api(jwt, `staff_pay?select=salary&org_id=eq.${DEMO}&staff_id=eq.${s0.id}`)).data[0];
      await save({ ...full, salary: was.salary, advance: was.advance });
      const back = (await api(jwt, `staff_pay?select=salary&org_id=eq.${DEMO}&staff_id=eq.${s0.id}`)).data[0];
      expect("owner changes a salary the way the app saves", changed?.salary === was.salary + 500 && back?.salary === was.salary);
      const live = (await liveStaff()).find((x) => x.id === s0.id);
      expect("owner's live updates carry the salary", live?.salary === was.salary && live?.advance === was.advance);
      expect("nobody can write staff pay directly", (await api(jwt, "staff_pay", { method: "POST", body: JSON.stringify({ org_id: DEMO, staff_id: s0.id, salary: 1 }) })).status >= 400);
    }
    const direct = await api(jwt, `orgs?id=eq.${DEMO}`, { method: "PATCH", body: JSON.stringify({ plan: "scale" }) });
    expect(`${role} cannot set the plan directly`, direct.status === 403);
  }
}
console.table(rows);
// remove the activity entries the checks above added
await api(await login("owner@demo.stayos.space"), `activity?org_id=eq.${DEMO}&id=like.CHECK-*`, { method: "DELETE" });

// ---- what residents and parents may change (db/migrations/003)
{
  const owner = await login("owner@demo.stayos.space");
  const resident = await login("anjali@demo.stayos.space");
  const parent = await login("parent@demo.stayos.space");
  const rep = { prefer: "return=representation" };
  // set up: one of Anjali's invoices unpaid and one leave awaiting the parent (restored afterwards)
  const invFields = "id,status,paid_on,method,utr,paid_via";
  const mineBefore = (await api(owner, `invoices?select=${invFields}&org_id=eq.${DEMO}&resident_id=eq.R-1042&order=issued_on.desc&limit=1`)).data?.[0];
  const leaveBefore = (await api(owner, `leaves?select=id,status,parent_decision_at&org_id=eq.${DEMO}&resident_id=eq.R-1042&order=requested_at.desc&limit=1`)).data?.[0];
  if (mineBefore) await api(owner, `invoices?org_id=eq.${DEMO}&id=eq.${mineBefore.id}`, { method: "PATCH", body: JSON.stringify({ status: "unpaid", paid_on: null, method: null, utr: null, paid_via: null }) });
  if (leaveBefore) await api(owner, `leaves?org_id=eq.${DEMO}&id=eq.${leaveBefore.id}`, { method: "PATCH", body: JSON.stringify({ status: "awaiting_parent", parent_decision_at: null }) });
  const mine = mineBefore && { id: mineBefore.id };
  const other = (await api(owner, `invoices?select=id&org_id=eq.${DEMO}&resident_id=neq.R-1042&status=eq.unpaid&limit=1`)).data?.[0];
  if (mine) {
    const p = await api(resident, `invoices?org_id=eq.${DEMO}&id=eq.${mine.id}`, { method: "PATCH", headers: rep, body: JSON.stringify({ status: "paid" }) });
    expect("resident cannot mark own invoice paid", p.status >= 400 || (Array.isArray(p.data) && p.data.length === 0));
    const pay = await api(resident, "rpc/pay_invoice_test", { method: "POST", body: JSON.stringify({ p_org: DEMO, p_invoice: mine.id, p_via: "app" }) });
    expect("resident can pay own invoice through the test payment (sample hostel)", pay.status === 200 && pay.data?.status === "paid");
  }
  if (other) {
    const pay = await api(resident, "rpc/pay_invoice_test", { method: "POST", body: JSON.stringify({ p_org: DEMO, p_invoice: other.id }) });
    expect("resident cannot pay someone else's invoice", pay.status >= 400);
  }
  const leave = leaveBefore && { id: leaveBefore.id };
  if (leave) {
    const self = await api(resident, `leaves?org_id=eq.${DEMO}&id=eq.${leave.id}`, { method: "PATCH", body: JSON.stringify({ status: "approved" }) });
    expect("resident cannot approve own leave", self.status >= 400);
    const byParent = await api(parent, `leaves?org_id=eq.${DEMO}&id=eq.${leave.id}`, { method: "PATCH", headers: rep, body: JSON.stringify({ status: "approved", parent_decision_at: new Date().toISOString() }) });
    expect("parent can approve the leave", byParent.status === 200 && byParent.data?.[0]?.status === "approved");
    // the app saves with "insert, or update if it's there" (upsert); the guard must judge that as an update (db/migrations/010)
    await api(owner, `leaves?org_id=eq.${DEMO}&id=eq.${leave.id}`, { method: "PATCH", body: JSON.stringify({ status: "awaiting_parent", parent_decision_at: null }) });
    const full = (await api(owner, `leaves?select=*&org_id=eq.${DEMO}&id=eq.${leave.id}`)).data?.[0];
    const { updated_at: _u, ...row } = full ?? {};
    const upsert = (who, body) => api(who, "leaves?on_conflict=org_id,id", { method: "POST", headers: { prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(body) });
    const selfUp = await upsert(resident, { ...row, status: "approved", parent_decision_at: new Date().toISOString() });
    expect("resident cannot approve own leave the way the app saves", selfUp.status >= 400);
    const parentUp = await upsert(parent, { ...row, status: "approved", parent_decision_at: new Date().toISOString() });
    expect("parent can approve the leave the way the app saves", parentUp.status < 300);
  }
  const fake = await api(resident, "complaints", { method: "POST", body: JSON.stringify({ org_id: DEMO, id: "CHECK-R", resident_id: "R-1042", room_id: "C-207", category: "other", title: "x", channel: "app", status: "resolved", created_at: new Date().toISOString(), sla_hours: 4 }) });
  expect("resident cannot file a complaint as already resolved", fake.status >= 400);
  const gate = await api(resident, "gate_events", { method: "POST", body: JSON.stringify({ org_id: DEMO, id: "CHECK-G", resident_id: "R-1042", type: "in", at: new Date().toISOString() }) });
  expect("resident cannot write the gate log", gate.status >= 400);
  // put the demo back the way it was
  if (mineBefore) { const { id: _i, ...rest } = mineBefore; await api(owner, `invoices?org_id=eq.${DEMO}&id=eq.${mineBefore.id}`, { method: "PATCH", body: JSON.stringify(rest) }); }
  if (leaveBefore) { const { id: _l, ...rest } = leaveBefore; await api(owner, `leaves?org_id=eq.${DEMO}&id=eq.${leaveBefore.id}`, { method: "PATCH", body: JSON.stringify(rest) }); }
}
// ---- free trial, then StayOS approval (db/migrations/011)
// A temporary hostel whose trial has ended, owned by the demo owner; removed at the end.
{
  const { default: pg } = await import("pg");
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full") });
  await db.connect();
  const LOCKED = "00000000-0000-0000-0000-00000000c4ec";
  const owner = await login("owner@demo.stayos.space");
  const ownerId = (await db.query(`select id::text from neon_auth."user" where email = 'owner@demo.stayos.space'`)).rows[0].id;
  try {
    await db.query("delete from public.orgs where id = $1", [LOCKED]);
    await db.query(`insert into public.orgs (id, name, city, subscription_status, trial_ends_at) values ($1, 'Check: trial ended', 'Kozhikode', 'trialing', now() - interval '1 day')`, [LOCKED]);
    await db.query(`insert into public.members (org_id, user_id, role, name, email) values ($1, $2, 'owner', 'Check', 'owner@demo.stayos.space')`, [LOCKED, ownerId]);
    await db.query(`insert into public.rooms (org_id, id, block, floor, number, type, rent, capacity, bath) values ($1, 'X-101', 'X', 1, 101, 'single', 5000, 1, 'attached')`, [LOCKED]);

    const mine = (await api(owner, "rpc/my_memberships", { method: "POST", body: "{}" })).data?.find((m) => m.org_id === LOCKED);
    expect("an ended trial shows as not active", mine && mine.active === false);
    const rooms = await api(owner, `rooms?select=id&org_id=eq.${LOCKED}`);
    expect("an ended trial's data can't be read", rooms.status === 200 && rooms.data.length === 0);
    const add = await api(owner, "rooms", { method: "POST", body: JSON.stringify({ org_id: LOCKED, id: "X-102", block: "X", floor: 1, number: 102, type: "single", rent: 5000, capacity: 1, bath: "attached" }) });
    expect("an ended trial's data can't be changed", add.status === 403);
    const snap = await api(owner, "rpc/org_snapshot", { method: "POST", body: JSON.stringify({ p_org: LOCKED }) });
    expect("loading an ended trial says it is locked", snap.status >= 400 && JSON.stringify(snap.data).includes("hostel_locked"));
    const own = await api(owner, "rpc/checkout_plan", { method: "POST", body: JSON.stringify({ p_org: LOCKED, p_plan: "growth", p_cycle: "monthly" }) });
    expect("owners can't switch a plan on by themselves", own.status >= 400);
    const ask = await api(owner, "rpc/request_approval", { method: "POST", body: JSON.stringify({ p_org: LOCKED, p_plan: "growth", p_cycle: "yearly" }) });
    const asked = (await db.query("select approval_requested_at is not null as asked, requested_plan from public.orgs where id = $1", [LOCKED])).rows[0];
    expect("the owner can ask StayOS for approval", ask.status === 200 && asked.asked && asked.requested_plan === "growth");
    const notAdmin = await api(owner, "rpc/admin_hostels", { method: "POST", body: "{}" });
    expect("hostel owners can't use the StayOS admin list", notAdmin.status >= 400);
    const notAdminSet = await api(owner, "rpc/admin_set_access", { method: "POST", body: JSON.stringify({ p_org: LOCKED, p_action: "approve", p_months: 12 }) });
    expect("hostel owners can't approve themselves", notAdminSet.status >= 400);
    const amAdmin = await api(owner, "rpc/am_platform_admin", { method: "POST", body: "{}" });
    expect("the demo owner is not a StayOS admin", amAdmin.status === 200 && amAdmin.data === false);
    // a request the database gets before it knows who is asking must not be told "not an admin" (db/migrations/024)
    const noIdentity = await db.query("select public.am_platform_admin()").then(() => "answered", (e) => e.message);
    expect("asking whether someone is an admin without a sign-in is refused, so the app asks again", /auth_not_ready/.test(noIdentity));
    // admin tools (db/migrations/027) are for StayOS admins only
    const rpc = (jwt, fn, body = {}) => api(jwt, `rpc/${fn}`, { method: "POST", body: JSON.stringify(body) });
    const refused = await Promise.all([rpc(owner, "admin_history"), rpc(owner, "admin_list"), rpc(owner, "admin_add", { p_email: "check-admin@example.com" }), rpc(owner, "admin_remove", { p_email: "owner@demo.stayos.space" })]);
    expect("hostel owners can't see the admin history or list, or add or remove admins", refused.every((r) => r.status >= 400));
    expect("nobody can read the admin history table directly", (await api(owner, "admin_actions?select=id")).status >= 400);

    // the admin side, with the demo owner made an admin for a moment
    await db.query("insert into public.platform_admins (email) values ('owner@demo.stayos.space') on conflict do nothing");
    try {
      const list = await api(owner, "rpc/admin_hostels", { method: "POST", body: "{}" });
      const row = list.data?.find?.((h) => h.id === LOCKED);
      expect("an admin sees every hostel, with requests first", list.status === 200 && row && row.active === false && !!row.approval_requested_at && list.data[0].approval_requested_at);
      const ok = await api(owner, "rpc/admin_set_access", { method: "POST", body: JSON.stringify({ p_org: LOCKED, p_action: "approve", p_months: 3 }) });
      const after = await api(owner, `rooms?select=id&org_id=eq.${LOCKED}`);
      expect("approving switches the hostel back on, data intact", ok.status === 200 && ok.data?.subscription_status === "active" && after.data?.length === 1);
      const months = (await db.query("select round(extract(epoch from current_period_end - now()) / 86400) as days, plan, billing_cycle from public.orgs where id = $1", [LOCKED])).rows[0];
      expect("approval runs for the months picked, on the plan asked for", Number(months.days) >= 88 && Number(months.days) <= 93 && months.plan === "growth" && months.billing_cycle === "yearly");
      await api(owner, "rpc/admin_set_access", { method: "POST", body: JSON.stringify({ p_org: LOCKED, p_action: "suspend" }) });
      const suspended = await api(owner, `rooms?select=id&org_id=eq.${LOCKED}`);
      expect("suspending locks it again", suspended.data?.length === 0);
      await api(owner, "rpc/admin_set_access", { method: "POST", body: JSON.stringify({ p_org: LOCKED, p_action: "extend_trial", p_days: 7 }) });
      const extended = await api(owner, `rooms?select=id&org_id=eq.${LOCKED}`);
      expect("extending the trial opens it for those days", extended.data?.length === 1);

      // what was paid is recorded with the approval, and every action is in the history
      const paid = await rpc(owner, "admin_set_access", { p_org: LOCKED, p_action: "approve", p_months: 1, p_amount: 4999, p_reference: " UPI-CHECK-1 ", p_note: "check" });
      const card = (await rpc(owner, "admin_hostels")).data?.find?.((h) => h.id === LOCKED);
      expect("approving records what was paid on the hostel", paid.status === 200 && card?.last_payment?.amount === 4999 && card.last_payment.reference === "UPI-CHECK-1" && card.paid_total === 4999);
      const history = (await rpc(owner, "admin_history", { p_org: LOCKED })).data ?? [];
      expect("the history lists each action on the hostel, newest first, with who did it",
        history.map((a) => a.action).join(",") === "approve,extend_trial,suspend,approve" && history.every((a) => a.admin_email === "owner@demo.stayos.space") && history[0].amount === 4999 && history[3].months === 3);
      const badPay = await rpc(owner, "admin_set_access", { p_org: LOCKED, p_action: "approve", p_months: 1, p_amount: -1 });
      expect("a negative amount paid is refused", badPay.status >= 400);

      // the admin list, managed from /admin
      const admins = (await rpc(owner, "admin_list")).data ?? [];
      expect("an admin sees the admin list, marked with who they are", admins.some((a) => a.email === "owner@demo.stayos.space" && a.you && a.verified));
      const added = await rpc(owner, "admin_add", { p_email: "  Check-Admin@Example.com " });
      expect("an admin adds another admin by email (tidied), shown as not signed up yet", added.status === 200 && added.data.some((a) => a.email === "check-admin@example.com" && !a.has_account));
      expect("the same admin can't be added twice, and a non-email is refused", (await rpc(owner, "admin_add", { p_email: "check-admin@example.com" })).status >= 400 && (await rpc(owner, "admin_add", { p_email: "not an email" })).status >= 400);
      const removed = await rpc(owner, "admin_remove", { p_email: "check-admin@example.com" });
      expect("an admin removes another admin", removed.status === 200 && !removed.data.some((a) => a.email === "check-admin@example.com"));
      expect("an admin can't remove themselves", (await rpc(owner, "admin_remove", { p_email: "owner@demo.stayos.space" })).status >= 400);
      const log = (await rpc(owner, "admin_history")).data ?? [];
      expect("adding and removing admins is in the history", log.some((a) => a.action === "add_admin" && a.target_email === "check-admin@example.com") && log.some((a) => a.action === "remove_admin" && a.target_email === "check-admin@example.com"));
    } finally {
      await db.query("delete from public.platform_admins where email in ('owner@demo.stayos.space', 'check-admin@example.com')");
      await db.query("delete from public.admin_actions where admin_email = 'owner@demo.stayos.space'");
    }
    const demo = await api(owner, `rooms?select=id&org_id=eq.${DEMO}&limit=1`);
    expect("the shared demo never locks", demo.data?.length === 1);
  } finally {
    await db.query("delete from public.orgs where id = $1", [LOCKED]);
    await db.end();
  }
}

// ---- hostel setup: rents, blocks, meal cut-offs, rooms (db/migrations/016)
// A temporary hostel owned by the demo owner, with the demo warden on its staff; removed at the end.
{
  const { default: pg } = await import("pg");
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full") });
  await db.connect();
  const SETUP = "00000000-0000-0000-0000-00000005e7c0";
  const owner = await login("owner@demo.stayos.space");
  const warden = await login("warden@demo.stayos.space");
  const idOf = async (email) => (await db.query(`select id::text from neon_auth."user" where email = $1`, [email])).rows[0].id;
  const rpc = (jwt, fn, body) => api(jwt, `rpc/${fn}`, { method: "POST", body: JSON.stringify({ p_org: SETUP, ...body }) });
  const org = async () => (await db.query("select rent_by_type, settings, rates from public.orgs where id = $1", [SETUP])).rows[0];
  const bedsOf = async (room) => (await db.query("select id from public.beds where org_id = $1 and room_id = $2 order by id", [SETUP, room])).rows.map((r) => r.id);
  try {
    await db.query("delete from public.orgs where id = $1", [SETUP]);
    await db.query(`insert into public.orgs (id, name, city, settings) values ($1, 'Check: setup', 'Kozhikode', '{"clock":{"mode":"real"}}')`, [SETUP]);
    await db.query(`insert into public.members (org_id, user_id, role, name, email) values ($1, $2, 'owner', 'Check', 'owner@demo.stayos.space'), ($1, $3, 'warden', 'Check', 'warden@demo.stayos.space')`,
      [SETUP, await idOf("owner@demo.stayos.space"), await idOf("warden@demo.stayos.space")]);
    await db.query("select app.build_layout($1, 2, 1, 2, 2)", [SETUP]);
    await db.query(`update public.orgs set settings = settings || '{"blocks":[{"id":"A","name":"Block A","gender":"M","floors":1,"curfew":"22:00","wardenId":"S-01"},{"id":"B","name":"Block B","gender":"M","floors":1,"curfew":"22:00"}]}' where id = $1`, [SETUP]);
    const rents = { single: 8000, double: 6500, triple: 5500, six: 4000 };

    const demoRents = await api(owner, "rpc/set_rents", { method: "POST", body: JSON.stringify({ p_org: DEMO, p_rents: rents }) });
    expect("the shared live demo's setup can't be changed", demoRents.status >= 400);
    const byWarden = await rpc(warden, "set_rents", { p_rents: rents });
    expect("a warden can't change rents", byWarden.status >= 400 && (await org()).rent_by_type.double === 7000);

    const since = (await db.query("select now() as t")).rows[0].t;
    const set = await rpc(owner, "set_rents", { p_rents: rents });
    const roomRents = (await db.query("select distinct rent from public.rooms where org_id = $1 and type = 'double'", [SETUP])).rows.map((r) => r.rent);
    expect("the owner sets rent per room type, and every room of that type follows", set.status === 200 && (await org()).rent_by_type.double === 6500 && roomRents.join() === "6500");
    const badRent = await rpc(owner, "set_rents", { p_rents: { ...rents, single: 1e12 } });
    expect("a rent that isn't a sensible amount is refused", badRent.status >= 400);
    const ch = await api(owner, "rpc/changes_since", { method: "POST", body: JSON.stringify({ p_org: SETUP, p_since: since }) });
    expect("other devices are told to load the hostel again", ch.data?.reload === true);

    const blocks = [
      { id: "A", name: "Boys block", gender: "M", curfew: "22:00" },
      { id: "B", name: "Ladies block", gender: "F", curfew: "21:30" },
      { id: "C", name: "Annexe", gender: "F", curfew: "21:30" },
    ];
    const setBlocks = await rpc(owner, "set_blocks", { p_blocks: blocks });
    const saved = (await org()).settings.blocks;
    expect("the owner names blocks, sets men or women and gate times, and adds a block",
      setBlocks.status === 200 && saved.length === 3 && saved[1].gender === "F" && saved[1].curfew === "21:30" && saved[0].name === "Boys block" && saved[0].wardenId === "S-01");
    const dropB = await rpc(owner, "set_blocks", { p_blocks: blocks.filter((b) => b.id !== "B") });
    expect("a block with rooms can't be removed", dropB.status >= 400 && (await org()).settings.blocks.length === 3);
    const badTime = await rpc(owner, "set_blocks", { p_blocks: [{ ...blocks[0], curfew: "25:00" }, blocks[1], blocks[2]] });
    expect("a gate time that isn't a time is refused", badTime.status >= 400);

    const add = await rpc(owner, "add_room", { p_block: "C", p_floor: 2, p_number: "201", p_type: "triple" });
    const c201 = (await db.query("select rent, capacity from public.rooms where org_id = $1 and id = 'C-201'", [SETUP])).rows[0];
    expect("the owner adds a room, with its beds and the type's rent", add.status === 200 && c201?.capacity === 3 && c201?.rent === 5500 && (await bedsOf("C-201")).length === 3);
    expect("the block's floors grow with the room", (await org()).settings.blocks.find((b) => b.id === "C").floors === 2);
    const again = await rpc(owner, "add_room", { p_block: "C", p_floor: 2, p_number: "201", p_type: "single" });
    expect("a room number can't be used twice in a block", again.status >= 400);
    const byWardenRoom = await rpc(warden, "add_room", { p_block: "C", p_floor: 1, p_number: "101", p_type: "single" });
    expect("a warden can't add rooms", byWardenRoom.status >= 400);

    await db.query("update public.beds set status = 'occupied', resident_id = 'R-CHECK' where org_id = $1 and id = 'C-201-3'", [SETUP]);
    const shrink = await rpc(owner, "set_room", { p_room: "C-201", p_type: "double" });
    expect("a room can't lose a bed someone sleeps in", shrink.status >= 400 && (await bedsOf("C-201")).length === 3);
    const remove = await rpc(owner, "remove_room", { p_room: "C-201" });
    expect("a room with someone in it can't be removed", remove.status >= 400);
    await db.query("update public.beds set status = 'vacant', resident_id = null where org_id = $1 and id = 'C-201-3'", [SETUP]);
    const toDouble = await rpc(owner, "set_room", { p_room: "C-201", p_type: "double" });
    const toSix = await rpc(owner, "set_room", { p_room: "C-201", p_type: "six" });
    expect("the owner changes how many share a room; beds follow", toDouble.status < 300 && toSix.status < 300 && (await bedsOf("C-201")).length === 6);
    const removed = await rpc(owner, "remove_room", { p_room: "C-201" });
    expect("an empty room can be removed with its beds", removed.status < 300 && (await bedsOf("C-201")).length === 0);

    const cutoffs = { breakfast: "20:30 previous day", lunch: "09:30", snacks: "14:00", dinner: "17:00" };
    const cut = await rpc(owner, "set_cutoffs", { p_cutoffs: cutoffs });
    expect("the owner sets meal cut-off times", cut.status === 200 && (await org()).settings.mess.cutoffs.lunch === "09:30");
    const badCut = await rpc(owner, "set_cutoffs", { p_cutoffs: { ...cutoffs, dinner: "late" } });
    expect("a cut-off that isn't a time is refused", badCut.status >= 400);

    // room tags (db/migrations/017): the owner or a warden
    const room = (await db.query("select id from public.rooms where org_id = $1 order by id limit 1", [SETUP])).rows[0].id;
    const tagsOf = async () => (await db.query("select tags from public.rooms where org_id = $1 and id = $2", [SETUP, room])).rows[0].tags;
    const resident = await login("anjali@demo.stayos.space");
    const byResident = await rpc(resident, "set_room_tags", { p_room: room, p_tags: ["AC"] });
    expect("someone who isn't on the hostel's staff can't tag rooms", byResident.status >= 400 && (await tagsOf()).length === 0);
    const tagSince = (await db.query("select now() as t")).rows[0].t;
    const tagged = await rpc(warden, "set_room_tags", { p_room: room, p_tags: ["  AC ", "ac", "Sea   view", ""] });
    expect("a warden tags a room; tags are trimmed and each kept once", tagged.status === 200 && (await tagsOf()).join("|") === "AC|Sea view");
    const tagCh = await api(owner, "rpc/changes_since", { method: "POST", body: JSON.stringify({ p_org: SETUP, p_since: tagSince }) });
    expect("other devices load the hostel again after a tag change", tagCh.data?.reload === true);
    const tooMany = await rpc(owner, "set_room_tags", { p_room: room, p_tags: ["1", "2", "3", "4", "5", "6", "7", "8", "9"] });
    const tooLong = await rpc(owner, "set_room_tags", { p_room: room, p_tags: ["x".repeat(25)] });
    const notList = await rpc(owner, "set_room_tags", { p_room: room, p_tags: "AC" });
    const noRoom = await rpc(owner, "set_room_tags", { p_room: "Z-999", p_tags: ["AC"] });
    expect("more than 8 tags, a tag over 24 characters, a non-list or an unknown room are refused",
      tooMany.status >= 400 && tooLong.status >= 400 && notList.status >= 400 && noRoom.status >= 400 && (await tagsOf()).join("|") === "AC|Sea view");
    const cleared = await rpc(owner, "set_room_tags", { p_room: room, p_tags: [] });
    expect("the owner clears a room's tags", cleared.status === 200 && (await tagsOf()).length === 0);

    // rooms from a spreadsheet (db/migrations/018): the owner only; a check first, then every change at once.
    // The hostel has A-101, A-102, B-101 and B-102 (doubles on floor 1); block C (Annexe) has none.
    const roomsNow = async () => JSON.stringify((await db.query("select id, floor, type, bath, tags, capacity from public.rooms where org_id = $1 order by id", [SETUP])).rows);
    const bedFloors = async (r) => (await db.query("select distinct floor from public.beds where org_id = $1 and room_id = $2", [SETUP, r])).rows.map((x) => x.floor).join();
    const imp = (jwt, rows, extra = {}) => rpc(jwt, "import_rooms", { p_rows: rows, ...extra });
    const byWardenImport = await imp(warden, [{ row: 2, block: "A", floor: "1", number: "109", beds: "1" }]);
    expect("a warden can't change rooms from a file", byWardenImport.status >= 400);

    const before = await roomsNow();
    const messy = [
      { row: 2, block: "a", floor: "1", number: "a-101", beds: "3", bath: "", tags: ["AC", " ac "] },
      { row: 3, block: "Annexe", floor: "1", number: "105", beds: "6" },
      { row: 4, block: "Z", floor: "1", number: "1", beds: "2" },
      { row: 5, block: "A", floor: "25", number: "150", beds: "2" },
      { row: 6, block: "A", floor: "1", number: "101", beds: "2" },
      { row: 7, block: "A", floor: "1", number: "107", beds: "25" },
      { row: 8, block: "B", floor: "1", number: "108", beds: "2", tags: ["x".repeat(25)] },
    ];
    const check = await imp(owner, messy);
    const codes = check.data?.problems?.map((p) => `${p.row}:${p.code}`).join(" ");
    const a101 = check.data?.change?.find((c) => c.id === "A-101");
    expect("a file is checked first: every line's problem is listed with its line, and nothing changes",
      check.status === 200 && codes === "4:block 5:floor 6:twice 7:beds 8:tags_long" && check.data.add.map((a) => `${a.id}:${a.bath}`).join() === "C-105:common"
      && a101?.beds?.join() === "2,3" && a101?.tags?.[1]?.join() === "AC" && check.data.missing.length === 3 && (await roomsNow()) === before);
    const applyBad = await imp(owner, messy, { p_apply: true });
    expect("a file with problems can't be applied", applyBad.status >= 400 && (await roomsNow()) === before);

    const layoutSince = (await db.query("select now() as t")).rows[0].t;
    const clean = [
      { row: 2, block: "A", floor: "1", number: "101", beds: "3", tags: ["AC"] },
      { row: 3, block: "A", floor: "2", number: "102", beds: "2" },
      { row: 4, block: "C", floor: "3", number: "301", beds: "6", bath: "Attached" },
      { row: 5, block: "B", floor: "1", number: "101", beds: "double" },
    ];
    const applied = await imp(owner, clean, { p_apply: true });
    const after = JSON.parse(await roomsNow());
    const roomOf = (id) => after.find((r) => r.id === id);
    expect("the owner applies a file: rooms are added and changed together, beds follow, and rooms left out stay",
      applied.status === 200 && applied.data?.added === 1 && applied.data?.changed === 2 && applied.data?.removed === 0
      && roomOf("A-101")?.capacity === 3 && roomOf("A-101")?.tags?.join() === "AC" && (await bedsOf("A-101")).length === 3
      && roomOf("A-102")?.floor === 2 && (await bedFloors("A-102")) === "2"
      && roomOf("C-301")?.bath === "attached" && (await bedsOf("C-301")).length === 6 && !!roomOf("B-102"));
    const flo = (await org()).settings.blocks;
    expect("blocks get the floors their rooms are on", flo.find((b) => b.id === "A").floors === 2 && flo.find((b) => b.id === "C").floors === 3);
    const impCh = await api(owner, "rpc/changes_since", { method: "POST", body: JSON.stringify({ p_org: SETUP, p_since: layoutSince }) });
    expect("other devices load the hostel again after a file is applied", impCh.data?.reload === true);

    await db.query("update public.beds set status = 'occupied', resident_id = 'R-CHECK' where org_id = $1 and id in ('B-102-1', 'A-101-3')", [SETUP]);
    const keepTaken = await imp(owner, clean, { p_remove: true });
    const shrinkTaken = await imp(owner, [{ row: 2, block: "A", floor: "1", number: "101", beds: "1" }]);
    const removeTaken = await imp(owner, clean, { p_remove: true, p_apply: true });
    expect("rooms left out of a file aren't removed while someone lives in them, and taken beds can't go",
      keepTaken.data?.problems?.map((p) => `${p.code}:${p.detail}`).join() === "remove_taken:B-102"
      && shrinkTaken.data?.problems?.map((p) => `${p.row}:${p.code}`).join() === "2:taken"
      && removeTaken.status >= 400 && !!JSON.parse(await roomsNow()).find((r) => r.id === "B-102"));
    await db.query("update public.beds set status = 'vacant', resident_id = null where org_id = $1 and id in ('B-102-1', 'A-101-3')", [SETUP]);
    const removeFree = await imp(owner, clean, { p_remove: true, p_apply: true });
    expect("with removing chosen, empty rooms left out of the file go with their beds",
      removeFree.status === 200 && removeFree.data?.removed === 1 && !JSON.parse(await roomsNow()).find((r) => r.id === "B-102") && (await bedsOf("B-102")).length === 0);
    const demoImport = await api(owner, "rpc/import_rooms", { method: "POST", body: JSON.stringify({ p_org: DEMO, p_rows: clean }) });
    expect("the shared live demo's rooms can't be changed from a file", demoImport.status >= 400);

    // any number of beds in a room, and rent per bed from the rate card (db/migrations/019)
    const bedRoom = async (id) => (await db.query("select rent, capacity, type, bath from public.rooms where org_id = $1 and id = $2", [SETUP, id])).rows[0];
    const four = await rpc(owner, "add_room", { p_block: "C", p_floor: 1, p_number: "104", p_type: "4" });
    const c104 = await bedRoom("C-104");
    expect("a room can have any number of beds; a new size takes the nearest size's rent and is added to the card",
      four.status === 200 && c104?.capacity === 4 && c104?.type === "shared" && (await bedsOf("C-104")).length === 4 && c104?.rent === 5500 && (await org()).rates?.beds?.["4"] === 5500);
    const tooBig = await rpc(owner, "add_room", { p_block: "C", p_floor: 1, p_number: "105", p_type: "21" });
    expect("a room can't have more than 20 beds", tooBig.status >= 400);
    const card = { beds: { 1: 8000, 2: 6500, 3: 5500, 4: 5000, 6: 4000 }, options: [{ tag: "AC", beds: { 2: 8000, 3: 7000 } }] };
    const setCard = await rpc(owner, "set_rates", { p_rates: card });
    expect("the owner sets rent per bed for each room size and an AC rate; rooms follow, AC-tagged ones at the AC rate",
      setCard.status === 200 && (await bedRoom("C-104")).rent === 5000 && (await bedRoom("A-101")).rent === 7000 && (await bedRoom("A-102")).rent === 6500
      && (await org()).rent_by_type.double === 6500);
    await rpc(warden, "set_room_tags", { p_room: "A-102", p_tags: ["ac"] });
    const acRent = (await bedRoom("A-102")).rent;
    await rpc(owner, "set_room_tags", { p_room: "A-102", p_tags: [] });
    expect("tagging a room AC gives its beds the AC rate, and untagging takes it back", acRent === 8000 && (await bedRoom("A-102")).rent === 6500);
    const toFive = await rpc(owner, "set_room", { p_room: "A-102", p_type: "5" });
    expect("a room changed to 5 beds gets 5 beds and the nearest size's rent", toFive.status < 300 && (await bedsOf("A-102")).length === 5 && (await bedRoom("A-102")).rent === 5000);
    const eight = await imp(owner, [{ row: 2, block: "C", floor: "1", number: "106", beds: "8" }], { p_apply: true });
    expect("a file can add a room with any number of beds", eight.status === 200 && (await bedRoom("C-106"))?.capacity === 8 && (await bedsOf("C-106")).length === 8 && (await bedRoom("C-106"))?.bath === "common");
    const badCards = await Promise.all([
      rpc(owner, "set_rates", { p_rates: { beds: { 21: 100 } } }),
      rpc(owner, "set_rates", { p_rates: { beds: { 2: -5 } } }),
      rpc(owner, "set_rates", { p_rates: { beds: { 2: 6500 }, options: [{ tag: "AC", beds: {} }, { tag: "ac", beds: {} }] } }),
      rpc(warden, "set_rates", { p_rates: card }),
      api(owner, "rpc/set_rates", { method: "POST", body: JSON.stringify({ p_org: DEMO, p_rates: card }) }),
    ]);
    expect("a size over 20 beds, a negative rent, the same option twice, a warden, or the live demo can't change the card", badCards.every((r) => r.status >= 400));

    // a new empty hostel can be laid out with any number of beds per room (db/migrations/020)
    const LAYOUT = "00000000-0000-0000-0000-00000005e7c1";
    await db.query("delete from public.orgs where id = $1", [LAYOUT]);
    await db.query("insert into public.orgs (id, name, city) values ($1, 'Check: layout', 'Kozhikode')", [LAYOUT]);
    await db.query("select app.build_layout($1, 1, 1, 3, 4)", [LAYOUT]);
    const lay = (await db.query("select capacity, type, rent from public.rooms where org_id = $1", [LAYOUT])).rows;
    const layBeds = (await db.query("select count(*)::int n from public.beds where org_id = $1", [LAYOUT])).rows[0].n;
    await db.query("delete from public.orgs where id = $1", [LAYOUT]);
    expect("a new empty hostel's rooms can have 4 beds each, at the card's nearest size until the owner's rents are set",
      lay.length === 3 && lay.every((r) => r.capacity === 4 && r.type === "shared" && r.rent === 6000) && layBeds === 12);

    // a room's own rent per bed wins over the rate card (db/migrations/021)
    const ownBy = await rpc(warden, "set_room_rent", { p_room: "A-101", p_rent: 6200 });
    const own = await rpc(owner, "set_room_rent", { p_room: "A-101", p_rent: 6200 });
    await rpc(owner, "set_rates", { p_rates: { ...card, beds: { ...card.beds, 3: 5900 }, options: [{ tag: "AC", beds: { 2: 8000, 3: 7300 } }] } });
    const keptOwn = (await bedRoom("A-101")).rent;
    const clearedOwn = await rpc(owner, "set_room_rent", { p_room: "A-101", p_rent: null });
    expect("a room keeps its own rent per bed when the card changes, and follows the card again when cleared; a warden can't set it",
      ownBy.status >= 400 && own.status === 200 && keptOwn === 6200 && clearedOwn.status === 200 && (await bedRoom("A-101")).rent === 7300);
    const fileRent = await imp(owner, [{ row: 2, block: "C", floor: "1", number: "106", beds: "8", rent: "7,100" }, { row: 3, block: "C", floor: "1", number: "104", beds: "4", rent: "lots" }]);
    expect("a file's Rent column is checked line by line", fileRent.data?.problems?.map((x) => `${x.row}:${x.code}`).join() === "3:rent" && fileRent.data?.change?.[0]?.rent?.join() === ",7100");
    const fileRentApply = await imp(owner, [{ row: 2, block: "C", floor: "1", number: "106", beds: "8", rent: "7,100" }], { p_apply: true });
    const back = await imp(owner, [{ row: 2, block: "C", floor: "1", number: "106", beds: "8", rent: "" }], { p_apply: true });
    expect("a file sets a room's own rent, and an empty Rent puts it back on the card",
      fileRentApply.status === 200 && back.status === 200 && (await bedRoom("C-106")).rent === (await org()).rates.beds["8"]);

    // residents from a spreadsheet (db/migrations/022): the owner or a warden; a check first, then every change at once
    const resOf = async (phone) => (await db.query("select id, name, gender, bed_id, deposit, mess_plan, blood_group, dob::text, occupation, parent, kyc, status from public.residents where org_id = $1 and phone = $2", [SETUP, phone])).rows[0];
    const bedOf = async (id) => (await db.query("select status, resident_id from public.beds where org_id = $1 and id = $2", [SETUP, id])).rows[0];
    const impRes = (jwt, rows, apply = false) => rpc(jwt, "import_residents", { p_rows: rows, p_apply: apply });
    const arun = { row: 2, name: "Arun  K", gender: "m", phone: "98470 12345", bed: "A-101-1", check_in: "2026-11-01", parent_name: "Kumar", parent_phone: "+91 94470 11111", mess: "no", deposit: "5,000" };
    const byResidentRes = await impRes(resident, [arun]);
    expect("someone who isn't on the hostel's staff can't update residents from a file", byResidentRes.status >= 400);
    const messyRes = await impRes(warden, [
      arun,
      { row: 3, name: "Meera", gender: "F", phone: "9847012346", bed: "A-101-2" },
      { row: 4, name: "Ravi", gender: "M", phone: "12345", bed: "A-101-3" },
      { row: 5, name: "Sam", gender: "M", phone: "9847012347", bed: "A-101-1" },
      { row: 6, name: "Tom", gender: "M", phone: "9847012348", bed: "Z-1" },
      { row: 7, name: "Tina", gender: "F", phone: "9847012349", bed: "C-104-1", check_in: "2030-01-01" },
      { row: 8, id: "R-NOPE", name: "x" },
    ]);
    expect("a residents file is checked line by line: a bed in the other gender's block, a bad phone, one bed twice, an unknown bed, a future date, an unknown ID",
      messyRes.status === 200 && messyRes.data.problems.map((x) => `${x.row}:${x.code}`).join(" ") === "3:gender_block 4:phone 5:bed_twice 6:bed 7:future 8:unknown_id"
      && messyRes.data.add.map((x) => `${x.name}@${x.bed}`).join() === "Arun K@A-101-1" && !(await resOf("+91 98470 12345")));
    const addRes = await impRes(warden, [arun, { row: 3, name: "Meera N", gender: "F", phone: "9847012346", bed: "C-104-1", blood: "b +ve", dob: "2004-02-29", occupation: "working", parent_relation: "mother" }], true);
    const a = await resOf("+91 98470 12345"), m = await resOf("+91 98470 12346");
    expect("a warden checks new people in from a file: details tidied, beds taken, KYC pending, no bill",
      addRes.status === 200 && addRes.data.added === 2 && a?.name === "Arun K" && a?.deposit === 5000 && a?.mess_plan === false && a?.parent?.relation === "Guardian"
      && m?.blood_group === "B+" && m?.dob === "2004-02-29" && m?.occupation === "professional" && m?.parent?.relation === "Mother" && m?.kyc?.status === "pending"
      && (await bedOf("A-101-1")).resident_id === a?.id && (await db.query("select count(*)::int n from public.invoices where org_id = $1", [SETUP])).rows[0].n === 0);
    const moveRes = await impRes(owner, [{ row: 2, id: a.id, name: "Arun K", phone: "9847099999", bed: "a-102-1" }], true);
    expect("a line with an ID changes that resident; a new bed moves them and frees the old one",
      moveRes.status === 200 && moveRes.data.changed === 1 && moveRes.data.change[0].changes.bed.join() === "A-101-1,A-102-1"
      && (await bedOf("A-101-1")).status === "vacant" && (await bedOf("A-102-1")).resident_id === a.id && (await resOf("+91 98470 99999"))?.bed_id === "A-102-1");
    const againRes = await impRes(owner, [{ row: 2, name: "Meera N", gender: "F", phone: "9847012346", bed: "C-104-2" }, { row: 3, name: "Joe", gender: "M", phone: "9847012350", bed: "A-102-1" }]);
    expect("the same person can't be added twice, and nobody moves into a bed someone sleeps in",
      againRes.data?.problems?.map((x) => `${x.row}:${x.code}`).join(" ") === "2:phone_exists 3:bed_taken");
    const demoRes = await api(owner, "rpc/import_residents", { method: "POST", body: JSON.stringify({ p_org: DEMO, p_rows: [arun] }) });
    expect("the shared live demo's residents can't be changed from a file", demoRes.status >= 400);

    // ID documents in place of KYC and police verification (db/migrations/023)
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const addDoc = (jwt, body) => rpc(jwt, "add_resident_document", { p_resident: a.id, p_kind: "aadhaar", p_file_name: "aadhaar.png", p_mime: "image/png", p_data: png, ...body });
    const added = await addDoc(warden, {});
    const listOwner = await rpc(owner, "resident_documents_list", { p_resident: a.id });
    const fileOwner = await rpc(owner, "resident_document_file", { p_id: added.data });
    const counts = await rpc(owner, "resident_document_counts", {});
    expect("a warden adds a resident's ID document; the list carries no file, opening it does, and the counts follow",
      added.status === 200 && listOwner.data?.length === 1 && listOwner.data[0].kind === "aadhaar" && !("data" in listOwner.data[0])
      && fileOwner.data?.data === png && counts.data?.[a.id] === 1);
    const outsider = await rpc(resident, "resident_documents_list", { p_resident: a.id });
    const outsiderFile = await rpc(resident, "resident_document_file", { p_id: added.data });
    expect("someone who isn't the hostel's staff or that resident can't see their documents", outsider.status >= 400 && outsiderFile.status >= 400);
    const badDocs = await Promise.all([
      addDoc(warden, { p_mime: "text/html", p_data: "data:text/html;base64,PGgxPg==" }),
      addDoc(warden, { p_data: "data:image/jpeg;base64,AAAA" }),
      addDoc(warden, { p_kind: "selfie" }),
      addDoc(warden, { p_data: "data:image/png;base64," + "A".repeat(2_200_000) }),
      api(owner, "rpc/add_resident_document", { method: "POST", body: JSON.stringify({ p_org: DEMO, p_resident: "R-1", p_kind: "aadhaar", p_file_name: "a.png", p_mime: "image/png", p_data: png }) }),
    ]);
    expect("a file that isn't a photo or PDF, a mismatched file, an unknown kind, a file over 1.5 MB, or one in the live demo is refused", badDocs.every((r) => r.status >= 400));
    const residentDelete = await rpc(resident, "delete_resident_document", { p_id: added.data });
    const removedDoc = await rpc(warden, "delete_resident_document", { p_id: added.data });
    expect("staff remove a document; nobody else can", residentDelete.status >= 400 && removedDoc.status < 300
      && (await rpc(owner, "resident_documents_list", { p_resident: a.id })).data?.length === 0);
  } finally {
    await db.query("delete from public.orgs where id = $1", [SETUP]);
    await db.end();
  }
}

const bad = await api("not-a-token", "residents?select=id&limit=1");
expect("requests without a valid token are rejected", bad.status === 401);
process.exit(failures ? 1 : 0);
