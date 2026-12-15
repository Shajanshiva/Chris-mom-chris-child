// Chris Mom – Chris Child: the browser side. Plain JavaScript, no build step.
// Every piece of user text is put on the page with textContent (through h()), never as HTML.

const app = document.getElementById("app");
let config = { googleClientId: "", devLogin: false, allowedDomain: "" };
let me = null;
let refreshTimer = null;

// --- small helpers --------------------------------------------------------------------------------------------------

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "class") el.className = v;
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

function mount(view) {
  app.replaceChildren(view);
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Something went wrong (${res.status}).`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function toast(text, kind = "") {
  const t = h("div", { class: `toast ${kind}` }, text);
  document.getElementById("toasts").append(t);
  setTimeout(() => t.remove(), 4200);
}

/** Runs an action from a button: disables it while waiting, shows the error if any. */
async function act(button, fn) {
  if (button) button.disabled = true;
  try {
    return await fn();
  } catch (err) {
    if (err.status === 401) return signedOut();
    toast(err.message, "err");
  } finally {
    if (button) button.disabled = false;
  }
}

function avatar(p, big = false) {
  const cls = `avatar${big ? " big" : ""}`;
  if (p?.picture) return h("img", { class: cls, src: p.picture, alt: "", referrerpolicy: "no-referrer" });
  return h("span", { class: cls, "aria-hidden": "true" }, (p?.name || "?").trim().charAt(0).toUpperCase());
}

const STATUS = { open: "🎟️ Joining", drawn: "🤫 Secret season", revealed: "🎉 Revealed" };
const chip = (status) => h("span", { class: `chip ${status}` }, STATUS[status]);

function niceDate(iso) {
  if (!iso) return "";
  const d = new Date(`${iso}T00:00:00`);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
function tomorrow() {
  const d = new Date(Date.now() + 864e5);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const when = (iso) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function celebrate(symbols = ["🎁", "⭐", "❄️", "🎄", "🍬", "🔔"]) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (let i = 0; i < 36; i++) {
    const s = h("span", { class: "burst" }, symbols[i % symbols.length]);
    s.style.left = `${Math.random() * 100}vw`;
    s.style.animationDuration = `${2.2 + Math.random() * 2.2}s`;
    s.style.animationDelay = `${Math.random() * 0.8}s`;
    document.body.append(s);
    setTimeout(() => s.remove(), 5500);
  }
}

function stopRefresh() {
  clearInterval(refreshTimer);
  refreshTimer = null;
}

function signedOut(resetHash = false) {
  me = null;
  stopRefresh();
  if (resetHash && location.hash.startsWith("#/game/")) history.replaceState(null, "", "#/");
  renderLogin();
}

// --- routing --------------------------------------------------------------------------------------------------------

async function route() {
  stopRefresh();
  if (!me) return renderLogin();
  const hash = location.hash.slice(1) || "/";
  let m;
  if ((m = hash.match(/^\/join\/([A-Za-z0-9]+)$/))) return joinWithCode(m[1]);
  if ((m = hash.match(/^\/game\/([a-f0-9]+)$/))) return renderGame(m[1]);
  return renderHome();
}

window.addEventListener("hashchange", route);

function topbar() {
  return h(
    "header",
    { class: "topbar" },
    h("a", { class: "brand", href: "#/" }, "🎄 Chris Mom"),
    h(
      "div",
      { class: "who" },
      avatar(me),
      h("span", {}, me.name),
      h("button", { class: "btn ghost small", onclick: (e) => act(e.currentTarget, async () => { await api("POST", "/api/auth/logout"); signedOut(true); }) }, "Sign out"),
    ),
  );
}

// --- sign in --------------------------------------------------------------------------------------------------------

let authTab = "login";

function howItWorks() {
  const steps = [
    ["🔐", "Sign up", "once with your email and password."],
    ["🎟️", "Join", "with the code your organiser shares."],
    ["📝", "Wishlist", "Tell your secret Chris Mom what you love."],
    ["🎲", "Draw", "The organiser draws: you get a secret Chris Child."],
    ["💌", "Spoil", "Send anonymous messages and little gifts all season."],
    ["🎉", "Reveal", "Guess your Chris Mom, then see who it was!"],
  ];
  return h(
    "section",
    { class: "card green" },
    h("h2", {}, "How the game works"),
    h("ol", { class: "steps" }, steps.map(([icon, title, text]) => h("li", {}, h("b", {}, icon), h("strong", {}, title), h("div", { class: "muted small" }, text)))),
  );
}

function authForm() {
  const isSignup = authTab === "signup";
  const tab = (key, label) =>
    h(
      "button",
      {
        type: "button",
        class: `tab${authTab === key ? " active" : ""}`,
        role: "tab",
        "aria-selected": String(authTab === key),
        onclick: () => {
          authTab = key;
          renderLogin();
        },
      },
      label,
    );

  const form = h(
    "form",
    {
      onsubmit: (e) => {
        e.preventDefault();
        const f = new FormData(form);
        const payload = isSignup
          ? { name: f.get("name"), email: f.get("email"), password: f.get("password") }
          : { email: f.get("email"), password: f.get("password") };
        act(form.querySelector('button[type="submit"]'), async () => {
          me = (await api("POST", isSignup ? "/api/auth/signup" : "/api/auth/login", payload)).user;
          if (isSignup && location.hash.startsWith("#/game/")) history.replaceState(null, "", "#/");
          toast(isSignup ? `Welcome, ${me.name}! 🎄` : `Merry Christmas, ${me.name}! 🎅`, "ok");
          route();
        });
      },
    },
    isSignup ? [h("label", { for: "auth-name" }, "Name"), h("input", { id: "auth-name", name: "name", required: true, maxlength: 60, autocomplete: "name", placeholder: "Your name" })] : null,
    h("label", { for: "auth-email" }, "Email"),
    h("input", { id: "auth-email", name: "email", type: "email", required: true, autocomplete: "email", placeholder: "you@example.com" }),
    h("label", { for: "auth-password" }, "Password"),
    h("input", {
      id: "auth-password",
      name: "password",
      type: "password",
      required: true,
      minlength: isSignup ? 6 : 1,
      maxlength: 128,
      autocomplete: isSignup ? "new-password" : "current-password",
      placeholder: isSignup ? "At least 6 characters" : "Your password",
    }),
    h("div", { class: "row" }, h("button", { class: `btn${isSignup ? " green" : ""}`, type: "submit", style: "width:100%" }, isSignup ? "🎄 Sign up" : "🎅 Log in")),
    h(
      "p",
      { class: "auth-switch small muted" },
      isSignup ? "Already have an account? " : "New here? ",
      h(
        "button",
        {
          type: "button",
          class: "link",
          onclick: () => {
            authTab = isSignup ? "login" : "signup";
            renderLogin();
          },
        },
        isSignup ? "Log in" : "Sign up",
      ),
    ),
  );

  return h(
    "div",
    { class: "auth-box" },
    h("div", { class: "tabs", role: "tablist" }, tab("login", "Log in"), tab("signup", "Sign up")),
    form,
  );
}

function renderLogin() {
  const button = config.googleClientId ? h("div", { class: "gbtn", id: "gbtn" }) : null;
  const notes = [];
  if (config.allowedDomain) notes.push(h("p", { class: "muted small" }, `Use your @${config.allowedDomain} email address.`));
  mount(
    h(
      "main",
      {},
      h(
        "section",
        { class: "card hero" },
        h("div", { class: "hero-tree", "aria-hidden": "true" }, "🎄"),
        h("h1", {}, "Chris Mom – Chris Child"),
        h("p", { class: "lead" }, "Our secret Christmas game. Be someone's secret Chris Mom, spoil them all season long, and guess who your own Chris Mom is!"),
        notes,
        authForm(),
        button ? [h("div", { class: "auth-divider" }, "or"), button] : null,
        config.devLogin ? h("details", { class: "dev-details" }, h("summary", {}, "🧪 Quick test sign-in (local dev only)"), devLoginForm()) : null,
      ),
      howItWorks(),
    ),
  );
  if (config.googleClientId) startGoogleButton(button);
}

function loadGoogleScript() {
  return new Promise((resolve, reject) => {
    if (window.google?.accounts?.id) return resolve();
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Could not load Google sign-in. Check the internet connection."));
    document.head.append(s);
  });
}

async function startGoogleButton(el) {
  try {
    await loadGoogleScript();
    google.accounts.id.initialize({
      client_id: config.googleClientId,
      callback: ({ credential }) =>
        act(null, async () => {
          me = (await api("POST", "/api/auth/google", { credential })).user;
          toast(`Merry Christmas, ${me.name}! 🎅`, "ok");
          route();
        }),
    });
    google.accounts.id.renderButton(el, { theme: "filled_blue", size: "large", shape: "pill", text: "signin_with", logo_alignment: "left" });
  } catch (err) {
    toast(err.message, "err");
  }
}

function devLoginForm() {
  const form = h(
    "form",
    {
      class: "dev",
      onsubmit: (e) => {
        e.preventDefault();
        const f = new FormData(form);
        act(form.querySelector("button"), async () => {
          me = (await api("POST", "/api/auth/dev", { email: f.get("email"), name: f.get("name") })).user;
          route();
        });
      },
    },
    h("p", { class: "small" }, h("strong", {}, "🧪 Test sign-in"), " (only while running with npm run dev, on this computer)"),
    h("label", { for: "dev-email" }, "Email"),
    h("input", { id: "dev-email", name: "email", type: "email", required: true, placeholder: "elf@example.com" }),
    h("label", { for: "dev-name" }, "Name"),
    h("input", { id: "dev-name", name: "name", placeholder: "Buddy the Elf" }),
    h("div", { class: "row" }, h("button", { class: "btn gold", type: "submit" }, "Sign in for testing")),
  );
  return form;
}

// --- home: my games, start one, join one ----------------------------------------------------------------------------

async function renderHome() {
  let games = [];
  try {
    games = (await api("GET", "/api/games")).games;
  } catch (err) {
    if (err.status === 401) return signedOut();
    toast(err.message, "err");
  }

  const createForm = h(
    "form",
    {
      onsubmit: (e) => {
        e.preventDefault();
        const f = new FormData(createForm);
        act(createForm.querySelector("button"), async () => {
          const { game } = await api("POST", "/api/games", { name: f.get("name"), budget: f.get("budget"), exchangeDate: f.get("exchangeDate") });
          celebrate(["🎄", "⭐"]);
          location.hash = `#/game/${game.id}`;
        });
      },
    },
    h("label", { for: "g-name" }, "Game name"),
    h("input", { id: "g-name", name: "name", required: true, maxlength: 80, placeholder: "Office Christmas 2026" }),
    h("label", { for: "g-budget" }, "Gift budget (optional)"),
    h("input", { id: "g-budget", name: "budget", maxlength: 40, placeholder: "₹300 per gift" }),
    h("label", { for: "g-date" }, "Reveal day (optional)"),
    h("input", { id: "g-date", name: "exchangeDate", type: "date", min: tomorrow() }),
    h("p", { class: "muted small" }, "On this day everyone automatically sees their Chris Mom. The organiser can also reveal earlier."),
    h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "🎄 Start the game")),
  );

  const joinForm = h(
    "form",
    {
      onsubmit: (e) => {
        e.preventDefault();
        const code = new FormData(joinForm).get("code");
        act(joinForm.querySelector("button"), () => joinWithCode(code));
      },
    },
    h("label", { for: "j-code" }, "Invite code"),
    h("input", { id: "j-code", name: "code", required: true, maxlength: 12, placeholder: "e.g. XMAS26", autocomplete: "off", style: "text-transform:uppercase;letter-spacing:4px" }),
    h("div", { class: "row" }, h("button", { class: "btn green", type: "submit" }, "🎟️ Join")),
  );

  mount(
    h(
      "main",
      {},
      topbar(),
      h(
        "section",
        { class: "card gold" },
        h("h2", {}, "🎁 Your games"),
        games.length
          ? h(
              "div",
              { class: "games" },
              games.map((g) =>
                h(
                  "a",
                  { class: "game-tile", href: `#/game/${g.id}` },
                  h("strong", {}, g.name),
                  chip(g.status),
                  g.isOwner ? h("span", { class: "chip" }, "⭐ Organiser") : null,
                  h("div", { class: "muted small" }, `${g.players} player${g.players === 1 ? "" : "s"}`, g.exchangeDate ? ` · reveal ${niceDate(g.exchangeDate)}` : ""),
                ),
              ),
            )
          : h("p", { class: "muted" }, "No games yet. Start one for your team, or join with the code your organiser sent you."),
      ),
      h("div", { class: "grid two" }, h("section", { class: "card" }, h("h2", {}, "Start a new game"), createForm), h("section", { class: "card green" }, h("h2", {}, "Join a game"), joinForm)),
    ),
  );
}

