import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runLangGraphBuyingAgent } from "./agent.js";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PUBLIC = join(ROOT, "public");

await loadEnv(join(ROOT, ".env"));
const PORT = Number(process.env.PORT || 3000);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

export function buildSearchPayload(input) {
  const query = String(input?.query || "").trim();
  if (!query) throw new HttpError(400, "Enter a question or search topic.");
  if (query.length > 500) throw new HttpError(400, "Search queries must be 500 characters or fewer.");

  const numResults = Math.min(20, Math.max(1, Number(input?.numResults) || 8));
  const payload = { query, numResults };
  const validFreshness = new Set(["last_24_hours", "last_week", "last_month", "last_year"]);
  if (validFreshness.has(input?.freshness)) payload.freshness = input.freshness;

  const domains = String(input?.includeDomains || "")
    .split(",")
    .map((domain) => domain.trim().replace(/^https?:\/\//, "").replace(/\/$/, ""))
    .filter(Boolean)
    .slice(0, 20);
  if (domains.length) payload.includeDomains = domains;

  return payload;
}

export function normalizeResults(data) {
  const list = data?.results || data?.data?.results || data?.web_results || [];
  return list.map((item, index) => ({
    rank: item.rank ?? index + 1,
    title: item.title || item.name || "Untitled result",
    url: item.url || item.link || "",
    description: item.description || item.snippet || item.text || "No description returned.",
    publishedAt: item.published_at || item.publishedAt || item.date || null,
  })).filter((item) => item.url);
}

async function searchContext(input) {
  const payload = buildSearchPayload(input);
  const headers = { "Content-Type": "application/json", Accept: "application/json" };
  if (process.env.CONTEXT_DEV_API_KEY) {
    headers.Authorization = `Bearer ${process.env.CONTEXT_DEV_API_KEY}`;
  }

  let response;
  try {
    response = await fetch("https://api.context.dev/v1/web/search", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new HttpError(502, error.name === "TimeoutError" ? "Context.dev took too long to respond." : "Could not reach Context.dev.");
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const messages = {
      401: "The Context.dev API key is missing or invalid.",
      402: "The Context.dev account does not have enough credits.",
      429: "Context.dev rate limit reached. Please try again shortly.",
    };
    throw new HttpError(response.status, data.message || messages[response.status] || "Context.dev search failed.", data.error_code);
  }

  return {
    query: payload.query,
    results: normalizeResults(data),
    requestId: data.request_id || response.headers.get("x-request-id"),
    creditsUsed: data.key_metadata?.credits_consumed ?? response.headers.get("x-credits-used"),
    keyMode: process.env.CONTEXT_DEV_API_KEY ? "authenticated" : "keyless",
  };
}

export function createResearchPlan(subject, objective = "market landscape, recent developments, opportunities, and risks") {
  const cleanSubject = String(subject || "").trim();
  const cleanObjective = String(objective || "").trim();
  if (!cleanSubject) throw new HttpError(400, "Enter a company, market, or technology to investigate.");
  if (cleanSubject.length > 180 || cleanObjective.length > 500) throw new HttpError(400, "Research input is too long.");
  return [
    { id: "landscape", label: "Landscape", query: `${cleanSubject} market landscape competitors positioning ${cleanObjective}` },
    { id: "momentum", label: "Recent momentum", query: `${cleanSubject} latest news launches partnerships funding 2026` },
    { id: "voice", label: "Market voice", query: `${cleanSubject} customer reviews analyst opinions strengths weaknesses` },
    { id: "risk", label: "Risks & openings", query: `${cleanSubject} risks challenges regulation opportunities trends` },
  ].map((step) => ({ ...step, query: step.query.slice(0, 500) }));
}

export function dedupeEvidence(stepResults) {
  const seen = new Set();
  const evidence = [];
  for (const step of stepResults) for (const result of step.results) {
    let key = result.url.toLowerCase().replace(/\/$/, "");
    try { const url = new URL(result.url); key = `${url.hostname}${url.pathname}`.replace(/\/$/, "").toLowerCase(); } catch {}
    if (seen.has(key)) continue;
    seen.add(key);
    evidence.push({ ...result, category: step.id, categoryLabel: step.label });
  }
  return evidence;
}

async function runResearchAgent(input) {
  const plan = createResearchPlan(input?.subject, input?.objective);
  const startedAt = Date.now();
  const executions = await Promise.allSettled(plan.map(async (step) => {
    const response = await searchContext({ query: step.query, numResults: 5, freshness: input?.freshness || "last_year" });
    return { ...step, results: response.results, requestId: response.requestId };
  }));
  const completed = executions.filter((item) => item.status === "fulfilled").map((item) => item.value);
  const failed = executions.filter((item) => item.status === "rejected");
  if (!completed.length) throw failed[0]?.reason || new HttpError(502, "Every research step failed.");
  const evidence = dedupeEvidence(completed);
  return {
    subject: String(input.subject).trim(),
    objective: String(input.objective || "Market landscape, momentum, opportunities, and risks").trim(),
    plan,
    trace: executions.map((item, index) => item.status === "fulfilled"
      ? { id: plan[index].id, label: plan[index].label, status: "completed", sources: item.value.results.length, requestId: item.value.requestId }
      : { id: plan[index].id, label: plan[index].label, status: "failed", error: item.reason?.message || "Step failed" }),
    findings: completed.map((step) => ({ category: step.label, summary: step.results.slice(0, 3).map((result) => result.description).filter(Boolean), sourceCount: step.results.length })),
    evidence,
    stats: { searches: plan.length, completed: completed.length, uniqueSources: evidence.length, durationMs: Date.now() - startedAt },
  };
}

export function createBuyingPlan(input) {
  const product = String(input?.product || "").trim();
  const budget = String(input?.budget || "").trim();
  const region = String(input?.region || "").trim();
  const priorities = String(input?.priorities || "").trim();
  if (!product) throw new HttpError(400, "Enter the product you want to buy.");
  if (product.length > 180 || budget.length > 80 || region.length > 80 || priorities.length > 500) {
    throw new HttpError(400, "Buying request is too long.");
  }
  const context = [budget && `budget ${budget}`, region && `available in ${region}`, priorities].filter(Boolean).join(" ");
  return [
    { id: "candidates", label: "Discover candidates", query: `best ${product} ${context} comparison` },
    { id: "reviews", label: "Check expert reviews", query: `${product} ${context} expert reviews tests drawbacks` },
    { id: "owners", label: "Check owner feedback", query: `${product} ${context} long term user reviews common problems` },
    { id: "prices", label: "Verify prices", query: `${product} ${context} current price deals buy` },
  ].map((step) => ({ ...step, query: step.query.trim().slice(0, 500) }));
}

export function createAgentState(input) {
  createBuyingPlan(input);
  return {
    goal: { product: String(input.product).trim(), budget: String(input.budget || "").trim(), region: String(input.region || "").trim(), priorities: String(input.priorities || "").trim() },
    step: 0, maxSteps: 7, observations: [], evidence: [],
    attempts: { candidates: 0, reviews: 0, owners: 0, prices: 0 },
    coverage: { candidates: 0, reviews: 0, owners: 0, prices: 0 }, status: "running",
  };
}

export function decideNextAction(state) {
  const enough = Object.values(state.coverage).every((count) => count >= 3);
  if (state.step >= state.maxSteps || (enough && state.evidence.length >= 12)) return { type: "finish", reason: enough ? "Evidence threshold reached" : "Step budget reached" };
  const gaps = Object.entries(state.coverage).filter(([intent]) => state.attempts[intent] < 2).sort((a, b) => a[1] - b[1]);
  if (!gaps.length) return { type: "finish", reason: "All research paths attempted" };
  const intent = gaps[0][0];
  const { product, budget, region, priorities } = state.goal;
  const context = [budget && `under ${budget}`, region && `in ${region}`, priorities].filter(Boolean).join(" ");
  const retry = state.attempts[intent] ? "independent sources alternatives" : "";
  const queries = {
    candidates: `best ${product} ${context} comparison ${retry}`,
    reviews: `${product} ${context} expert review test benchmark drawbacks ${retry}`,
    owners: `${product} ${context} long term owner review reliability common problems ${retry}`,
    prices: `${product} ${context} current price availability retailer deal ${retry}`,
  };
  const labels = { candidates: "Discover candidates", reviews: "Verify expert testing", owners: "Investigate owner experience", prices: "Check price & availability" };
  return { type: "search", intent, label: labels[intent], query: queries[intent].replace(/\s+/g, " ").trim().slice(0, 500) };
}

export function applyObservation(state, action, result, error = null) {
  state.step += 1;
  state.attempts[action.intent] += 1;
  const results = result?.results || [];
  state.observations.push({ action, status: error ? "failed" : "completed", sources: results.length, error: error?.message, requestId: result?.requestId, results });
  if (!error) {
    state.coverage[action.intent] += results.length;
    state.evidence = dedupeEvidence(state.observations.filter((item) => item.results.length).map((item) => ({ id: item.action.intent, label: item.action.label, results: item.results })));
  }
  return state;
}

export function buildBuyingInsights(state) {
  const priorityTerms = state.goal.priorities.toLowerCase().split(/[^a-z0-9]+/).filter((term) => term.length > 3);
  const ranked = state.evidence.map((item) => {
    const text = `${item.title} ${item.description}`.toLowerCase();
    const matches = priorityTerms.filter((term) => text.includes(term)).length;
    return { ...item, agentScore: Math.min(95, 55 + matches * 7 + (/review|test|comparison|official/.test(text) ? 8 : 0) + Math.max(0, 10 - item.rank)) };
  }).sort((a, b) => b.agentScore - a.agentScore);
  const products = ranked.slice(0, 3).map((item) => ({
    name: item.title, score: item.agentScore, estimated_price: "Verify current retailer price",
    best_for: state.goal.priorities || "Balanced value", verdict: item.description,
    pros: [`Supported by ${item.categoryLabel.toLowerCase()} evidence`, `Source: ${new URL(item.url).hostname}`],
    cons: ["Search snippets may omit specifications", "Confirm price, warranty, and availability"],
  }));
  return {
    recommendation: products[0] ? `Start with “${products[0].name}” and verify it against the cited source.` : "Not enough evidence for a shortlist.",
    buying_advice: `Built directly from search evidence without a synthesis API. Confidence is ${state.evidence.length >= 12 ? "moderate" : "low"}; verify decisive facts before purchasing.`, products,
  };
}

async function runBuyingAgent(input) {
  const state = createAgentState(input);
  const startedAt = Date.now();
  while (state.status === "running") {
    const action = decideNextAction(state);
    if (action.type === "finish") { state.status = "completed"; state.stopReason = action.reason; break; }
    try { applyObservation(state, action, await searchContext({ query: action.query, numResults: 6, freshness: input?.freshness })); }
    catch (error) { applyObservation(state, action, null, error); }
  }
  if (!state.evidence.length) throw new HttpError(502, "The agent exhausted its search budget without finding evidence.");
  const recommendation = buildBuyingInsights(state);
  const citedSources = recommendation.products.map((product) => state.evidence.find((item) => item.title === product.name)?.url).filter(Boolean);
  return {
    request: { ...state.goal, budget: state.goal.budget || "Not specified", region: state.goal.region || "Not specified", priorities: state.goal.priorities || "Balanced value" },
    trace: [...state.observations.map(({ action, status, sources, error }) => ({ label: action.label, query: action.query, status, sources, error })), { label: "Stop", status: "completed", sources: state.evidence.length, reason: state.stopReason }],
    recommendation, evidence: state.evidence, citedSources,
    partial: !Object.values(state.coverage).every((count) => count >= 3),
    stats: { searches: state.step, uniqueSources: state.evidence.length, coverage: state.coverage, stopReason: state.stopReason, durationMs: Date.now() - startedAt },
  };
}

async function handler(req, res) {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (req.method === "GET" && url.pathname === "/api/health") {
      return json(res, 200, { ok: true, configured: Boolean(process.env.CONTEXT_DEV_API_KEY && process.env.GOOGLE_API_KEY), searchConfigured: Boolean(process.env.CONTEXT_DEV_API_KEY), modelConfigured: Boolean(process.env.GOOGLE_API_KEY), modelProvider: "Gemini" });
    }
    if (req.method === "POST" && url.pathname === "/api/search") {
      const input = await readJson(req);
      return json(res, 200, await searchContext(input));
    }
    if (req.method === "POST" && url.pathname === "/api/agent/run") {
      const input = await readJson(req);
      return json(res, 200, await runResearchAgent(input));
    }
    if (req.method === "POST" && url.pathname === "/api/buying-agent/run") {
      const input = await readJson(req);
      createBuyingPlan(input);
      return json(res, 200, await runLangGraphBuyingAgent(input));
    }
    if (req.method !== "GET") throw new HttpError(404, "Route not found.");

    const pathname = url.pathname === "/" ? "/index.html" : url.pathname;
    if (pathname.includes("..")) throw new HttpError(400, "Invalid path.");
    const file = await readFile(join(PUBLIC, pathname));
    res.writeHead(200, { "Content-Type": MIME[extname(pathname)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(file);
  } catch (error) {
    if (error?.code === "ENOENT") return json(res, 404, { error: "Not found." });
    json(res, error.status || 500, { error: error.message || "Unexpected server error.", code: error.code || null });
  }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 20_000) reject(new HttpError(413, "Request is too large."));
    });
    req.on("end", () => {
      try { resolve(JSON.parse(body || "{}")); }
      catch { reject(new HttpError(400, "Request body must be valid JSON.")); }
    });
    req.on("error", reject);
  });
}

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function loadEnv(path) {
  try {
    const text = await readFile(path, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/i);
      if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
    }
  } catch (error) { if (error.code !== "ENOENT") throw error; }
}

class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

if (process.env.NODE_ENV !== "test") {
  http.createServer(handler).listen(PORT, "127.0.0.1", () => {
    console.log(`Pickwise running at http://127.0.0.1:${PORT}`);
    if (!process.env.GOOGLE_API_KEY || !process.env.CONTEXT_DEV_API_KEY) console.log("Add both keys to .env and restart to run live research.");
  });
}
