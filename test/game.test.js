import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server.js";
import { drawPairs } from "../src/game.js";

// With TEST_DATABASE_URL set (in .env or the shell), the tests run on that real PostgreSQL database, emptied first.
// Without it, each test gets a fresh PGlite (PostgreSQL in WebAssembly) in memory.
const TEST_DB = process.env.TEST_DATABASE_URL || "";
const TABLES = ["tasks", "guesses", "messages", "pairs", "members", "games", "users", "settings"];

/** Starts the app on a free port with test sign-in, on an empty database. */
async function start(extra = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "chrismom-"));
  const clock = { day: "2026-12-01" }; // the server's "today", moved by the tests
  const config = { port: 0, googleClientId: "", allowedDomain: "", devLogin: true, sessionSecret: "test-secret", secureCookie: false, dataDir, today: () => clock.day, ...extra };
  if (TEST_DB) config.databaseUrl = TEST_DB;
  else config.pglite ??= "memory";
  const server = createApp(config);
  const { store } = await server.handler.ready();
  if (TEST_DB) await store.exec(`truncate ${TABLES.join(", ")} cascade`);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    dataDir,
    clock,
    store,
    close: async () => {
      await new Promise((r) => server.close(r));
      await server.handler.close();
    },
  };
}

test(`database engine: ${TEST_DB ? "PostgreSQL (TEST_DATABASE_URL)" : "PGlite in memory"}`, () => {});