async function joinWithCode(code) {
  try {
    const { game } = await api("POST", "/api/join", { code });
    toast(`You're in "${game.name}"! 🎄`, "ok");
    location.replace(`#/game/${game.id}`);
  } catch (err) {
    if (err.status === 401) return signedOut();
    toast(err.message, "err");
    if (location.hash.startsWith("#/join/")) location.replace("#/");
  }
}

// --- one game -------------------------------------------------------------------------------------------------------

async function renderGame(id) {
  let data;
  try {
    data = await api("GET", `/api/games/${id}`);
  } catch (err) {
    if (err.status === 401) return signedOut();
    toast(err.message, "err");
    location.replace("#/");
    return;
  }
  drawGame(data);

  // Fetch new messages every 15 s, but never while the person is typing.
  refreshTimer = setInterval(async () => {
    const typing = document.activeElement?.matches?.("input, textarea, select") || [...document.querySelectorAll(".draft")].some((x) => x.value !== x.defaultValue);
    if (typing || document.hidden) return;
    try {
      const fresh = await api("GET", `/api/games/${id}`);
      if (JSON.stringify(fresh) !== JSON.stringify(data)) {
        data = fresh;
        drawGame(data);
      }
    } catch {
      /* try again next time */
    }
  }, 15000);
}

