import crypto from "node:crypto";
import { HttpError, readJson, sendJson } from "./http.js";
import { drawPairs, newCode } from "./game.js";

const MAX = { gameName: 80, budget: 40, wishlist: 600, message: 500, name: 60, task: 300 };
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const iso = (v) => (v == null ? null : new Date(v).toISOString());

/** A games row as the API speaks of it. */
const gameRow = (r) => ({
  id: r.id,
  name: r.name,
  code: r.code,
  owner: r.owner,
  budget: r.budget,
  exchangeDate: r.exchange_date ?? "",
  status: r.status,
  createdAt: iso(r.created_at),
  drawnAt: iso(r.drawn_at),
});

/**
 * The JSON API. Every route but config and sign-in needs a signed-in person.
 * The server never sends anyone the identity of their own Chris Mom before the reveal.
 * @param {{ store: Awaited<ReturnType<typeof import("./store.js").openStore>>, auth: ReturnType<typeof import("./auth.js").createAuth>, config: any }} deps
 */
export function createApi({ store, auth, config }) {
  const { query, tx } = store;
  const routes = [];
  const on = (method, pattern, handler, { open = false } = {}) =>
    routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)")}$`), handler, open });

  // --- helpers -------------------------------------------------------------------------------------------------------

  /** Today on the server's clock, as YYYY-MM-DD (local time). Tests pass their own. */
  const today =
    config.today ??
    (() => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    });

  /** On the reveal day a game reveals itself; the organiser can still reveal earlier. */
  const AUTO_REVEAL = `update games set status = 'revealed', revealed_at = now()
                       where status = 'drawn' and exchange_date is not null and exchange_date <= $1`;

  /** The game, if `email` plays in it. A game you are not in is "not found" (no hint that it exists). */
  async function gameFor(id, email) {
    await query(`${AUTO_REVEAL} and id = $2`, [today(), id]);
    const [g] = await query("select g.* from games g join members m on m.game_id = g.id and m.email = $2 where g.id = $1", [id, email]);
    if (!g) throw new HttpError(404, "Game not found, or you are not in it.");
    return gameRow(g);
  }

  const ownerOnly = (g, email) => {
    if (g.owner !== email) throw new HttpError(403, "Only the organiser can do that.");
  };
  const mustBeDrawn = (g) => {
    if (g.status !== "drawn") throw new HttpError(409, g.status === "open" ? "Names are not drawn yet." : "The game is over.");
  };

  async function summary(g, email) {
    const [{ n }] = await query("select count(*)::int as n from members where game_id = $1", [g.id]);
    return { id: g.id, name: g.name, status: g.status, budget: g.budget, exchangeDate: g.exchangeDate, drawnAt: g.drawnAt, players: n, isOwner: g.owner === email };
  }

  /** What one player may see of a game. */
  async function view(g, email) {
    const [memberRows, pairRows, messageRows, guessRows, taskRows] = await Promise.all([
      query("select m.email, m.wishlist, u.name, u.picture from members m join users u on u.email = m.email where m.game_id = $1", [g.id]),
      query("select mom, child from pairs where game_id = $1", [g.id]),
      query("select * from messages where game_id = $1 and (sender = $2 or recipient = $2) order by n", [g.id, email]),
      query("select child, guess from guesses where game_id = $1", [g.id]),
      query("select * from tasks where game_id = $1 order by n", [g.id]),
    ]);
    const members = new Map(memberRows.map((m) => [m.email, m]));
    const person = (e) => {
      const m = members.get(e);
      return { email: e, name: m?.name ?? e.split("@")[0], picture: m?.picture ?? "" };
    };
    const childOf = new Map(pairRows.map((p) => [p.mom, p.child]));
    const momOf = new Map(pairRows.map((p) => [p.child, p.mom]));
    const guesses = new Map(guessRows.map((x) => [x.child, x.guess]));
    const line = (m) => ({ mine: m.sender === email, text: m.body, at: iso(m.created_at) });
    const task = (t) => ({ id: t.id, text: t.body, status: t.status, createdAt: iso(t.created_at), doneAt: iso(t.done_at) });
    const childEmail = g.status !== "open" ? childOf.get(email) : null;

    const result = {
      game: { ...(await summary(g, email)), code: g.code, ownerName: person(g.owner).name },
      me: { ...person(email), wishlist: members.get(email).wishlist },
      members: memberRows
        .map((m) => ({ ...person(m.email), isOwner: m.email === g.owner, isMe: m.email === email }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      child: childEmail ? { ...person(childEmail), wishlist: members.get(childEmail)?.wishlist ?? "" } : null,
      chat: {
        // with my Chris Child: what I sent them, and what they sent to their (secret) Chris Mom, me
        child: messageRows.filter((m) => (m.kind === "to_child" && m.sender === email) || (m.kind === "to_mom" && m.recipient === email)).map(line),
        // with my Chris Mom: what they sent me, and what I sent them. Never carries who they are.
        mom: messageRows.filter((m) => (m.kind === "to_child" && m.recipient === email) || (m.kind === "to_mom" && m.sender === email)).map(line),
      },
      tasks: {
        // tasks I gave my Chris Child, with their status
        given: taskRows.filter((t) => t.giver === email).map(task),
        // tasks my secret Chris Mom gave me: never who gave them
        mine: taskRows.filter((t) => t.child === email).map(task),
        // the task board everyone sees: every task with the Chris Child's name, never who gave it
        all: taskRows.map((t) => ({ ...task(t), child: person(t.child) })),
      },
      myGuess: guesses.get(email) ?? null,
      stats: { players: memberRows.length, guesses: guessRows.length },
      reveal: null,
    };

    if (g.status === "revealed") {
      const mom = momOf.get(email);
      result.reveal = {
        myMom: mom ? person(mom) : null,
        guessedRight: guesses.has(email) ? guesses.get(email) === mom : null,
        pairs: pairRows
          .map((p) => ({ mom: person(p.mom), child: person(p.child), guessedRight: guesses.has(p.child) ? guesses.get(p.child) === p.mom : null }))
          .sort((a, b) => a.mom.name.localeCompare(b.mom.name)),
      };
    }
    return result;
  }

  async function signIn(res, user) {
    const [row] = await query(
      `insert into users (email, name, picture, has_google) values ($1, $2, $3, $4)
       on conflict (email) do update set
         name = excluded.name,
         picture = excluded.picture,
         has_google = users.has_google or excluded.has_google
       returning email, name, picture`,
      [user.email, clean(user.name, MAX.name) || user.email, user.picture || "", Boolean(user.hasGoogle)],
    );
    auth.issue(res, user.email);
    return { user: row };
  }

  // --- sign-in -------------------------------------------------------------------------------------------------------

  on("GET", "/api/config", () => ({ googleClientId: config.googleClientId, devLogin: config.devLogin, allowedDomain: config.allowedDomain }), { open: true });

  on("POST", "/api/auth/google", async ({ body, res }) => signIn(res, { ...(await auth.verifyGoogle(String(body.credential || ""))), hasGoogle: true }), { open: true });

  on(
    "POST",
    "/api/auth/signup",
    async ({ body, res }) => {
      const name = clean(body.name, MAX.name);
      if (!name) throw new HttpError(400, "Enter your name.");
      const email = clean(body.email, 120).toLowerCase();
      if (!EMAIL.test(email)) throw new HttpError(400, "Enter a valid email address.");
      auth.checkDomain(email);
      const password = String(body.password ?? "");
      if (password.length < 6) throw new HttpError(400, "Password must be at least 6 characters.");
      if (password.length > 128) throw new HttpError(400, "Password is too long.");

      const [existing] = await query("select password_hash, has_google from users where email = $1", [email]);
      if (existing?.password_hash) throw new HttpError(409, "An account with that email already exists. Please log in.");
      if (existing?.has_google) throw new HttpError(409, "This email is already registered with Google. Use Sign in with Google.");

      const passwordHash = await auth.hashPassword(password);
      const [row] = await query(
        `insert into users (email, name, picture, password_hash) values ($1, $2, '', $3)
         on conflict (email) do update set name = excluded.name, password_hash = excluded.password_hash
         where users.password_hash = '' and not users.has_google
         returning email, name, picture`,
        [email, name, passwordHash],
      );
      if (!row) throw new HttpError(409, "An account with that email already exists. Please log in.");
      auth.issue(res, email);
      return { user: row };
    },
    { open: true },
  );

  on(
    "POST",
    "/api/auth/login",
    async ({ body, res }) => {
      const email = clean(body.email, 120).toLowerCase();
      if (!EMAIL.test(email)) throw new HttpError(400, "Enter a valid email address.");
      auth.checkDomain(email);
      const password = String(body.password ?? "");
      if (!password) throw new HttpError(400, "Enter your password.");
      if (password.length > 128) throw new HttpError(401, "Incorrect email or password.");

      const [user] = await query("select email, name, picture, password_hash, has_google from users where email = $1", [email]);
      if (!user) throw new HttpError(401, "Incorrect email or password.");
      if (!user.password_hash) {
        throw new HttpError(
          401,
          user.has_google ? "This account uses Google sign-in. Please sign in with Google." : "This account has no password yet. Please sign up to set a password.",
        );
      }
      if (!(await auth.verifyPassword(password, user.password_hash))) throw new HttpError(401, "Incorrect email or password.");
      auth.issue(res, user.email);
      return { user: { email: user.email, name: user.name, picture: user.picture } };
    },
    { open: true },
  );

  if (config.devLogin) {
    // Local testing only (npm run dev): sign in as any email without Google. Refused unless the request comes from this machine.
    on(
      "POST",
      "/api/auth/dev",
      ({ body, req, res }) => {
        const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket?.remoteAddress);
        if (!local) throw new HttpError(403, "Test sign-in works only on the computer running the app.");
        const email = clean(body.email, 120).toLowerCase();
        if (!EMAIL.test(email)) throw new HttpError(400, "Type an email address.");
        auth.checkDomain(email);
        return signIn(res, { email, name: clean(body.name, MAX.name) || email.split("@")[0], picture: "" });
      },
      { open: true },
    );
  }

  on(
    "POST",
    "/api/auth/logout",
    ({ res }) => {
      auth.clear(res);
      return { ok: true };
    },
    { open: true },
  );

  on("GET", "/api/me", async ({ email }) => ({ user: (await query("select email, name, picture from users where email = $1", [email]))[0] }));

  // --- games ---------------------------------------------------------------------------------------------------------

  on("GET", "/api/games", async ({ email }) => {
    await query(`${AUTO_REVEAL} and id in (select game_id from members where email = $2)`, [today(), email]);
    const rows = await query(
      `select g.*, (select count(*)::int from members x where x.game_id = g.id) as players
       from games g join members m on m.game_id = g.id and m.email = $1
       order by g.created_at desc`,
      [email],
    );
    return {
      games: rows.map((r) => {
        const g = gameRow(r);
        return { id: g.id, name: g.name, status: g.status, budget: g.budget, exchangeDate: g.exchangeDate, players: r.players, isOwner: g.owner === email };
      }),
    };
  });

  on("POST", "/api/games", async ({ body, email }) => {
    const name = clean(body.name, MAX.gameName);
    if (!name) throw new HttpError(400, "Give the game a name.");
    const exchangeDate = clean(body.exchangeDate, 10);
    if (exchangeDate && !DATE.test(exchangeDate)) throw new HttpError(400, "The reveal date is not a date.");
    if (exchangeDate && exchangeDate <= today()) throw new HttpError(400, "Pick a reveal day after today: the game reveals itself on that day.");
    const id = crypto.randomBytes(8).toString("hex");
    for (let attempt = 0; ; attempt++) {
      const code = newCode(new Set());
      try {
        await tx(async (q) => {
          await q("insert into games (id, name, code, owner, budget, exchange_date) values ($1, $2, $3, $4, $5, $6)", [id, name, code, email, clean(body.budget, MAX.budget), exchangeDate || null]);
          await q("insert into members (game_id, email) values ($1, $2)", [id, email]);
        });
        break;
      } catch (err) {
        if (err.code !== "23505" || attempt > 5) throw err; // 23505: the code is taken; draw another
      }
    }
    return { game: await summary(await gameFor(id, email), email) };
  });

  on("POST", "/api/join", async ({ body, email }) => {
    const code = clean(body.code, 12).toUpperCase().replace(/\s/g, "");
    const [row] = await query("select * from games where code = $1", [code]);
    if (!row) throw new HttpError(404, "No game has that code. Check it with your organiser.");
    const g = gameRow(row);
    const [already] = await query("select 1 from members where game_id = $1 and email = $2", [g.id, email]);
    if (!already) {
      if (g.status !== "open") throw new HttpError(409, "Names have already been drawn in this game. Ask the organiser to reopen joining.");
      await query("insert into members (game_id, email) values ($1, $2) on conflict do nothing", [g.id, email]);
    }
    return { game: await summary(g, email) };
  });

  on("GET", "/api/games/:id", async ({ params, email }) => view(await gameFor(params.id, email), email));

  on("PUT", "/api/games/:id/wishlist", async ({ params, body, email }) => {
    const g = await gameFor(params.id, email);
    if (g.status === "revealed") throw new HttpError(409, "The game is over: the wishlist can no longer change.");
    await query("update members set wishlist = $3 where game_id = $1 and email = $2", [g.id, email, clean(body.wishlist, MAX.wishlist)]);
    return view(g, email);
  });

  /** Clears the draw and everything that belongs to it (messages, guesses, tasks). Inside a transaction. */
  const clearDraw = async (q, gameId) => {
    for (const table of ["pairs", "messages", "guesses", "tasks"]) await q(`delete from ${table} where game_id = $1`, [gameId]);
  };

  on("POST", "/api/games/:id/draw", async ({ params, email }) => {
    const g = await gameFor(params.id, email);
    ownerOnly(g, email);
    await tx(async (q) => {
      // lock the game so two clicks (or two servers) cannot draw at the same time
      const [{ status }] = await q("select status from games where id = $1 for update", [g.id]);
      if (status === "revealed") throw new HttpError(409, "The game has been revealed; start a new game to play again.");
      const emails = (await q("select email from members where game_id = $1", [g.id])).map((r) => r.email);
      const pairs = Object.entries(drawPairs(emails));
      await clearDraw(q, g.id); // a redraw starts the season again
      const values = pairs.map((_, i) => `($1, $${i * 2 + 2}, $${i * 2 + 3})`).join(", ");
      await q(`insert into pairs (game_id, mom, child) values ${values}`, [g.id, ...pairs.flat()]);
      await q("update games set status = 'drawn', drawn_at = now() where id = $1", [g.id]);
    });
    return view(await gameFor(g.id, email), email);
  });

  on("POST", "/api/games/:id/reopen", async ({ params, email }) => {
    // for a late joiner: back to "joining"; the pairs, messages, guesses and tasks of the old draw are cleared
    const g = await gameFor(params.id, email);
    ownerOnly(g, email);
    await tx(async (q) => {
      const [{ status }] = await q("select status from games where id = $1 for update", [g.id]);
      if (status !== "drawn") throw new HttpError(409, "Joining is only reopened after a draw and before the reveal.");
      await clearDraw(q, g.id);
      await q("update games set status = 'open', drawn_at = null where id = $1", [g.id]);
    });
    return view(await gameFor(g.id, email), email);
  });

  on("POST", "/api/games/:id/messages", async ({ params, body, email }) => {
    const g = await gameFor(params.id, email);
    mustBeDrawn(g);
    const text = clean(body.text, MAX.message);
    if (!text) throw new HttpError(400, "Write a message first.");
    const kind = body.to === "child" ? "to_child" : body.to === "mom" ? "to_mom" : null;
    if (!kind) throw new HttpError(400, "Say who the message is for.");
    const [pair] =
      kind === "to_child"
        ? await query("select child as other from pairs where game_id = $1 and mom = $2", [g.id, email])
        : await query("select mom as other from pairs where game_id = $1 and child = $2", [g.id, email]);
    if (!pair) throw new HttpError(409, "You have no partner in this draw.");
    await query("insert into messages (id, game_id, sender, recipient, kind, body) values ($1, $2, $3, $4, $5, $6)", [crypto.randomUUID(), g.id, email, pair.other, kind, text]);
    return view(g, email);
  });

  // --- tasks: a Chris Mom gives tasks to their Chris Child; the organiser marks them completed ------------------------

  const findTask = async (g, taskId) => {
    const [t] = await query("select * from tasks where game_id = $1 and id = $2", [g.id, taskId]);
    if (!t) throw new HttpError(404, "That task is not in this game.");
    return t;
  };

  on("POST", "/api/games/:id/tasks", async ({ params, body, email }) => {
    const g = await gameFor(params.id, email);
    mustBeDrawn(g);
    const text = clean(body.text, MAX.task);
    if (!text) throw new HttpError(400, "Write the task first.");
    const [pair] = await query("select child from pairs where game_id = $1 and mom = $2", [g.id, email]);
    if (!pair) throw new HttpError(409, "You have no Chris Child in this draw.");
    await query("insert into tasks (id, game_id, giver, child, body) values ($1, $2, $3, $4, $5)", [crypto.randomUUID(), g.id, email, pair.child, text]);
    return view(g, email);
  });

  on("POST", "/api/games/:id/tasks/:taskId/status", async ({ params, body, email }) => {
    const g = await gameFor(params.id, email);
    ownerOnly(g, email);
    if (g.status !== "drawn") throw new HttpError(409, "Tasks can be marked only while the game is running.");
    if (body.status !== "done" && body.status !== "pending") throw new HttpError(400, "A task is pending or done.");
    const t = await findTask(g, params.taskId);
    await query(`update tasks set status = $2, done_at = ${body.status === "done" ? "now()" : "null"} where id = $1`, [t.id, body.status]);
    return view(g, email);
  });

  on("DELETE", "/api/games/:id/tasks/:taskId", async ({ params, email }) => {
    const g = await gameFor(params.id, email);
    const t = await findTask(g, params.taskId);
    if (t.giver !== email) throw new HttpError(403, "Only the Chris Mom who gave a task can take it back.");
    if (t.status !== "pending" || g.status !== "drawn") throw new HttpError(409, "Only a pending task can be taken back.");
    await query("delete from tasks where id = $1", [t.id]);
    return view(g, email);
  });

  // --- guess, reveal, leave, delete ----------------------------------------------------------------------------------

  on("POST", "/api/games/:id/guess", async ({ params, body, email }) => {
    const g = await gameFor(params.id, email);
    mustBeDrawn(g);
    const guess = clean(body.email, 120).toLowerCase();
    const [member] = await query("select 1 from members where game_id = $1 and email = $2", [g.id, guess]);
    if (!member || guess === email) throw new HttpError(400, "Pick another player as your guess.");
    await query("insert into guesses (game_id, child, guess) values ($1, $2, $3) on conflict (game_id, child) do update set guess = excluded.guess", [g.id, email, guess]);
    return view(g, email);
  });

  on("POST", "/api/games/:id/reveal", async ({ params, email }) => {
    const g = await gameFor(params.id, email);
    ownerOnly(g, email);
    if (g.status !== "drawn") throw new HttpError(409, "Draw names before revealing.");
    await query("update games set status = 'revealed', revealed_at = now() where id = $1 and status = 'drawn'", [g.id]);
    return view(await gameFor(g.id, email), email);
  });

  on("DELETE", "/api/games/:id/members/:member", async ({ params, email }) => {
    const g = await gameFor(params.id, email);
    const member = decodeURIComponent(params.member).toLowerCase();
    if (member !== email) ownerOnly(g, email);
    if (member === g.owner) throw new HttpError(409, "The organiser cannot leave. Delete the game instead.");
    if (g.status !== "open") throw new HttpError(409, "Names are drawn: players can no longer leave. The organiser can reopen joining first.");
    const gone = await query("delete from members where game_id = $1 and email = $2 returning email", [g.id, member]);
    if (!gone.length) throw new HttpError(404, "That person is not in this game.");
    return member === email ? { left: true } : view(g, email);
  });

  on("DELETE", "/api/games/:id", async ({ params, email }) => {
    const g = await gameFor(params.id, email);
    ownerOnly(g, email);
    await query("delete from games where id = $1", [g.id]); // members, pairs, messages, guesses and tasks go with it
    return { deleted: true };
  });

  // --- dispatch ------------------------------------------------------------------------------------------------------

  return async function handle(req, res, url) {
    let route = null;
    let params = {};
    let pathMatched = false;
    for (const r of routes) {
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      pathMatched = true;
      if (r.method === req.method) {
        route = r;
        params = m.groups ?? {};
        break;
      }
    }
    try {
      if (!route) throw new HttpError(pathMatched ? 405 : 404, "Not found.");
      let email = auth.read(req);
      if (email && !route.open && !(await query("select 1 from users where email = $1", [email])).length) email = null;
      if (!route.open && !email) throw new HttpError(401, "Please sign in.");
      const body = await readJson(req);
      sendJson(res, 200, await route.handler({ req, res, body, params, email, url }));
    } catch (err) {
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      throw err;
    }
  };
}