/** A browser for one person: keeps their cookie. */
function client(base) {
  let cookie = "";
  async function call(method, url, body, headers = {}) {
    const res = await fetch(base + url, {
      method,
      headers: { "content-type": "application/json", cookie, ...headers },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return { status: res.status, data: await res.json() };
  }
  return {
    call,
    async login(email, name) {
      const r = await call("POST", "/api/auth/dev", { email, name });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      return r.data.user;
    },
  };
}

test("drawPairs: one circle, nobody draws themselves, no two draw each other", () => {
  for (let n = 3; n <= 30; n++) {
    const people = Array.from({ length: n }, (_, i) => `p${i}@x.com`);
    const pairs = drawPairs(people);
    assert.equal(Object.keys(pairs).length, n);
    assert.equal(new Set(Object.values(pairs)).size, n, "every player is someone's child exactly once");
    // walking the circle from anyone visits everyone
    let at = people[0];
    const seen = new Set();
    for (let i = 0; i < n; i++) {
      assert.notEqual(pairs[at], at);
      assert.notEqual(pairs[pairs[at]], at, "no A -> B -> A");
      seen.add(at);
      at = pairs[at];
    }
    assert.equal(seen.size, n);
  }
  assert.throws(() => drawPairs(["a@x.com", "b@x.com"]), /at least 3/);
});

test("a whole game: join, wishlist, draw, anonymous chat, guess, reveal", async () => {
  const app = await start();
  try {
    const names = ["Asha", "Bala", "Chitra", "Dev"];
    const players = names.map(() => client(app.base));
    const emails = names.map((n) => `${n.toLowerCase()}@example.com`);
    for (let i = 0; i < names.length; i++) await players[i].login(emails[i], names[i]);
    const [owner] = players;

    // signed out: refused
    assert.equal((await client(app.base).call("GET", "/api/games")).status, 401);

    // create and join
    const created = await owner.call("POST", "/api/games", { name: "Office Xmas", budget: "₹300", exchangeDate: "2026-12-24" });
    assert.equal(created.status, 200);
    const id = created.data.game.id;
    let v = (await owner.call("GET", `/api/games/${id}`)).data;
    const code = v.game.code;
    assert.match(code, /^[A-Z2-9]{6}$/);

    // too few players to draw
    await players[1].call("POST", "/api/join", { code: code.toLowerCase() });
    assert.equal((await owner.call("POST", `/api/games/${id}/draw`)).status, 409);
    for (const p of players.slice(2)) assert.equal((await p.call("POST", "/api/join", { code })).status, 200);

    // an outsider cannot see the game, and only the organiser can draw
    const outsider = client(app.base);
    await outsider.login("eve@example.com", "Eve");
    assert.equal((await outsider.call("GET", `/api/games/${id}`)).status, 404);
    assert.equal((await players[1].call("POST", `/api/games/${id}/draw`)).status, 403);

    // wishlists
    for (let i = 0; i < players.length; i++) await players[i].call("PUT", `/api/games/${id}/wishlist`, { wishlist: `${names[i]} likes cake` });

    // draw
    v = (await owner.call("POST", `/api/games/${id}/draw`)).data;
    assert.equal(v.game.status, "drawn");
    assert.equal((await outsider.call("POST", "/api/join", { code })).status, 409, "no joining after the draw");

    // a late joiner: the organiser reopens joining, the late player joins, then the organiser draws again
    assert.equal((await players[1].call("POST", `/api/games/${id}/reopen`)).status, 403);
    assert.equal((await owner.call("POST", `/api/games/${id}/reopen`)).data.game.status, "open");
    assert.equal((await outsider.call("POST", "/api/join", { code })).status, 200);
    assert.equal((await owner.call("DELETE", `/api/games/${id}/members/eve%40example.com`)).data.members.length, 4);
    v = (await owner.call("POST", `/api/games/${id}/draw`)).data;
    assert.equal(v.game.status, "drawn");

    const views = [];
    for (const p of players) views.push((await p.call("GET", `/api/games/${id}`)).data);
    const childOf = Object.fromEntries(views.map((x, i) => [emails[i], x.child.email]));
    assert.equal(new Set(Object.values(childOf)).size, 4);
    for (const [mom, child] of Object.entries(childOf)) assert.notEqual(mom, child);
    // each sees their child's wishlist
    for (const x of views) assert.equal(x.child.wishlist, `${names[emails.indexOf(x.child.email)]} likes cake`);

    // secrecy: before the reveal nothing in a view says who your Chris Mom is
    for (const x of views) {
      assert.equal(x.reveal, null);
      assert.ok(!("mom" in x));
    }

    // Asha writes to her child; the child sees it as from "mom", with no sender
    const ashaChild = emails.indexOf(childOf[emails[0]]);
    await owner.call("POST", `/api/games/${id}/messages`, { to: "child", text: "Check your desk 🎁" });
    const childView = (await players[ashaChild].call("GET", `/api/games/${id}`)).data;
    assert.deepEqual(Object.keys(childView.chat.mom[0]).sort(), ["at", "mine", "text"]);
    assert.equal(childView.chat.mom[0].text, "Check your desk 🎁");
    assert.equal(childView.chat.mom[0].mine, false);
    assert.ok(!JSON.stringify(childView.chat).includes(emails[0]), "the message carries no sender");

    // the child replies to their (unknown) Chris Mom; Asha sees it in her chat with her child
    await players[ashaChild].call("POST", `/api/games/${id}/messages`, { to: "mom", text: "Thank you!" });
    const ashaView = (await owner.call("GET", `/api/games/${id}`)).data;
    assert.deepEqual(ashaView.chat.child.map((m) => [m.mine, m.text]), [[true, "Check your desk 🎁"], [false, "Thank you!"]]);
    // a third player sees neither message
    const third = [0, 1, 2, 3].find((i) => i !== 0 && i !== ashaChild && childOf[emails[i]] !== emails[0]);
    if (third !== undefined) {
      const t = (await players[third].call("GET", `/api/games/${id}`)).data;
      assert.ok(!JSON.stringify(t.chat).includes("Check your desk"));
    }

    // guesses: everyone guesses right except player 1
    const momOf = Object.fromEntries(Object.entries(childOf).map(([m, c]) => [c, m]));
    for (let i = 0; i < players.length; i++) {
      const right = momOf[emails[i]];
      const guess = i === 1 ? emails.find((e) => e !== right && e !== emails[1]) : right;
      assert.equal((await players[i].call("POST", `/api/games/${id}/guess`, { email: guess })).status, 200);
    }
    assert.equal((await players[2].call("POST", `/api/games/${id}/guess`, { email: emails[2] })).status, 400, "cannot guess yourself");

    // reveal (organiser only)
    assert.equal((await players[1].call("POST", `/api/games/${id}/reveal`)).status, 403);
    v = (await owner.call("POST", `/api/games/${id}/reveal`)).data;
    assert.equal(v.game.status, "revealed");
    assert.equal(v.reveal.pairs.length, 4);
    for (let i = 0; i < players.length; i++) {
      const r = (await players[i].call("GET", `/api/games/${id}`)).data.reveal;
      assert.equal(r.myMom.email, momOf[emails[i]]);
      assert.equal(r.guessedRight, i !== 1);
    }
    assert.equal((await owner.call("POST", `/api/games/${id}/messages`, { to: "child", text: "late" })).status, 409);

    // it is all in the database
    const [row] = await app.store.query("select status from games where id = $1", [id]);
    assert.equal(row.status, "revealed");
    const [{ n }] = await app.store.query("select count(*)::int as n from pairs where game_id = $1", [id]);
    assert.equal(n, 4);
  } finally {
    await app.close();
  }
});

test("a game survives a restart (PGlite saved on disk)", { skip: Boolean(TEST_DB) }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "chrismom-disk-"));
  let app = await start({ dataDir, pglite: "disk" });
  const p = client(app.base);
  await p.login("keep@example.com", "Keep");
  const id = (await p.call("POST", "/api/games", { name: "Saved" })).data.game.id;
  await app.close();

  app = await start({ dataDir, pglite: "disk" });
  try {
    const q = client(app.base);
    await q.login("keep@example.com", "Keep");
    assert.equal((await q.call("GET", `/api/games/${id}`)).data.game.name, "Saved");
  } finally {
    await app.close();
  }
});