/** Calls a game API that answers with the new game view, and redraws the page with it. */
const update = (button, method, url, body, after) =>
  act(button, async () => {
    const data = await api(method, url, body);
    drawGame(data);
    after?.(data);
  });

function drawGame(d) {
  const g = d.game;
  const parts = [topbar(), h("a", { class: "back", href: "#/" }, "← All games"), gameHeader(d)];
  if (g.status === "open") {
    parts.push(h("div", { class: "grid two" }, wishlistCard(d), playersCard(d)));
    if (g.isOwner) parts.push(organiserOpenCard(d));
  } else if (g.status === "drawn") {
    const unwrapped = isUnwrapped(d);
    parts.push(childCard(d));
    if (unwrapped) parts.push(giveTaskCard(d));
    parts.push(taskBoardCard(d));
    parts.push(unwrapped ? h("div", { class: "grid two" }, chatCard(d, "child"), chatCard(d, "mom")) : chatCard(d, "mom"));
    parts.push(guessCard(d), h("div", { class: "grid two" }, wishlistCard(d), playersCard(d)));
    if (g.isOwner) parts.push(organiserDrawnCard(d));
  } else {
    parts.push(revealCard(d), pairsCard(d), taskBoardCard(d), h("div", { class: "grid two" }, chatCard(d, "child"), chatCard(d, "mom")));
    if (g.isOwner) parts.push(deleteCard(d));
  }
  mount(h("main", {}, parts));
  document.querySelectorAll(".chat").forEach((c) => (c.scrollTop = c.scrollHeight));
}

