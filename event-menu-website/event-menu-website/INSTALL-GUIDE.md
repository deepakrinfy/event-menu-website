# Install Guide — Kittiyaal Ooty website

This guide takes you from zero to a live website, one small step at a
time. You do not need to know how to code. If a word is new, it is
explained the first time it appears.

**Words you will see:**

- **Website** — pages you open in a browser, like any other site.
- **Hosting** — putting your website on a computer that stays on all the
  time so other people can open it. That computer is called a **server**.
- **Database** — a place where the website saves things, like your events,
  dishes, and sign-ups. It is like a notebook the website writes in.
- **GitHub** — a free website that stores code (the files that make up
  your website) so other services can read them.
- **Railway** — a service that takes your code from GitHub and puts your
  website on the internet for you.
- **Neon** — a free service that gives you a database on the internet.
- **Repository** (or **repo**) — a folder on GitHub that holds your code.
- **Deploy** — the act of putting your website live on the internet.
- **DATABASE_URL** — one line of text that tells the website where your
  database lives. Think of it as the address of the database.
- **PIN** — a short secret number you pick, like a password, that lets
  only you manage an event.

---

## Part 1 — What you need before you start

1. Get a computer with internet.
2. Make sure you have the Kittiyaal Ooty code on your computer. It is a
   folder named `event-menu-website`. If you were sent it as a zip file
   (a single file that holds a whole folder squeezed smaller), open the
   zip to unpack the folder.
3. Create a free GitHub account at https://github.com. Click **Sign up**
   and follow the steps.
4. Create a free Railway account at https://railway.app. Click **Login**
   and choose **Login with GitHub**, then allow Railway to connect to
   your GitHub account.
5. Create a free Neon account at https://neon.tech. Click **Sign up**
   and follow the steps. No credit card is needed.

---

## Part 2 — Put the code on GitHub

Railway can only read your code if it is on GitHub, so do this first.

1. Open https://github.com and sign in.
2. Click the **+** button at the top right.
3. Click **New repository**.
4. Type `event-menu-website` as the repository name.
5. Leave everything else as it is.
6. Click **Create repository**.
7. On the new empty repository page, click **uploading an existing file**.
8. Open the `event-menu-website` folder on your computer.
9. Select all the files and folders inside it and drag them into the
   GitHub upload box. (Do not drag the outer folder itself — drag what
   is inside it.)
10. Wait for the upload to finish.
11. Click **Commit changes** at the bottom of the page.

Your code is now on GitHub.

---

## Part 3 — Create the free Neon database

1. Open https://neon.tech and sign in.
2. Click **Create project**.
3. Give the project any name, for example `event-menu`.
4. Leave the other settings as they are.
5. Click **Create project**.
6. A box will appear with connection details. Find the connection
   string. It is one long line of text that starts with
   `postgres://`.
7. If you see a choice between two connection strings, pick the one
   marked **Pooled**. (Pooled means it handles many people signing up
   at the same time better.)
8. Click the copy button next to the connection string to copy it.
9. Paste it somewhere safe for a minute, like a notes app. You will
   need it in Part 5. Keep it secret — it is full access to your
   database, like a master key. Never post it in a group chat.

---

## Part 4 — Put the site on Railway

1. Open https://railway.app and sign in.
2. Click **New Project**.
3. Click **Deploy from GitHub repo**.
4. Pick the `event-menu-website` repository you made in Part 2.
5. Railway will start setting up your site. Wait for it to finish.
6. Click on the service Railway just created (it will have the name of
   your repository).
7. Click **Settings**.
8. Find **Build Command** and make sure it says exactly this:
   `npm run build`
9. Find **Start Command** and make sure it says exactly this:
   `npm start`
10. If either one says something different, change it to the value
    above and save.

---

## Part 5 — Tell Railway where the database is

The website needs the DATABASE_URL from Part 3 so it can find your
database.

1. In Railway, stay on your app service (the one from Part 4).
2. Click **Variables**.
3. Click **New Variable**.
4. For the name, type exactly this: `DATABASE_URL`
5. For the value, paste the connection string you copied from Neon in
   Part 3.
6. Click **Add** (or **Save**).
7. Railway will restart your site with the new setting. Wait for the
   deploy to finish.
8. Click **Deployments** and then click the newest deployment to see
   its log (a list of messages about what the site is doing).
9. Look for a line that says
   `Kittiyaal Ooty listening on port … (db driver: postgres)`.
10. If the line says `db driver: sqlite` instead, the DATABASE_URL did
    not reach the site. Go back to step 2 and check the variable name
    and value, then redeploy.

---

## Part 6 — Open your live site

1. In Railway, stay on your app service.
2. Click **Settings**.
3. Click **Networking**.
4. Click **Generate Domain**.
5. Railway gives you a web address, something like
   `https://event-menu-production.up.railway.app`.
6. Click the address to open your site in the browser.
7. You should see the words "Kittiyaal Ooty" and the message "Open your event
   link". The home page lists no events — each event is reached only
   through its own guest link. That is normal.