test("two draws at the same moment give one consistent set of pairs", async () => {
  const app = await start();
  try {
    const people = ["a", "b", "c", "d", "e"].map((x) => ({ c: client(app.base), email: `${x}@x.com` }));
    for (const p of people) await p.c.login(p.email, p.email[0].toUpperCase());
    const owner = people[0].c;
    const id = (await owner.call("POST", "/api/games", { name: "Race" })).data.game.id;
    const code = (await owner.call("GET", `/api/games/${id}`)).data.game.code;
    for (const p of people.slice(1)) await p.c.call("POST", "/api/join", { code });
    const results = await Promise.all([1, 2, 3].map(() => owner.call("POST", `/api/games/${id}/draw`)));
    for (const r of results) assert.equal(r.status, 200);
    const rows = await app.store.query("select mom, child from pairs where game_id = $1", [id]);
    assert.equal(rows.length, 5);
    assert.equal(new Set(rows.map((r) => r.child)).size, 5);
  } finally {
    await app.close();
  }
});

test("security: JSON only (no cross-site forms), forged cookies refused, domain limit", async () => {
  const app = await start({ allowedDomain: "thinkcove.com" });
  try {
    const p = client(app.base);
    assert.equal((await p.call("POST", "/api/auth/dev", { email: "x@gmail.com" })).status, 403, "other domains refused");
    await p.login("santa@thinkcove.com", "Santa");
    // a signed-in person's browser posting a cross-site HTML form (it carries the cookie, but cannot send JSON)
    assert.equal((await p.call("POST", "/api/games", { name: "x" }, { "content-type": "application/x-www-form-urlencoded" })).status, 415);
    const forged = Buffer.from(JSON.stringify({ e: "santa@thinkcove.com", x: Date.now() + 1e9 })).toString("base64url");
    const r = await fetch(`${app.base}/api/me`, { headers: { cookie: `cm_session=${forged}.bad` } });
    assert.equal(r.status, 401);
    // Google sign-in without a client ID says so plainly
    assert.equal((await p.call("POST", "/api/auth/google", { credential: "x" })).status, 400);
  } finally {
    await app.close();
  }
});