function gameHeader(d) {
  const g = d.game;
  const link = `${location.origin}/#/join/${g.code}`;
  return h(
    "section",
    { class: "card" },
    h("h1", {}, g.name),
    h(
      "div",
      {},
      chip(g.status),
      g.budget ? h("span", { class: "chip" }, `💰 ${g.budget}`) : null,
      g.exchangeDate ? h("span", { class: "chip" }, `📅 Reveal ${niceDate(g.exchangeDate)}`) : null,
      h("span", { class: "chip" }, `👥 ${d.stats.players} players`),
      h("span", { class: "chip" }, `⭐ Organiser: ${g.ownerName}`),
    ),
    g.status === "open"
      ? h(
          "div",
          { class: "code-box" },
          h("span", { class: "muted" }, "Invite code"),
          h("span", { class: "code" }, g.code),
          h(
            "button",
            {
              class: "btn gold small",
              onclick: () =>
                navigator.clipboard.writeText(`Join our Chris Mom – Chris Child game 🎄 ${link}  (code ${g.code})`).then(
                  () => toast("Invite link copied: paste it in your team chat.", "ok"),
                  () => toast(link),
                ),
            },
            "📋 Copy invite link",
          ),
        )
      : null,
    g.status === "open" ? h("p", { class: "muted small" }, "Share the code or link with your team. When everyone has joined, the organiser draws the names.") : null,
  );
}

function wishlistCard(d) {
  const box = h("textarea", { class: "draft", id: "wish", maxlength: 600, placeholder: "Chocolates, coffee mugs, books, plants… your size, colours you love, things you don't eat." }, d.me.wishlist);
  const readOnly = d.game.status === "revealed";
  if (readOnly) box.setAttribute("disabled", "");
  return h(
    "section",
    { class: "card green" },
    h("h3", {}, "📝 My wishlist"),
    h("p", { class: "muted small" }, "Your secret Chris Mom reads this to choose your gifts."),
    box,
    readOnly
      ? null
      : h(
          "div",
          { class: "row" },
          h("button", { class: "btn green", onclick: (e) => update(e.currentTarget, "PUT", `/api/games/${d.game.id}/wishlist`, { wishlist: box.value }, () => toast("Wishlist saved 🎁", "ok")) }, "Save wishlist"),
        ),
  );
}

