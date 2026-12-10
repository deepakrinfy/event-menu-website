# Kittiyaal Ooty — website

A standalone website for creating events with a menu of dishes, where
guests reserve a serving by popping a floating balloon — or by firing a
cannon at it. Each person may sign up for up to the event's
**servings per person** (set by the admin when creating the event,
default 1) across all dishes, enforced in the database by phone number,
so a dish can never be overbooked even if two people sign up at the same moment.

This is the self-hosted version of the app: one service (Express + a
React front-end built to static files) plus a Postgres database. There is
no Muse account or app install involved for guests — they just open a
link in any browser.

**Logo:** the site's logo is the circular pencil-drawn Kittiyaal Ooty
artwork, stored at `client/public/logo.png` (shown in the page header
and used as the browser-tab icon). To change it, replace that file with
another PNG of the same name and rebuild.

**Motto:** the site motto is "വെയ്ക്കെടാ വെടി" in Malayalam script, shown
in bold directly below the logo in the page header on every view.

## What it does

- **Events** — create with a name, date, location, notes, your email, a
  per-event admin PIN, and **servings per person** (how many servings
  one person may sign up for across all dishes at the event — default
  1, changeable later from "Edit event details"). Events start **locked
  and hidden** until you release them. Each event has a guest link like
  `https://your-site/?event=Kx7Qv2mR9tYpL4sW8nZ3aQ`. The link holds a
  random 22-character reference — no event name, no number — so it cannot
  be guessed; only someone who has the link can open that event.
- **Float speed** — every dish has a float speed (Normal, Fast, or Very
  fast) that sets how quickly its balloons rise. The admin picks it when
  adding a dish and can change it instantly from the "Float speed"
  dropdown on any dish in the admin dish list — the dropdown shows a
  brief "Saved" confirmation after a change. Copying a menu keeps each
  dish's speed.
- **Guest links stay private until release** — opening a link before release
  shows only a "not yet released" notice. No event name, no menu, nothing.
- **Balloon game (guest view)** — one balloon per remaining serving, each
  labelled with its dish name. Balloons float in from the bottom, rise,
  fly off the top, then reappear. Each dish has its own **float speed** —
  Normal (13–20s to rise), Fast (3.75–5.75s) or Very fast (1.7–2.9s, much
  harder to shoot) — set by the admin per dish. The sideways zigzag keeps pace with the speed too, and slow-rising balloons also sweep
  wide from side to side as they climb (fast balloons barely do). Every
  balloon gets a fresh random path each lap and each time it rotates back
  in, so the same dish never floats the same route twice. Each re-deal
  remounts the balloon so its rise restarts with the new path and a new
  starting spot dealt across its whole lane (a lone balloon can start
  well away from the middle); the drift cap accounts for the start
  offset, so a balloon still never crosses into a neighbour's lane.
  Nothing pauses
  a balloon — touching or hovering one never freezes it. Balloons spread
  out in separate lanes across the sky, start at staggered heights, and
  their sideways drift and wander are capped to the slack inside each
  balloon's own lane, so they never overlap — even on a phone, where 3
  balloons float at a time (4 on small tablets, 6 on wider screens) plus
  a spare whenever it fits, so at least 3 are always on screen, and
  balloons are slightly smaller (64px on very narrow phones). Float start
  times are staggered evenly so they can't bunch together. When more
  servings exist, sets rotate about every 15 seconds, and a note under
  the sky says how many balloons are floating on the current screen size.
  While any normal-speed dish still has servings, fast dishes come up
  only about one slot in three and very-fast dishes only about one slot
  in nine — on a phone, one very-fast balloon per three screens. A speed
  tier rotates at full frequency only once it is the only one left. The
  rotation never deals an empty slot: a faster tier running out of
  servings first can't put a blank entry in the queue (which used to
  crash the whole guest view to a blank page). While a dish's sign-up form is
  open, one of that dish's balloons stays pinned in the sky, so the dish
  never disappears from view mid-sign-up. When a sign-up is completed
  (or cancelled), the form closes and the dish's balloon is unpinned, so
  the next sign-up can only start with a fresh cannon shot — the cannon
  can't fire while a form is open. The guest view re-reads the
  menu from the database every 4 seconds, so when another guest takes a
  dish's last serving its balloons disappear from every open screen
  within seconds; if that happens while its sign-up form is open, the
  form is replaced with a notice that the last serving was just taken,
  with a button to pick another dish. After signing up, the "You're
  booked" confirmation pops up right where the sign-up form was, next
  to the balloons, and names the exact sign-up time the database
  recorded — it no longer appears at the top of the page.