test("organiser can remove players before the draw; players can leave; delete removes everything", async () => {
  const app = await start();
  try {
    const [a, b, c] = [client(app.base), client(app.base), client(app.base)];
    await a.login("a@x.com", "A");
    await b.login("b@x.com", "B");
    await c.login("c@x.com", "C");
    const id = (await a.call("POST", "/api/games", { name: "G" })).data.game.id;
    const code = (await a.call("GET", `/api/games/${id}`)).data.game.code;
    await b.call("POST", "/api/join", { code });
    await c.call("POST", "/api/join", { code });
    assert.equal((await b.call("DELETE", `/api/games/${id}/members/c%40x.com`)).status, 403, "only the organiser removes others");
    assert.equal((await a.call("DELETE", `/api/games/${id}/members/c%40x.com`)).data.members.length, 2);
    assert.equal((await b.call("DELETE", `/api/games/${id}/members/b%40x.com`)).data.left, true);
    assert.equal((await a.call("DELETE", `/api/games/${id}/members/a%40x.com`)).status, 409, "the organiser cannot leave");
    assert.equal((await a.call("DELETE", `/api/games/${id}`)).data.deleted, true);
    assert.equal((await a.call("GET", `/api/games/${id}`)).status, 404);
  } finally {
    await app.close();
  }
});

test("tasks: the Chris Mom gives, everyone sees the board without the giver, the organiser marks done; reveal day reveals", async () => {
  const app = await start();
  try {
    const names = ["Org", "Bala", "Chitra", "Dev"];
    const emails = names.map((n) => `${n.toLowerCase()}@example.com`);
    const players = names.map(() => client(app.base));
    for (let i = 0; i < names.length; i++) await players[i].login(emails[i], names[i]);
    const [owner] = players;

    // a reveal day in the past is refused; the next day is fine
    assert.equal((await owner.call("POST", "/api/games", { name: "G", exchangeDate: "2026-11-30" })).status, 400);
    const id = (await owner.call("POST", "/api/games", { name: "G", exchangeDate: "2026-12-24" })).data.game.id;
    const code = (await owner.call("GET", `/api/games/${id}`)).data.game.code;
    for (const p of players.slice(1)) await p.call("POST", "/api/join", { code });

    // no tasks before the draw
    assert.equal((await players[1].call("POST", `/api/games/${id}/tasks`, { text: "x" })).status, 409);
    await owner.call("POST", `/api/games/${id}/draw`);

    // Bala gives a task to his Chris Child
    const bala = (await players[1].call("GET", `/api/games/${id}`)).data;
    const child = bala.child;
    let v = (await players[1].call("POST", `/api/games/${id}/tasks`, { text: "Sing Jingle Bells at 10am" })).data;
    assert.equal(v.tasks.given.length, 1);
    assert.equal(v.tasks.given[0].status, "pending");
    const taskId = v.tasks.given[0].id;

    // every player sees it on the board, for the child, with no giver anywhere in what they get
    for (let i = 0; i < players.length; i++) {
      const x = (await players[i].call("GET", `/api/games/${id}`)).data;
      assert.equal(x.tasks.all.length, 1);
      assert.equal(x.tasks.all[0].child.email, child.email);
      assert.equal(x.tasks.all[0].text, "Sing Jingle Bells at 10am");
      assert.ok(!JSON.stringify(x.tasks.all).includes(emails[1]), "the board never says who gave the task");
      if (emails[i] === child.email) {
        assert.deepEqual(Object.keys(x.tasks.mine[0]).sort(), ["createdAt", "doneAt", "id", "status", "text"]);
      } else if (i !== 1) {
        assert.equal(x.tasks.given.length, 0);
      }
    }

    // only the organiser marks it; only the giver can take a pending task back
    const other = players.findIndex((_, i) => i !== 0 && i !== 1);
    assert.equal((await players[1].call("POST", `/api/games/${id}/tasks/${taskId}/status`, { status: "done" })).status, 403);
    assert.equal((await players[other].call("DELETE", `/api/games/${id}/tasks/${taskId}`)).status, 403);
    v = (await owner.call("POST", `/api/games/${id}/tasks/${taskId}/status`, { status: "done" })).data;
    assert.equal(v.tasks.all[0].status, "done");
    assert.ok(v.tasks.all[0].doneAt);
    assert.equal((await players[1].call("DELETE", `/api/games/${id}/tasks/${taskId}`)).status, 409, "a done task cannot be taken back");
    v = (await owner.call("POST", `/api/games/${id}/tasks/${taskId}/status`, { status: "pending" })).data;
    assert.equal(v.tasks.all[0].status, "pending");
    v = (await players[1].call("DELETE", `/api/games/${id}/tasks/${taskId}`)).data;
    assert.equal(v.tasks.all.length, 0);

    // the day before the reveal: still secret. On the reveal day: everyone sees their Chris Mom, without the organiser
    app.clock.day = "2026-12-23";
    assert.equal((await players[2].call("GET", `/api/games/${id}`)).data.reveal, null);
    app.clock.day = "2026-12-24";
    const games = (await players[2].call("GET", "/api/games")).data.games;
    assert.equal(games[0].status, "revealed");
    const r = (await players[2].call("GET", `/api/games/${id}`)).data;
    assert.equal(r.game.status, "revealed");
    assert.ok(r.reveal.myMom.email);
    assert.equal((await players[1].call("POST", `/api/games/${id}/tasks`, { text: "late" })).status, 409);
  } finally {
    await app.close();
  }
});