function playersCard(d) {
  const g = d.game;
  return h(
    "section",
    { class: "card gold" },
    h("h3", {}, `👥 Players (${d.members.length})`),
    h(
      "ul",
      { class: "people" },
      d.members.map((p) =>
        h(
          "li",
          {},
          avatar(p),
          h("span", { class: "grow" }, p.name, p.isMe ? " (you)" : ""),
          p.isOwner ? h("span", { class: "chip" }, "⭐ Organiser") : null,
          g.status === "open" && g.isOwner && !p.isMe
            ? h(
                "button",
                {
                  class: "link small",
                  onclick: (e) => confirm(`Remove ${p.name} from the game?`) && update(e.currentTarget, "DELETE", `/api/games/${g.id}/members/${encodeURIComponent(p.email)}`),
                },
                "remove",
              )
            : null,
        ),
      ),
    ),
    g.status === "open" && !g.isOwner
      ? h(
          "div",
          { class: "row" },
          h(
            "button",
            {
              class: "link",
              onclick: (e) =>
                confirm("Leave this game?") &&
                act(e.currentTarget, async () => {
                  await api("DELETE", `/api/games/${g.id}/members/${encodeURIComponent(d.me.email)}`);
                  location.hash = "#/";
                }),
            },
            "Leave this game",
          ),
        )
      : null,
  );
}

function organiserOpenCard(d) {
  const enough = d.stats.players >= 3;
  return h(
    "section",
    { class: "card" },
    h("h3", {}, "⭐ Organiser: draw the names"),
    h(
      "p",
      {},
      enough
        ? "When everyone has joined, draw the names. Each player gets one secret Chris Child; nobody draws themselves, and no two people draw each other. Late joiners need a redraw."
        : `You need at least 3 players to draw. ${d.stats.players} so far: share the invite code.`,
    ),
    h(
      "div",
      { class: "row" },
      h(
        "button",
        {
          class: "btn",
          disabled: !enough,
          onclick: (e) =>
            confirm(`Draw names for ${d.stats.players} players now? Joining closes.`) &&
            update(e.currentTarget, "POST", `/api/games/${d.game.id}/draw`, {}, () => {
              celebrate();
              toast("Names drawn! Everyone can now see their Chris Child. 🎲", "ok");
            }),
        },
        "🎲 Draw names",
      ),
      deleteButton(d),
    ),
  );
}

function deleteButton(d) {
  return h(
    "button",
    {
      class: "link",
      onclick: (e) =>
        confirm(`Delete "${d.game.name}" for everyone? This cannot be undone.`) &&
        act(e.currentTarget, async () => {
          await api("DELETE", `/api/games/${d.game.id}`);
          toast("Game deleted.");
          location.hash = "#/";
        }),
    },
    "Delete game",
  );
}

const deleteCard = (d) => h("section", { class: "card plain" }, h("h3", {}, "⭐ Organiser"), h("div", { class: "row" }, deleteButton(d)));

const IDEAS = [
  "Leave their favourite chocolate on their desk",
  "Send an anonymous compliment here",
  "A handwritten Christmas card",
  "A small plant for their desk",
  "Their favourite snack or coffee",
  "A funny Christmas riddle",
  "A cute keychain or mug",
  "A song dedication in the team chat",
];

const unwrapKey = (d) => `unwrapped:${d.game.id}:${d.game.drawnAt || d.game.status}:${d.me.email}`;
const isUnwrapped = (d) => Boolean(localStorage.getItem(unwrapKey(d)));

function childCard(d) {
  const key = unwrapKey(d);
  const card = h("section", { class: "card gift-wrap" });
  if (localStorage.getItem(key)) {
    card.append(
      h("h2", {}, "🎅 Your Chris Child"),
      h("div", { class: "child-reveal" }, avatar(d.child, true), h("div", {}, h("div", { class: "child-name" }, d.child.name), h("div", { class: "muted small" }, "Keep it secret! 🤫"))),
      h("h3", { style: "margin-top:18px" }, "Their wishlist"),
      d.child.wishlist ? h("div", { class: "wish" }, d.child.wishlist) : h("p", { class: "muted" }, "No wishlist yet. Ask them to write one, anonymously, below 👇"),
      d.game.budget ? h("p", { class: "small" }, `💰 Budget: ${d.game.budget}`) : null,
      h("h3", { style: "margin-top:18px" }, "Little ideas for the season"),
      h("ul", { class: "ideas" }, IDEAS.map((i) => h("li", {}, i))),
    );
    card.style.textAlign = "left";
  } else {
    card.append(
      h("h2", {}, "You have a Chris Child! 🎁"),
      h("p", {}, "Tap the present to unwrap the name. Make sure nobody is looking at your screen!"),
      h(
        "button",
        {
          class: "gift",
          "aria-label": "Unwrap to see your Chris Child",
          onclick: () => {
            localStorage.setItem(key, "1");
            celebrate(["🎁", "✨", "🎀"]);
            drawGame(d);
          },
        },
        "🎁",
      ),
    );
  }
  return card;
}