- **Cannon game** — a cannon sits at the bottom of the balloon panel. Drag
  it across the screen (or use the slider, arrow buttons, or arrow keys),
  aim with the dashed line, and hit **Fire**. The bullet pops the first
  balloon it touches. A miss tells you to re-aim. Tapping a balloon
  doesn't pop it — only a cannon hit does.
- **Reservations** — popping a balloon opens a form that shows the dish
  (color, name, description, servings left) plus name, phone, and an
  optional email. **Phone is required and is what identifies a guest**:
  the number is normalized before counting, so `+1 (412) 555-0134` and
  `412-555-0134` count as the same person. One person may hold at most
  the event's **servings per person** servings across all dishes,
  enforced by the app and by a database trigger
  (`reservations_per_person_cap`). Sold-out dishes reject new sign-ups.
  Reservations run inside a database transaction with the dish row
  locked, and a database trigger (`reservations_servings_cap`) aborts
  any insert that would push a dish past its servings, so concurrent
  sign-ups can never overbook a dish — the loser gets a "sold out"
  message. The sign-up sheet and its PDF list each guest phone-first.
  Every sign-up is stamped with the exact time the database recorded
  it (`reservations.created_at`) — the confirmation shows it, and the
  sign-up sheet lists "Signed up" with the date and time per guest, so
  any dispute about who signed up and when can be settled from the
  record.
- **Admin** — enter your creator email to see **only the events you
  created**. Unlock an event with its own PIN to edit it, add/edit/delete
  dishes (including each dish's float speed — Normal, Fast, or Very fast;
  saving a dish pops up a "Dish saved — <dish name> is on the menu"
  message at the bottom of the screen, so you can see the save worked),
  release or lock it, view the sign-up sheet grouped by dish,
  download the sign-up sheet as a **PDF**, and **clear a sign-up** (which
  frees that serving back onto the menu). You can also **preassign a dish**
  to someone by name and phone (email optional) — it counts as a real
  reservation, takes a serving, follows the same servings-per-person
  limit, and works even before the event is released. While an event is
  open, the dish list and the open sign-up sheet re-read from the
  database every 4 seconds, so new sign-ups and sold-out dishes show up
  on their own without a reload. From an open event you can also
  **Preview guest link** — it closes the admin panel and opens the event
  exactly as a guest sees it (balloons, cannon, view-only list), loaded
  fresh from the database through the event's own share token, never
  from the admin's copy of the event.
  You can also **copy a menu**
  from one of your own previous events, when creating a new event or into
  an existing one. Copying across different emails is blocked server-side.
- **List view** — a collapsed "See the menu as a list" alternative to the
  balloons, for guests who prefer it. It is view-only: it shows each dish
  with its description and servings left, but has no reserve option — guests
  sign up only by popping a balloon or firing the cannon. It reads the same
  live-refreshed menu as the balloons, so a dish flips to "Sold out" here
  at the same moment its balloons disappear.
- **If something goes wrong** — if the page ever hits an error while
  loading, it shows a "Something went wrong" message with a Reload button
  instead of a blank white page.

## Technology stack

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node.js 20+ | Single language, runs anywhere |
| Server | Express 4 | Serves the API and the built front-end from one service |
| Front-end | React 18 + Vite 6 | Built to static files served by Express |
| Database | Postgres (Railway Postgres) | Real transactions + unique indexes for the safety rules |
| PDF | pdfkit | Sign-up sheet PDF, no external service |
| PINs | Node `crypto.scrypt` | Salted hashes, never stored in plain text |

Project layout:

```
event-menu-website/
├── README.md
├── .env.example
├── package.json            # npm workspaces: server + client
├── server/
│   ├── package.json
│   └── src/
│       ├── index.js        # Express app + all API routes
│       ├── db.js           # Postgres (pg) + local SQLite fallback
│       ├── pin.js          # PIN hashing / verification
│       └── pdf.js          # sign-up sheet PDF (pdfkit)
└── client/
    ├── package.json
    ├── vite.config.js
    ├── index.html
    └── src/
        ├── main.jsx
        ├── App.jsx
        ├── api.js
        ├── styles.css
        └── components/
            ├── BalloonField.jsx   # balloons + cannon game
            ├── ReserveForm.jsx    # dish banner + email/phone form
            ├── AdminPanel.jsx     # admin: events, dishes, sheet, PDF
            └── ErrorBoundary.jsx  # "Something went wrong" fallback instead of a blank page
```

## Prerequisites

- Node.js 20 or newer (`node --version`) and npm
- Git
- A Railway account (free trial) — for hosting
- Postgres, only if you want to run it locally (optional — see below)

## Run locally

