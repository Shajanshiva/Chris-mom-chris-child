import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openStore, randomSecret } from "./src/store.js";
import { createAuth } from "./src/auth.js";
import { createApi } from "./src/api.js";
import { sendJson } from "./src/http.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, "public");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export function loadConfig(env = process.env, argv = process.argv) {
  return {
    port: Number(env.PORT) || 3000,
    googleClientId: String(env.GOOGLE_CLIENT_ID || "").trim(),
    allowedDomain: String(env.ALLOWED_DOMAIN || "").trim().toLowerCase().replace(/^@/, ""),
    devLogin: argv.includes("--dev") && !env.VERCEL, // never on Vercel
    sessionSecret: String(env.SESSION_SECRET || ""),
    secureCookie: env.SECURE_COOKIE === "1" || Boolean(env.VERCEL),
    databaseUrl: String(env.DATABASE_URL || "").trim(),
    dataDir: path.resolve(ROOT, env.DATA_DIR || "data"),
  };
}

/**
 * The request handler (API + static files). The database opens on the first request and is reused after.
 * `config.pglite: "memory"` keeps PGlite in memory (the tests).
 */
export function createHandler(config) {
  let ready = null;
  const start = async () => {
    if (process.env.VERCEL && !config.databaseUrl) throw new Error("DATABASE_URL is not set: on Vercel the game needs a Postgres database (Neon). See README.md.");
    const store = await openStore({
      databaseUrl: config.databaseUrl,
      pgliteDir: config.pglite === "memory" ? undefined : path.join(config.dataDir, "pglite"),
    });
    // the cookie-signing secret: SESSION_SECRET, or a random one made once and kept in the database
    const secret = config.sessionSecret || (await store.setting("session_secret", randomSecret));
    const auth = createAuth({ ...config, secret });
    return { store, api: createApi({ store, auth, config }) };
  };

  const handler = async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups"); // the Google sign-in pop-up
    try {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname.startsWith("/api/")) {
        ready ??= start().catch((err) => {
          ready = null; // try again on the next request (the database may come up later)
          throw err;
        });
        const { api } = await ready;
        return await api(req, res, url);
      }
      serveStatic(req, res, url.pathname);
    } catch (err) {
      console.error(err);
      if (!res.headersSent) sendJson(res, 500, { error: "Something went wrong on the server." });
      else res.end();
    }
  };
  handler.ready = () => (ready ??= start());
  handler.close = async () => ready && (await (await ready).store.close());
  return handler;
}

export function createApp(config) {
  const handler = createHandler(config);
  const server = http.createServer(handler);
  server.handler = handler;
  return server;
}

function serveStatic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405);
    return res.end();
  }
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    rel = "/";
  }
  const publicDir = fs.existsSync(PUBLIC) ? PUBLIC : path.join(process.cwd(), "public");
  let file = path.join(publicDir, path.normalize(rel === "/" ? "/index.html" : rel));
  if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    file = path.join(publicDir, "index.html");
  }
  if (!fs.existsSync(file)) {
    res.writeHead(404);
    return res.end();
  }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(file).pipe(res);
}

export default createHandler(loadConfig());

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  if (config.devLogin) console.warn("⚠  Test sign-in is ON (--dev): anyone on this computer can sign in as any email. Never use --dev for the real game.");
  if (!config.googleClientId) console.warn("⚠  GOOGLE_CLIENT_ID is empty: Google sign-in is off. See README.md, \"Set up Google sign-in\".");
  const app = createApp(config);
  try {
    const { store } = await app.handler.ready();
    console.log(`🗄  Database: ${store.engine === "postgres" ? `PostgreSQL (${new URL(config.databaseUrl).host}${new URL(config.databaseUrl).pathname})` : store.engine}`);
  } catch (err) {
    console.error(`✖ Could not open the database: ${err.message}`);
    process.exit(1);
  }
  app.listen(config.port, () => {
    console.log(`🎄 Chris Mom – Chris Child is running at http://localhost:${config.port}`);
  });
}