// --- tasks ----------------------------------------------------------------------------------------------------------

const TASK_IDEAS = ["Sing a Christmas song in the morning meeting", "Wear something red tomorrow", "Bring sweets for the team", "Draw a snowman on the whiteboard", "Say 'Ho ho ho!' when you arrive"];
let taskTab = "pending"; // which tab of the task board is open (kept across refreshes)

function giveTaskCard(d) {
  const box = h("textarea", { class: "draft", maxlength: 300, rows: 2, placeholder: `e.g. ${TASK_IDEAS[Math.floor(Math.random() * TASK_IDEAS.length)]}` });
  const given = d.tasks.given;
  return h(
    "section",
    { class: "card" },
    h("h3", {}, `🎯 Give a task to ${d.child.name}`),
    h("p", { class: "muted small" }, `It appears on the task board for ${d.child.name}, from "Your Chris Mom". Nobody sees that it came from you. The organiser marks it done.`),
    h(
      "form",
      {
        onsubmit: (e) => {
          e.preventDefault();
          if (!box.value.trim()) return;
          update(e.currentTarget.querySelector("button"), "POST", `/api/games/${d.game.id}/tasks`, { text: box.value }, () => toast(`Task sent to ${d.child.name} 🎯`, "ok"));
        },
      },
      box,
      h("div", { class: "row end" }, h("button", { class: "btn", type: "submit" }, "Give task 🎯")),
    ),
    given.length
      ? h(
          "div",
          {},
          h("h4", {}, "Tasks you gave"),
          h(
            "ul",
            { class: "tasks" },
            given.map((t) =>
              h(
                "li",
                { class: t.status },
                h("span", { class: "task-text" }, t.text),
                statusChip(t),
                t.status === "pending"
                  ? h(
                      "button",
                      { class: "link small", onclick: (e) => confirm("Take this task back?") && update(e.currentTarget, "DELETE", `/api/games/${d.game.id}/tasks/${t.id}`) },
                      "take back",
                    )
                  : null,
              ),
            ),
          ),
        )
      : null,
  );
}

const statusChip = (t) => (t.status === "done" ? h("span", { class: "chip open" }, "✅ Done") : h("span", { class: "chip drawn" }, "⏳ Pending"));

function taskBoardCard(d) {
  const all = d.tasks.all;
  const pending = all.filter((t) => t.status === "pending");
  const done = all.filter((t) => t.status === "done");
  const canMark = d.game.isOwner && d.game.status === "drawn";
  const shown = taskTab === "done" ? done : pending;
  const myPending = pending.filter((t) => t.child.email === d.me.email).length;

  const tab = (key, label, count) =>
    h(
      "button",
      {
        class: `tab${taskTab === key ? " active" : ""}`,
        role: "tab",
        "aria-selected": String(taskTab === key),
        onclick: () => {
          taskTab = key;
          drawGame(d);
        },
      },
      `${label} (${count})`,
    );

  return h(
    "section",
    { class: "card gold" },
    h("h3", {}, "📋 Task board"),
    h("p", { class: "muted small" }, "Everyone sees every task and who it is for. Nobody sees who gave it.", canMark ? " As organiser, mark a task completed when it is done." : ""),
    myPending ? h("p", { class: "warn small" }, `🎅 You have ${myPending} pending task${myPending === 1 ? "" : "s"} from your Chris Mom!`) : null,
    h("div", { class: "tabs", role: "tablist" }, tab("pending", "⏳ Pending", pending.length), tab("done", "✅ Done", done.length)),
    shown.length
      ? h(
          "ul",
          { class: "tasks board" },
          shown.map((t) =>
            h(
              "li",
              { class: `${t.status}${t.child.email === d.me.email ? " forme" : ""}` },
              avatar(t.child),
              h(
                "div",
                { class: "task-text" },
                h("strong", {}, t.child.name, t.child.email === d.me.email ? " (you)" : ""),
                h("div", {}, t.text),
                h("small", { class: "muted" }, "From: 🎅 Chris Mom · ", when(t.createdAt), t.doneAt ? ` · done ${when(t.doneAt)}` : ""),
              ),
              canMark
                ? t.status === "pending"
                  ? h("button", { class: "btn green small", onclick: (e) => update(e.currentTarget, "POST", `/api/games/${d.game.id}/tasks/${t.id}/status`, { status: "done" }, () => toast("Marked completed ✅", "ok")) }, "✅ Mark completed")
                  : h("button", { class: "link small", onclick: (e) => update(e.currentTarget, "POST", `/api/games/${d.game.id}/tasks/${t.id}/status`, { status: "pending" }) }, "move back to pending")
                : statusChip(t),
            ),
          ),
        )
      : h("div", { class: "empty" }, taskTab === "done" ? "No completed tasks yet." : "No pending tasks. Chris Moms, give your Chris Child a task! 🎯"),
  );
}