```bash
git clone <your-repo-url>
cd event-menu-website
npm install          # installs server + client (npm workspaces)
npm run build        # builds the React client into client/dist
npm start            # starts the server on http://localhost:3000
```

Local database options:

- **With Postgres (recommended, matches production):** run Postgres
  locally, create a database, and put its URL in a `.env` file
  (copy `.env.example` first):
  `DATABASE_URL=postgres://postgres:postgres@localhost:5432/event_menu`
- **Without Postgres:** set `DB_DRIVER=sqlite` and
  `DATABASE_FILE=./data.db` in `.env`. This uses Node's built-in SQLite
  engine and is only for local development — Railway always uses Postgres.

For front-end development with hot reload, run the Vite dev server in a
second terminal (`npm run dev:client`, http://localhost:5173). It proxies
`/api` to the Express server on port 3000.

## Deploy on Railway (step by step)

Railway is the recommended host: one service for the app, one managed
Postgres database, free trial credit to start. These steps assume the code
is in a GitHub repo.

1. **Push the code to GitHub.**
   Create a repo (e.g. `event-menu-website`) and push this folder to it.
2. **Create a Railway project.**
   At https://railway.app, New Project → **Deploy from GitHub repo** →
   pick your repo. Railway detects Node.js automatically.
3. **Add Postgres.**
   In the project, **+ New → Database → Add PostgreSQL**. Railway creates
   the database and a `DATABASE_URL` variable for services in the project.
4. **Connect the database to the app service.**
   Open the app service → **Variables** → **Add Reference** (or New
   Variable) → select the Postgres service's `DATABASE_URL`. (In newer
   Railway projects the variable is shared automatically once both are in
   the same project — if `DATABASE_URL` already appears in the service's
   variables, skip this step.)
5. **Check the build and start commands.**
   Railway should pick these up from `package.json`:
   - Build command: `npm run build` (builds the React client)
   - Start command: `npm start` (runs the Express server)
   If Railway asks, set them to exactly those values. No other variables
   are required. `PORT` is set by Railway automatically — do not set it
   yourself.
6. **Deploy.**
   Railway deploys on push. Watch the deploy logs until you see
   `Kittiyaal Ooty listening on port … (db driver: postgres)`. If the log says
   `db driver: sqlite`, `DATABASE_URL` is not reaching the service — go
   back to step 4.
7. **Get the public URL.**
   In the app service → **Settings → Networking → Generate Domain**.
   You get something like `https://event-menu-production.up.railway.app`.
   Open it — you should see the guest view ("Open your event link" — the
   home page lists no events; each event is reached only through its own
   guest link).
8. **(Optional) Custom domain.**
   In the same Networking section, **Custom Domain** → enter your domain
   (e.g. `menu.yourdomain.com`) → add the CNAME record Railway shows you
   at your DNS provider. Railway provisions HTTPS automatically.

### Cheaper database: Neon (free) instead of Railway Postgres

If you'd rather pay $0 for the database, use Neon instead of steps 3–4
above. The app reads the database from one variable (`DATABASE_URL`), so
no code changes are needed:

1. **Create a free Neon project** at https://neon.tech (no credit card).
   One project is enough for this app.
2. **Copy the connection string** from the Neon dashboard. Use the
   **pooled** connection string if it offers one — it handles many
   simultaneous sign-ups better.
3. **Paste it as `DATABASE_URL`** on the Railway app service
   (Variables → New Variable), then redeploy. Skip steps 3–4 above
   entirely — do not add Railway's Postgres plugin.

Two things to know: Neon sleeps after about 5 idle minutes, so the first
signup after a quiet spell takes a few seconds to wake the database up;
and the free tier holds 1 GB, with writes blocked past it — far more than
an event app needs. Keep the connection string secret: it is full access
to your database.

## How event links work (and how to send them)

- Every event gets a guest link: `https://your-site/?event=<random-token>`.
  The admin sees the link on the event's manage page after creating it, with
  a **Copy link** button. The token is a random 22-character reference
  generated when the event is created — the link contains no event name and
  no event number, so nobody can guess it or work through events one by
  one. Numeric event IDs are never used in guest links and cannot open an
  event: `/?event=1` shows nothing.
- **The link does nothing until the admin releases the event.** Before
  release it shows only "This event hasn't been released yet." After
  release it opens the balloon game for that event.
- Send the link to prospective attendees however you normally reach them:
  text message, WhatsApp, email, or a group chat. Anyone with the link can
  open it in a browser — no account, no app install.
- One link per event: send each event's own link to that event's guests.
  Guests only ever see the event in their link — there is no public
  listing of events on the home page.