Your website is live.

---

## Part 7 — Create your first event

1. Open your live site.
2. Click **Manage events** below the logo.
3. Type the email address you want to use for your events.
4. Click **Show my events**.
5. Click **Create a new event**.
6. Type the event name, for example `Diwali Potluck`.
7. Pick a date if you want one.
8. Type a location if you want one.
9. Pick an **Admin PIN** for this event. It must be at least 4
   characters long. Write it down somewhere safe — you need it every
   time you manage this event. Do not share it with guests.
10. Set **Servings per person** — how many servings one guest may sign
    up for across all the dishes (1 by default). Guests are counted by
    their phone number, so `+1 (412) 555-0134` and `412-555-0134` count
    as the same person. You can change this later from "Edit event
    details".
11. Click **Create event**.
12. The page shows a guest link for your event. This is a random,
    unguessable link the app made for you. Do not share it yet.
13. Add dishes: type a dish name, a short description if you want one,
    and how many servings of that dish there are. Pick a **Float speed**
    for the dish too — Normal, Fast, or Very fast. Very fast balloons
    rise in 1.7–2.9 seconds, so they are much harder to shoot.
    You can change the speed later from the dropdown next to the dish.
14. Click **Add dish**.
15. Repeat steps 13–14 for each dish.
16. When the menu is ready, click **Release event (make it public)**.
    Until you do this, the link shows nothing to guests.

---

## Part 8 — Share the event link

1. In the Admin area, open your event (unlock it with its PIN).
2. Find the line that says **Guest link**.
3. Click **Copy link**.
4. Send the link to your guests however you normally reach them: text
   message, WhatsApp, email, or a group chat.
5. Anyone with the link can open it in a browser. They do not need an
   account and they do not need to install anything.
6. The link is a long mix of random letters and numbers. It does not
   contain the event name, and it is not a simple number like 1, 2, or
   3 — so nobody can guess it or work through your events one by one.
   Only people you send it to can open that event.
7. Send each event its own link. Do not mix them up.
8. Never share the event PIN with guests. The PIN is only for you, the
   admin.
9. Guests sign up by firing the cannon at a balloon — that is
   the only way to reserve. The "See the menu as a list" view shows the
   menu (with each dish's servings left) but has no
   reserve button.

---

## If something goes wrong

- **The Railway deploy fails.**
  Open the deploy log and look for the last red error line. Most of
  the time the build or start command is wrong. Check that the Build
  Command is `npm run build` and the Start Command is `npm start`
  (Part 4, steps 8–9), then redeploy.
- **The log says `db driver: sqlite`.**
  The DATABASE_URL is not reaching the site. Go to the service's
  **Variables** tab and check that a variable named exactly
  `DATABASE_URL` exists and holds your Neon connection string, then
  redeploy (Part 5, steps 2–7).
- **The site opens but shows "Open your event link".**
  That is by design: the home page lists no events. Each event is
  reached only through its own guest link. Create an event and share
  its link (Part 7, step 16; Part 8).
- **A guest link says "This event hasn't been released yet."**
  The event is still locked. Open it in the Admin area and click
  **Release event (make it public)**.
- **A guest link shows nothing at all.**
  Check that you copied the whole link — it is long, and missing the
  last few characters breaks it. Copy it again with the **Copy link**
  button instead of typing it.
- **The first visit is slow.**
  Neon goes to sleep after about 5 quiet minutes. The first visit
  after that takes a few seconds to wake the database up. Later visits
  are fast. This is normal on the free plan.
- **"Incorrect PIN" when managing an event.**
  Each event has its own PIN, set when the event was created. Make
  sure you are using the PIN for that event, not another event's PIN.
- **Railway cannot see my GitHub repository.**
  In Railway, disconnect and reconnect GitHub (your profile picture →
  Account Settings → GitHub), and make sure Railway is allowed to see
  the repository. Then try deploying again.
- **"This phone number already has a reservation" when signing up.**
  One person can only hold up to the event's servings per person
  (1 by default), counted by phone number across all dishes. That is
  by design — the admin can clear one of the person's sign-ups, or
  raise the event's servings per person from "Edit event details".

---

## Checklist

- [ ] I have free GitHub, Railway, and Neon accounts.
- [ ] The code is uploaded to a GitHub repository named
      `event-menu-website`.
- [ ] I created a free Neon project and copied the pooled connection
      string.
- [ ] I deployed the repository on Railway.
- [ ] The Build Command is `npm run build` and the Start Command is
      `npm start`.
- [ ] I set the `DATABASE_URL` variable on Railway to my Neon
      connection string.
- [ ] The deploy log says `db driver: postgres`.
- [ ] I opened the live site from the domain Railway generated.
- [ ] I created my first event with its own admin PIN.
- [ ] I added dishes with servings.
- [ ] I released the event.
- [ ] I copied the guest link and shared it with guests.
- [ ] I did NOT share the admin PIN with guests.