function chatCard(d, who) {
  const lines = d.chat[who];
  const revealed = d.game.status === "revealed";
  const otherName = who === "child" ? d.child?.name : revealed ? d.reveal?.myMom?.name ?? "Chris Mom" : "Your Chris Mom 🎅";
  const title = who === "child" ? `💌 To ${d.child?.name ?? "your Chris Child"}` : "🎅 From your secret Chris Mom";
  const hint =
    who === "child"
      ? `You stay anonymous: ${d.child?.name} only sees "Your Chris Mom".`
      : "Your Chris Mom stays secret until the reveal. Reply here: only they will read it.";
  const box = h("textarea", { class: "draft", maxlength: 500, rows: 3, placeholder: who === "child" ? "Ho ho ho! Check your desk this morning… 🎁" : "Thank you, mystery Chris Mom! 😄" });
  return h(
    "section",
    { class: `card ${who === "child" ? "" : "green"}` },
    h("h3", {}, title),
    revealed ? null : h("p", { class: "muted small" }, hint),
    h(
      "div",
      { class: "chat" },
      lines.length
        ? lines.map((m) => h("div", { class: `bubble ${m.mine ? "mine" : "theirs"}` }, m.text, h("small", {}, `${m.mine ? "You" : otherName} · ${when(m.at)}`)))
        : h("div", { class: "empty" }, who === "child" ? "No messages yet. Say hello to your Chris Child!" : "No messages from your Chris Mom yet…"),
    ),
    revealed
      ? null
      : h(
          "form",
          {
            onsubmit: (e) => {
              e.preventDefault();
              if (!box.value.trim()) return;
              update(e.currentTarget.querySelector("button"), "POST", `/api/games/${d.game.id}/messages`, { to: who, text: box.value });
            },
          },
          box,
          h("div", { class: "row end" }, h("button", { class: `btn ${who === "child" ? "" : "green"}`, type: "submit" }, "Send ✉️")),
        ),
  );
}

function guessCard(d) {
  const others = d.members.filter((p) => !p.isMe);
  const select = h(
    "select",
    { id: "guess" },
    h("option", { value: "" }, "— choose a player —"),
    others.map((p) => {
      const o = h("option", { value: p.email }, p.name);
      if (p.email === d.myGuess) o.selected = true;
      return o;
    }),
  );
  const current = others.find((p) => p.email === d.myGuess);
  return h(
    "section",
    { class: "card gold" },
    h("h3", {}, "🕵️ Who is your Chris Mom?"),
    h("p", { class: "muted small" }, "Make your guess before the reveal. You can change it until then."),
    current ? h("p", {}, "Your guess: ", h("strong", {}, current.name)) : null,
    h("label", { for: "guess" }, "I think my Chris Mom is…"),
    select,
    h(
      "div",
      { class: "row" },
      h(
        "button",
        {
          class: "btn gold",
          onclick: (e) => {
            if (!select.value) return toast("Choose a player first.");
            update(e.currentTarget, "POST", `/api/games/${d.game.id}/guess`, { email: select.value }, () => toast("Guess saved 🕵️", "ok"));
          },
        },
        "Save my guess",
      ),
    ),
  );
}

