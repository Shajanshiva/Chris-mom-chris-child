import crypto from "node:crypto";
import { HttpError } from "./http.js";

/**
 * Draws the secret pairs: shuffles the players and joins them in ONE circle (each gives to the next).
 * Nobody draws themselves, and no two people draw each other (A -> B and B -> A would give both away).
 * @param {string[]} emails
 * @returns {Record<string, string>} momEmail -> childEmail
 */
export function drawPairs(emails) {
  if (emails.length < 3) throw new HttpError(409, "You need at least 3 players to draw names.");
  const ring = [...emails];
  for (let i = ring.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [ring[i], ring[j]] = [ring[j], ring[i]];
  }
  const pairs = {};
  ring.forEach((email, i) => {
    pairs[email] = ring[(i + 1) % ring.length];
  });
  return pairs;
}

const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L: easy to read out and type

/** A 6-character invite code not in `taken`. */
export function newCode(taken) {
  for (;;) {
    let code = "";
    for (let i = 0; i < 6; i++) code += CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)];
    if (!taken.has(code)) return code;
  }
}
