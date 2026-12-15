import crypto from "node:crypto";
import { HttpError } from "./http.js";

const COOKIE = "cm_session";
const MAX_AGE_S = 30 * 24 * 3600; // 30 days: the whole Christmas season

const scryptAsync = (password, salt) =>
  new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, derivedKey) => (err ? reject(err) : resolve(derivedKey)));
  });

/** Hashes a password with a per-user random salt using scrypt. */
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await scryptAsync(password, salt);
  return `scrypt:${salt}:${derived.toString("hex")}`;
}

/** Constant-time password check against a stored scrypt hash. */
export async function verifyPassword(password, stored) {
  if (!stored || typeof stored !== "string") return false;
  const [scheme, salt, hashHex] = stored.split(":");
  if (scheme !== "scrypt" || !salt || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scryptAsync(password, salt);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/**
 * Login with Google (Google Identity Services ID token, checked with Google) and a signed session cookie.
 * @param {{ secret: string, googleClientId: string, allowedDomain: string, secureCookie: boolean }} opts
 */
export function createAuth({ secret, googleClientId, allowedDomain, secureCookie }) {
  const sign = (s) => crypto.createHmac("sha256", secret).update(s).digest("base64url");
  const attrs = `HttpOnly; Path=/; SameSite=Lax${secureCookie ? "; Secure" : ""}`;

  function issue(res, email) {
    const payload = Buffer.from(JSON.stringify({ e: email, x: Date.now() + MAX_AGE_S * 1000 })).toString("base64url");
    res.setHeader("Set-Cookie", `${COOKIE}=${payload}.${sign(payload)}; ${attrs}; Max-Age=${MAX_AGE_S}`);
  }

  function clear(res) {
    res.setHeader("Set-Cookie", `${COOKIE}=; ${attrs}; Max-Age=0`);
  }

  /** @returns {string | null} the signed-in email */
  function read(req) {
    const raw = String(req.headers.cookie || "")
      .split(/;\s*/)
      .find((c) => c.startsWith(`${COOKIE}=`));
    if (!raw) return null;
    const [payload, sig] = raw.slice(COOKIE.length + 1).split(".");
    if (!payload || !sig) return null;
    const want = Buffer.from(sign(payload));
    const got = Buffer.from(sig);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    try {
      const { e, x } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      return typeof e === "string" && x > Date.now() ? e : null;
    } catch {
      return null;
    }
  }

  function checkDomain(email) {
    if (allowedDomain && !email.endsWith(`@${allowedDomain}`)) {
      throw new HttpError(403, `Please sign in with your @${allowedDomain} Google account.`);
    }
  }

  /** Checks a Google ID token with Google and returns the person in it. */
  async function verifyGoogle(credential) {
    if (!googleClientId) throw new HttpError(400, "Google sign-in is not set up on this server yet (GOOGLE_CLIENT_ID is empty).");
    if (!credential) throw new HttpError(400, "Google did not send a sign-in token.");
    let token;
    try {
      const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
      if (!r.ok) throw new HttpError(401, "Google could not confirm this sign-in. Please try again.");
      token = await r.json();
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(502, "Could not reach Google to confirm the sign-in. Check the internet connection.");
    }
    if (token.aud !== googleClientId) throw new HttpError(401, "This sign-in was made for a different app.");
    if (!["accounts.google.com", "https://accounts.google.com"].includes(token.iss)) throw new HttpError(401, "This sign-in did not come from Google.");
    if (String(token.email_verified) !== "true") throw new HttpError(401, "Your Google email address is not verified.");
    if (Number(token.exp) * 1000 < Date.now()) throw new HttpError(401, "The sign-in has expired. Please try again.");
    const email = String(token.email).toLowerCase();
    checkDomain(email);
    return { email, name: token.name || email.split("@")[0], picture: token.picture || "" };
  }

  return { issue, clear, read, verifyGoogle, checkDomain, hashPassword, verifyPassword };
}