- Admins manage events at the same site: click **Manage events** (the
  centered button below the logo), enter the email used to create the
  event, then unlock it with its PIN.

## Admin cheat sheet

- Create an event: **Manage events → enter your email → Show my events →
  Create a new event**. Set the event's own PIN at creation (min 4 chars).
  Set **Servings per person** if guests may take more than one serving
  (default 1); change it later from "Edit event details".
- Reuse a menu: in the create form, pick one of your previous events from
  "Copy a menu…", or on an existing event use "Copy a menu from one of
  your previous events".
- Release: open the event → **Release event (make it public)**. Lock it
  again any time to hide it.
- Sign-up sheet: open the event → **View sign-up sheet** (grouped by
  dish). **Download sign-up sheet (PDF)** saves a printable PDF. **Clear**
  next to a sign-up cancels it and puts that serving back on the menu.

## Environment variables

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | Yes on Railway | Postgres connection string. Set automatically by the Railway Postgres plugin. |
| `PORT` | No | Set by Railway automatically. Local default: `3000`. |
| `DB_DRIVER` | No | `postgres` (default) or `sqlite`. SQLite is a local-only fallback. |
| `DATABASE_FILE` | No | SQLite file path, only when `DB_DRIVER=sqlite`. Default `./data.db`. |

## API (for reference)

All under `/api` on the same origin. Admin routes need the event's PIN
(`pin` in the JSON body, or `?pin=` on GETs).

| Method & path | What it does |
|---|---|
| `GET /api/state?creatorEmail=` | Released events for that one creator email only — without a creator email, no events |
| `GET /api/public-event?token=` | One event by its share token, only if released — otherwise `not_released` (unknown token: `not_found`) |
| `POST /api/reserve` | Reserve a serving (`eventId, dishId, name, phone`, optional `email`) |
| `POST /api/events` | Create event (`name, creatorEmail, pin`, optional `copyFromEventId`, `servingsPerPerson` — default `1`) |
| `GET /api/admin/events?creatorEmail=` | Only that email's events |
| `GET /api/admin/copyable-events?creatorEmail=` | That email's previous events with dishes |
| `POST /api/admin/events/:id/verify-pin` | Check an event PIN |
| `GET /api/admin/events/:id?pin=` | Event + dishes for managing |
| `PATCH /api/admin/events/:id` | Edit event details (incl. `servingsPerPerson`) |
| `DELETE /api/admin/events/:id` | Delete event + dishes + sign-ups |
| `POST /api/admin/events/:id/release` | Release / lock |
| `POST /api/admin/events/:id/dishes` | Add a dish (`name, totalServings`, optional `description, floatSpeed` — `normal`/`fast`/`very_fast`, default `normal`) |
| `PATCH /api/admin/dishes/:id` | Edit a dish (servings never below reserved; `floatSpeed` validated the same way) |
| `DELETE /api/admin/dishes/:id` | Delete a dish |
| `POST /api/admin/events/:id/copy-menu` | Copy a menu from your own previous event |
| `GET /api/admin/events/:id/signup-sheet?pin=` | Sign-up sheet JSON, grouped by dish |
| `GET /api/admin/events/:id/signup-sheet.pdf?pin=` | Sign-up sheet PDF download |
| `POST /api/admin/reservations/:id/clear` | Clear a sign-up, freeing its serving |

## Troubleshooting

- **"The web client has not been built yet"** — run `npm run build`
  (Railway runs it as the build command; make sure the build command is
  set to `npm run build`).
- **Log says `db driver: sqlite` on Railway** — `DATABASE_URL` isn't set
  on the service. Attach the Postgres plugin / reference its
  `DATABASE_URL` variable (step 4 above) and redeploy.
- **"Incorrect PIN"** — each event has its own PIN, set at creation.
  There is no reset: keep the PIN somewhere safe when you create an event.
- **A guest link shows "not yet released"** — the admin hasn't released
  that event yet. Release it from the admin panel.
- **"This phone number already has a reservation…"** — one person can
  only hold up to the event's servings-per-person servings (default 1),
  counted by phone number across all dishes. The guest can ask the admin
  to clear one of their existing sign-ups, or the admin can raise the
  event's servings per person from "Edit event details".

## Security notes

- Admin access is a 4+ character PIN per event, stored as a salted scrypt
  hash. It keeps casual visitors out; it is not a substitute for real
  authentication if you need strong access control.
- PINs travel in request bodies/query strings over HTTPS on Railway.
  Don't share an event's PIN with guests — only the guest link.
- Keep `DATABASE_URL` secret: it is full access to your database. Never
  commit a real `.env` file.
