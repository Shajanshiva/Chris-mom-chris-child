// Vercel entry: every /api/* request comes here (see vercel.json). Static files are served from public/ by Vercel.
import { createHandler, loadConfig } from "../server.js";

export default createHandler(loadConfig());
