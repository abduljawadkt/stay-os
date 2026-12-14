# StayOS

Hostel and PG management as a SaaS: rent by UPI with WhatsApp reminders, rooms and beds, residents with
ID documents, mess, complaints, gate passes, staff and reports, in English and Malayalam. One static
Next.js build serves the web app (Vercel) and the iOS app (Capacitor).

## How it fits together

| Part | What it does |
|---|---|
| **Neon Postgres** | One database for every hostel. Each row belongs to an org (hostel); row-level security decides who sees it. Schema in `db/schema.sql`. |
| **Neon Auth** (Better Auth) | Email sign-in for owners, wardens, residents and parents. Its JWT carries the user id that the policies check. |
| **Neon Data API** | The browser reads and writes rows directly with the user's JWT. No server of our own. |
| **App** | Loads a hostel once, saves every change within a moment (`lib/sync.ts`), and pulls other people's changes every 4 seconds. |

Roles: **owner** (everything, billing), **warden** (operations, no P&L or billing), **resident** (own invoices, room, mess, complaints, leave),
**parent** (their child's fees, leave and alerts). Staff can preview the resident and parent apps.

Billing is in **test mode**: plans (Starter ₹1,999 / Growth ₹4,999 / Scale ₹9,999 per month + 18% GST, yearly = 10 months),
a 14-day trial, checkout and GST invoices, with no money moving. A Razorpay webhook would replace `public.checkout_plan()`.

**StayOS admins** (the people running StayOS, not hostel staff) open `/admin`: every hostel, its trial or plan, and
approving, extending or suspending it (`db/migrations/011`). An admin is an email in `public.platform_admins`, never in
code: admins add and remove each other on `/admin` (no one can remove themselves), and the first one is added in the
database (`insert into public.platform_admins (email) values ('…')`). That person signs up with that email, verifies it,
and signing in takes them to `/admin` when they have no hostel of their own. `/admin` also searches hostels, downloads
them as a CSV, shows when each was last signed into and what it has paid, records the amount and reference paid when
approving (payments happen outside the app), and keeps a history of what admins did (`db/migrations/027`).

## Run it

```bash
npm install
npm run db:setup      # schema, policies, the sample hostel and the demo sign-ins (needs DATABASE_URL in .env.local)
npm run db:check      # signs in as each demo role and checks what row-level security allows
npm run dev           # http://localhost:3000
```

`.env.local` holds `DATABASE_URL` (used only by the scripts, never shipped). `.env.production` holds the two public URLs the browser needs.

## Demo accounts

All share the password `stayos-demo-2026` and the hostel *Al Noor Residency* (300 beds, 6 months of history).
The login page signs in to any of them with one click.

| Role | Email |
|---|---|
| Owner | owner@demo.stayos.space |
| Warden | warden@demo.stayos.space |
| Resident (Anjali, R-1042) | anjali@demo.stayos.space |
| Parent (Rajesh) | parent@demo.stayos.space |

New sign-ups get their own hostel: a copy of the sample data, or an empty layout of blocks × floors.

## Rent payments (Razorpay)

Each hostel connects its own Razorpay account in **Settings → Payments**, so rent goes straight to the hostel's bank and
StayOS never holds money.

- `functions/payments/index.mjs` is a Neon Function (no dependencies) that stores each hostel's Razorpay keys encrypted,
  creates payment links, and verifies Razorpay's signed webhook before marking an invoice paid. Nothing else can mark an
  invoice paid online: residents and parents can't write invoices (see `db/migrations/003`).
- After connecting, the owner adds the webhook URL and secret shown in Settings → Payments to Razorpay
  (Account & Settings → Webhooks, events `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled`).
- Hostels without Razorpay show their own UPI QR; the office marks those paid. Sample hostels use a test payment.
- `npm run payments:check` runs the whole flow against the real database with Razorpay faked (22 checks, cleans up after itself).
- Redeploy the function after changing it: `neon functions deploy payments --src functions/payments/index.mjs --no-bundle`
  (environment: `NEON_AUTH_URL`, `APP_URL`, `ALLOWED_ORIGINS`; `DATABASE_URL` is injected by Neon).

## WhatsApp (one StayOS number)

All hostels send from one StayOS WhatsApp number through Meta's WhatsApp Cloud API. Owners switch it on in
**Settings → WhatsApp** (with 9 AM rent reminders on or off) and see what was sent and delivered there.

- `functions/whatsapp/index.mjs` is a Neon Function: the app calls `/flush` after saving messages, a schedule calls
  `/cron/daily` at 9 AM IST for rent reminders, and Meta calls `/webhook` with delivery status, replies and the parent's
  Approve/Reject on leave requests. Phone numbers always come from the `residents` table, and sample hostels never send.
- Without Meta keys it runs in test mode (records messages, sends nothing). `npm run whatsapp:check` tests it all with Meta faked. Connecting the number, the webhook and the
  12 message templates: [docs/whatsapp-setup.md](docs/whatsapp-setup.md). `/admin` shows what is configured.
- Redeploy: `neon functions deploy whatsapp --src functions/whatsapp/index.mjs --no-bundle`
  (environment: `NEON_AUTH_URL`, `APP_URL`, `ALLOWED_ORIGINS`, `WA_VERIFY_TOKEN`, `WA_LANG`, and from Meta `WA_TOKEN`,
  `WA_PHONE_ID`, `WA_APP_SECRET`).

## Hostel setup

Owners change what was fixed when the hostel was created in **Settings → Hostel setup**: the rate card (rent per bed,
below), blocks (name, men or women, gate time, adding blocks),
rooms and beds (add a room, change how many share it, remove an empty one), and the meal cut-off times residents see.
Each change goes through an owner-only database function (`db/migrations/016`) that refuses anything unsafe, such as
taking away a bed someone sleeps in, and tells every open device to load the hostel again. The shared live demo shows
it read-only. `npm run db:check` tests it on a temporary hostel.

Rooms can carry **tags** (AC, Balcony…), up to 8 each, which the owner or a warden adds from a room's tag button on the
Rooms screen. They show on the room and in the check-in bed list, and the Rooms screen filters by them, with how many
matching rooms and free beds each block and floor has (`db/migrations/017`).

Many rooms can be changed at once from a **spreadsheet**: in Hostel setup the owner downloads the rooms as a CSV file
(Block, Floor, Room, Beds, Bathroom, Tags), changes or adds lines in Excel or Google Sheets, and uploads it. StayOS lists
every problem with its line number, shows what would be added, changed and (only if the owner ticks it) removed, and
applies it all at once or not at all, with the same rules as one room at a time (`db/migrations/018`, `lib/rooms-csv.ts`).

A room has **1 to 20 beds**, and rent is **per bed**: everyone in a room pays their bed's rent. The owner's rate card sets
the rent per bed for each room size (single, double, 4-bed…) and can add a rate for a tag such as **AC**: rooms with that
tag charge the AC rate for their size. A room with two priced tags pays the standard rent plus both differences, and a
new room size starts at the nearest size's rate. Each room's rent is worked out again whenever the card, its beds or its
tags change; bills already raised don't change (`db/migrations/019`).

A room can also have **its own rent per bed** (the ₹ box in the room list, or the Rent column in a file): it wins over
the rate card, and emptying it puts the room back on the card (`db/migrations/021`). Sign-up asks an owner who starts an
empty hostel for the rent per bed of each room size it makes (1 to 12 beds per room, or a mix). StayOS admins can do
what an owner does in Hostel setup, to set a hostel up for them.

Residents can be updated in bulk too (**Residents → Bulk update**): the owner or a warden downloads everyone living here
as a CSV file, changes details or adds new people on lines without an ID, and uploads it. Every line is checked (bed
free and in a block for the person's gender, a real mobile number and date, no one added twice), the changes are shown,
and they are applied all at once or not at all. New people get no
check-in or deposit bill (their ID documents are added on their page); a different bed moves someone into an empty bed; nobody is checked out by a file
(`db/migrations/022`, `lib/residents-csv.ts`).

Residents' **ID documents** replace KYC and police verification: at check-in, or later on the resident's Documents tab,
staff add a photo or PDF (up to 1.5 MB) of an Aadhaar, passport, driving licence, voter ID or college or company ID.
Photos are made smaller in the browser. Files live in their own table, reachable only through functions that let the
hostel's owner and wardens, a StayOS admin, and the resident themselves open or add them (staff delete them); lists,
the dashboard and Ask StayOS use a count per resident to show who has no ID on file (`db/migrations/023`,
`lib/documents.ts`). The residents table keeps its old `kyc` and `police` columns, unused.

## Database changes

Schema changes after the first setup live in `db/migrations/` and are applied with `npm run db:migrate -- <file>`.
`npm run db:setup` applies them all on a fresh database. After adding or changing a function, refresh the Data API schema
cache (Neon Console → Data API).

## Testing

```bash
npm run db:check                              # who may see and change what (row-level security), with demo accounts
npm run payments:check                        # the payments function, with Razorpay faked
npm run whatsapp:check                        # the WhatsApp function, with Meta faked (temporary hostel, cleaned up)
npm run test:e2e -- sweep                     # every screen, every role: iPhone, Android, desktop Chrome and Safari, EN and ML
npm run test:e2e -- flows                     # the main jobs across roles on the live demo (complaint, gate pass, rent…)
npm run test:e2e -- flows --only="gate|rent"  # some of them
```

`test:e2e` needs `npx playwright install webkit chromium` once, and tests https://stayos.space unless `E2E_BASE` says
otherwise. The flows change the shared demo hostel, so they snapshot it first and put it back exactly afterwards
(`node scripts/demo-snapshot.mjs save | diff | restore`, using `DATABASE_URL`). Screenshots of failures go to `.e2e/`.

## Tutorial videos (Malayalam)

`npm run tutorial:video` records the Malayalam tutorial from the live demo at stayos.space: four parts (owner and warden,
residents, parents, installing on a phone) plus one full video, in `tutorial-videos/` (not in git). It drives the
demo as an iPhone in WebKit, shows Malayalam captions and a tap marker, and narrates each step with Microsoft's
Malayalam voice (`ml-IN-SobhanaNeural`, via edge-tts). The narration and the steps are in `scripts/tutorial-video.mjs`;
re-record after the app changes.

One-time setup:

```bash
npx playwright install webkit
python3 -m venv .venv-tts && .venv-tts/bin/pip install edge-tts
```

```bash
npm run tutorial:video                  # all four parts and the full video (about 10 minutes)
npm run tutorial:video -- resident      # one part: owner, resident, parent or install
npm run tutorial:video -- all --dry     # check every step quickly; screenshots in tutorial-videos/.work/
```

The demo hostel is shared. The resident part skips a meal and changes where lunch is had (institute, hostel, which
block) on screen; it notes how that day was first and puts it back afterwards. The owner part's second clip checks in a
resident the way a real hostel does (a photo of their ID added at check-in): it films a temporary hostel that
it creates for the demo owner and deletes afterwards, so it needs `DATABASE_URL` in `.env.local`. It records from the
live site, so deploy app changes before recording. For paid ads, use a human voice-over or a licensed voice service
instead of edge-tts.

## Deploy

```bash
npm run deploy        # npx vercel --prod
```

Then add the production domain (for example `https://stayos.vercel.app`) to **Neon Console → Auth → Domains**, so sign-in accepts it.

iOS: `npm run ios` builds, syncs and opens Xcode. Sign-in goes through native HTTP (`CapacitorHttp`) so the session survives WebKit's cookie rules.