function organiserDrawnCard(d) {
  return h(
    "section",
    { class: "card" },
    h("h3", {}, "⭐ Organiser: reveal day"),
    h("p", {}, `${d.stats.guesses} of ${d.stats.players} players have guessed their Chris Mom.`),
    h(
      "div",
      { class: "row" },
      h(
        "button",
        {
          class: "btn",
          onclick: (e) =>
            confirm("Reveal every Chris Mom to everyone now? Guessing and messages close.") &&
            update(e.currentTarget, "POST", `/api/games/${d.game.id}/reveal`, {}, () => celebrate()),
        },
        "🎉 Reveal everyone",
      ),
      h(
        "button",
        {
          class: "btn ghost small",
          onclick: (e) =>
            confirm("Draw new pairs? Everyone gets a new Chris Child, and all messages and guesses are deleted.") &&
            update(e.currentTarget, "POST", `/api/games/${d.game.id}/draw`, {}, () => toast("New pairs drawn. 🎲", "ok")),
        },
        "Redraw names",
      ),
      h(
        "button",
        {
          class: "btn ghost small",
          onclick: (e) =>
            confirm("Reopen joining for a late player? The current pairs, messages and guesses are deleted; draw again when everyone is in.") &&
            update(e.currentTarget, "POST", `/api/games/${d.game.id}/reopen`, {}, () => toast("Joining is open again: share the code.", "ok")),
        },
        "Reopen joining",
      ),
      deleteButton(d),
    ),
  );
}

function revealCard(d) {
  const r = d.reveal;
  const verdict = r.guessedRight === true ? "🎯 You guessed right!" : r.guessedRight === false ? "😄 Your guess was wrong. Surprise!" : "You did not guess.";
  setTimeout(() => {
    const key = `celebrated:${d.game.id}`;
    if (!sessionStorage.getItem(key)) {
      sessionStorage.setItem(key, "1");
      celebrate();
    }
  }, 300);
  return h(
    "section",
    { class: "card gold reveal-hero" },
    h("h2", {}, "🎉 Your Chris Mom was…"),
    r.myMom ? h("div", { class: "child-reveal", style: "justify-content:center" }, avatar(r.myMom, true), h("div", { class: "child-name" }, r.myMom.name)) : null,
    h("p", {}, h("strong", {}, verdict)),
    d.child ? h("p", { class: "muted" }, `And you were the Chris Mom of ${d.child.name}. Merry Christmas! 🎄`) : null,
  );
}

function pairsCard(d) {
  const right = d.reveal.pairs.filter((p) => p.guessedRight).length;
  return h(
    "section",
    { class: "card green" },
    h("h3", {}, "🎄 Everyone's Chris Mom"),
    h("p", { class: "muted small" }, `${right} of ${d.reveal.pairs.length} players guessed right.`),
    h(
      "ul",
      { class: "pairs" },
      d.reveal.pairs.map((p) =>
        h(
          "li",
          {},
          h("span", {}, "🎅 ", h("strong", {}, p.mom.name)),
          h("span", { class: "arrow", "aria-label": "was the Chris Mom of" }, "🎁➜"),
          h("span", {}, p.child.name),
          h("span", { title: "Did the Chris Child guess right?" }, p.guessedRight === true ? "🎯" : p.guessedRight === false ? "❌" : "·"),
        ),
      ),
    ),
  );
}

// --- falling snow ---------------------------------------------------------------------------------------------------

function startSnow() {
  const canvas = document.getElementById("snow");
  const ctx = canvas.getContext("2d");
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let flakes = [];
  const resize = () => {
    canvas.width = innerWidth * devicePixelRatio;
    canvas.height = innerHeight * devicePixelRatio;
    const count = Math.min(160, Math.round(innerWidth / 9));
    flakes = Array.from({ length: count }, () => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      r: (Math.random() * 2.4 + 0.8) * devicePixelRatio,
      speed: (Math.random() * 0.8 + 0.4) * devicePixelRatio,
      drift: Math.random() * Math.PI * 2,
    }));
  };
  resize();
  addEventListener("resize", resize);
  const tick = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    for (const f of flakes) {
      f.y += f.speed;
      f.drift += 0.01;
      f.x += Math.sin(f.drift) * 0.4 * devicePixelRatio;
      if (f.y > canvas.height) {
        f.y = -5;
        f.x = Math.random() * canvas.width;
      }
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fill();
    }
    requestAnimationFrame(tick);
  };
  tick();
}

// --- start ----------------------------------------------------------------------------------------------------------

(async () => {
  startSnow();
  try {
    config = await api("GET", "/api/config");
  } catch {
    toast("Could not reach the game server.", "err");
  }
  try {
    me = (await api("GET", "/api/me")).user;
  } catch {
    me = null;
  }
  route();
})();
