# 🎄 Chris Mom – Chris Child

Our office Christmas game, as a small web app with **Google (Gmail) sign-in** and a Christmas theme.

**How the game works**

1. Everyone signs in with their Google account and joins the game with the organiser's code.
2. Each player writes a wishlist.
3. The organiser draws the names. Every player becomes the secret **Chris Mom** of one **Chris Child**.
4. All season, Chris Moms send anonymous messages and leave small gifts. Chris Children can reply without knowing who their Chris Mom is.
5. **Tasks.** Each Chris Mom gives tasks to their Chris Child, for example "Sing a Christmas song in the morning meeting".
   - Tasks appear on the **task board**, which everyone can see. The board shows who each task is for, but never who gave it.
   - New tasks are under **Pending**. When a task is done, the organiser clicks **Mark completed** and it moves to **Done**.
6. Before reveal day, each player guesses who their Chris Mom is.
7. **On the reveal day** set for the game, everyone automatically sees their Chris Mom. The organiser can also reveal earlier.
   - The app shows who was whose Chris Mom and who guessed right.

The draw makes one circle. Nobody draws themselves, and no two people draw each other, so A→B and B→A never happens.

The server never sends anyone the name of their own Chris Mom before the reveal, not even to the organiser.

## Run it

You need Node.js 22.9 or later.

```bash
cd chris-mom-chris-child
npm install       # once: the Postgres driver and PGlite
npm test          # the game, the secrecy and the security checks
npm run dev       # try it on this computer with "test sign-in" (no Google needed)
```

Open http://localhost:3000.

With `npm run dev`, the sign-in page has a **Test sign-in** box: type any email and name. To play as several people, use a few browser profiles or private windows.

Test sign-in works only on the computer running the app. **Never use `npm run dev` for the real game.**

## The database

The game is stored in **PostgreSQL**. The tables are in `src/store.js` and are created automatically on the first start.

| `DATABASE_URL` in `.env` | The app uses |
|---|---|
| set, e.g. `postgres://chrismom:<password>@localhost:5432/chrismom` | that PostgreSQL database: your local one, or Neon on Vercel |
| empty | **PGlite**: real PostgreSQL inside Node, saved in `data/pglite`. Nothing to install. |

### Use your local PostgreSQL

Create a user and a database for the game once. Use your own `postgres` password when psql asks for it:

```cmd
"C:\Program Files\PostgreSQL\17\bin\psql.exe" -h localhost -U postgres -c "create role chrismom login password 'choose-a-password'" -c "create database chrismom owner chrismom" -c "create database chrismom_test owner chrismom"
```

Then add these lines to `.env`:

```
DATABASE_URL=postgres://chrismom:choose-a-password@localhost:5432/chrismom
TEST_DATABASE_URL=postgres://chrismom:choose-a-password@localhost:5432/chrismom_test
```

Run `npm run dev`. The first line it prints says which database it uses. `npm test` then runs on `chrismom_test`, which it empties each time, so never point TEST_DATABASE_URL at the real game.

## Set up Google sign-in (for the real game)

1. Go to https://console.cloud.google.com/ and create a project (or pick one), for example "Chris Mom".
2. Open **APIs & Services → OAuth consent screen**:
   - **User type:** choose *Internal* if everyone uses your Google Workspace domain, or *External* for any Gmail address.
   - Fill in the app name and a support email, then save.
   - For *External*, add the players as test users, or publish the app.
3. Open **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - **Application type:** *Web application*.
   - **Authorized JavaScript origins:** the address people will open, for example `http://localhost:3000`, and your real address such as `https://chrismom.yourcompany.com`.
   - Click Create and copy the **Client ID** (it ends in `.apps.googleusercontent.com`).
4. In this folder, copy `.env.example` to `.env` and set:
   ```
   GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
   ALLOWED_DOMAIN=yourcompany.com      # optional: only this email domain may sign in
   ```
5. Run `npm start` and open the address. The **Sign in with Google** button appears.

The app uses only the Client ID. There is no client secret to keep. After someone signs in, the server checks the Google token with Google (audience, issuer, expiry, verified email) and sets a signed, HttpOnly login cookie for 30 days.

## Put it on Vercel

1. **Database.** Create a free database at https://neon.tech and copy its connection string (`postgres://…neon.tech/…?sslmode=require`).
2. **Code.** Push this folder to its own GitHub repository. `.env`, `data/` and `node_modules/` stay out (see `.gitignore`).
3. **Vercel project.** On https://vercel.com, click **Add New → Project** and import the repository. Leave the framework as "Other" and keep the default build settings.
4. **Environment variables** (Project → Settings → Environment Variables):
   - `DATABASE_URL`: the Neon connection string
   - `GOOGLE_CLIENT_ID`: from "Set up Google sign-in" above
   - `ALLOWED_DOMAIN`: optional
5. **Deploy.** Then add the Vercel address (e.g. `https://chris-mom.vercel.app`) to the Google client's **Authorized JavaScript origins**.

On Vercel, the page is served from `public/` and every `/api/*` call goes to `api/index.js` (see `vercel.json`). The login cookie is sent only over https. The cookie-signing secret is made once and kept in the database, unless you set `SESSION_SECRET`.

## Or on your own server

Run `npm start` on any machine with Node.js 22.9 or later, behind https, with `DATABASE_URL` and `SECURE_COOKIE=1` in `.env`.

| Setting (`.env`) | What it does |
|---|---|
| `PORT` | Port to listen on (default 3000) |
| `DATABASE_URL` | PostgreSQL connection; empty = PGlite in `data/pglite` |
| `TEST_DATABASE_URL` | A database `npm test` may wipe; empty = PGlite in memory |
| `GOOGLE_CLIENT_ID` | Google OAuth Web client ID (required for real sign-in) |
| `ALLOWED_DOMAIN` | Only emails `@this-domain` may sign in (optional) |
| `SESSION_SECRET` | Signs the login cookie; if empty, a random one is kept in the database |
| `SECURE_COOKIE` | `1` when served over https (automatic on Vercel) |

## Organiser's guide

1. **Start a new game.** Give it a name, an optional gift budget and an optional reveal day.
2. **Invite the team.** Click **Copy invite link** and paste it in the team chat. People can also type the 6-letter code.
3. **Wait for everyone to join.** You can remove someone before the draw.
4. **Draw names.** You need at least 3 players. Joining closes after the draw.
   - **Late joiner:** click **Reopen joining**, let them join with the code, then draw again.
   - **Redraw names** gives everyone new pairs.
   - Both clear the current pairs, messages, guesses and tasks, so do them early.
5. **Tasks.** Chris Moms give tasks; you click **Mark completed** on the task board when a task is done.
6. **Reveal day.** The game reveals itself on the day you set, or click **Reveal everyone** earlier. Messages, tasks and guesses close.

You are a player too: you get a Chris Child like everyone else, and you can't see anyone's pairs before the reveal.

## Files

```
server.js          the web server (static files + JSON API); also used by Vercel
api/index.js       the Vercel function: every /api/* call
vercel.json        sends /api/* to api/index.js
src/api.js         the game API and what each player may see
src/store.js       the PostgreSQL tables, and the connection (pg or PGlite)
src/auth.js        Google sign-in check and the signed login cookie
src/game.js        drawing the pairs, invite codes
src/http.js        JSON body reading (JSON only: blocks cross-site form posts)
public/            the Christmas-themed page (index.html, style.css, app.js)
test/              end-to-end tests (npm test)
```
"# Chris-mom-chris-child" 
