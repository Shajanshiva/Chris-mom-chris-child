/** An error with an HTTP status and a message that is safe to show to the user. */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Reads a JSON body. Requires the JSON content type, which a cross-site HTML form cannot send (CSRF guard). */
export async function readJson(req) {
  if (req.method === "GET" || req.method === "HEAD") return {};
  const type = String(req.headers["content-type"] || "");
  if (!type.startsWith("application/json")) throw new HttpError(415, "Requests must be sent as JSON.");
  if (process.env.VERCEL && "body" in req) {
    // Vercel's Node runtime has already read and parsed the body
    let body;
    try {
      body = req.body;
    } catch {
      throw new HttpError(400, "The request was not valid JSON.");
    }
    return body && typeof body === "object" ? body : {};
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32_000) throw new HttpError(413, "That is too much text.");
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return body && typeof body === "object" ? body : {};
  } catch {
    throw new HttpError(400, "The request was not valid JSON.");
  }
}

export function sendJson(res, status, data) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}