test("signup and login: passwords, duplicate check, domain limit, legacy dev user upgrade", async () => {
  const app = await start({ devLogin: false });
  try {
    const p = client(app.base);

    // validation
    assert.equal((await p.call("POST", "/api/auth/signup", { name: "", email: "elf@x.com", password: "secret1" })).status, 400);
    assert.equal((await p.call("POST", "/api/auth/signup", { name: "Elf", email: "not-an-email", password: "secret1" })).status, 400);
    assert.equal((await p.call("POST", "/api/auth/signup", { name: "Elf", email: "elf@x.com", password: "123" })).status, 400);

    // sign up once
    const up = await p.call("POST", "/api/auth/signup", { name: "Buddy Elf", email: "Buddy@X.com", password: "candy-cane" });
    assert.equal(up.status, 200);
    assert.deepEqual(up.data.user, { email: "buddy@x.com", name: "Buddy Elf", picture: "" });
    assert.equal((await p.call("GET", "/api/me")).status, 200);

    // duplicate sign up refused
    const p2 = client(app.base);
    assert.equal((await p2.call("POST", "/api/auth/signup", { name: "Other", email: "buddy@x.com", password: "other-password" })).status, 409);

    // wrong password and unknown email refused
    assert.equal((await p2.call("POST", "/api/auth/login", { email: "buddy@x.com", password: "wrong" })).status, 401);
    assert.equal((await p2.call("POST", "/api/auth/login", { email: "nobody@x.com", password: "candy-cane" })).status, 401);

    // log out and log back in with email + password
    assert.equal((await p.call("POST", "/api/auth/logout")).status, 200);
    assert.equal((await p.call("GET", "/api/me")).status, 401);
    const inRes = await p.call("POST", "/api/auth/login", { email: "buddy@x.com", password: "candy-cane" });
    assert.equal(inRes.status, 200);
    assert.equal(inRes.data.user.name, "Buddy Elf");
    assert.equal((await p.call("GET", "/api/me")).status, 200);

    // legacy passwordless row (e.g., created previously in --dev mode) can set a password via sign up
    await app.store.query("insert into users (email, name) values ($1, $2)", ["legacy@x.com", "Old Dev"]);
    const legacy = client(app.base);
    assert.equal((await legacy.call("POST", "/api/auth/login", { email: "legacy@x.com", password: "anything" })).status, 401);
    assert.equal((await legacy.call("POST", "/api/auth/signup", { name: "Legacy User", email: "legacy@x.com", password: "new-password" })).status, 200);
    assert.equal((await client(app.base).call("POST", "/api/auth/login", { email: "legacy@x.com", password: "new-password" })).status, 200);
  } finally {
    await app.close();
  }

  // domain restriction applies to both signup and login
  const restricted = await start({ devLogin: false, allowedDomain: "thinkcove.com" });
  try {
    const c = client(restricted.base);
    assert.equal((await c.call("POST", "/api/auth/signup", { name: "X", email: "x@gmail.com", password: "password1" })).status, 403);
    assert.equal((await c.call("POST", "/api/auth/login", { email: "x@gmail.com", password: "password1" })).status, 403);
    assert.equal((await c.call("POST", "/api/auth/signup", { name: "Santa", email: "santa@thinkcove.com", password: "password1" })).status, 200);
  } finally {
    await restricted.close();
  }
});
