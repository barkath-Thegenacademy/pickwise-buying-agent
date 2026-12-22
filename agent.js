import { createAgent, tool } from "langchain";
import { ChatGoogle } from "@langchain/google/node";
import { MemorySaver } from "@langchain/langgraph";
import * as z from "zod";

const Product = z.object({ name:z.string(), score:z.number().min(0).max(100), estimated_price:z.string(), best_for:z.string(), verdict:z.string(), pros:z.array(z.string()).max(5), cons:z.array(z.string()).max(5), evidence_urls:z.array(z.string().url()).min(1) });
const BuyingReport = z.object({ recommendation:z.string(), buying_advice:z.string(), confidence:z.enum(["low","medium","high"]), products:z.array(Product).min(1).max(3) });

export async function runLangGraphBuyingAgent(input) {
  if (!process.env.GOOGLE_API_KEY) throw new AgentConfigError("Add GOOGLE_API_KEY to .env to run the Gemini tool-calling agent.");
  if (!process.env.CONTEXT_DEV_API_KEY) throw new AgentConfigError("Add CONTEXT_DEV_API_KEY to .env for the Context.dev search tool.");
  const {searchWeb, trace, evidence, counts, freshness} = researchSession(input);
  const model=new ChatGoogle({model:process.env.GEMINI_MODEL||DEFAULT_MODEL,apiKey:process.env.GOOGLE_API_KEY,maxRetries:2});
  const agent=createAgent({model,tools:[searchWeb],checkpointer:new MemorySaver(),responseFormat:BuyingReport,systemPrompt:`You are Pickwise, an autonomous product buying agent. You control research with context_web_search.
- Today's UTC date is ${new Date().toISOString().slice(0,10)}. Leave calendar years out of queries unless specified by the shopper. The server applies the requested freshness.
- Plan internally and use live search, never only prior knowledge.
- Research candidates, expert testing, owner reliability, and current prices in the shopper's region.
- Keep every search within the shopper's budget. Send product and review terms only. The search tool adds the shopper's exact budget to each query.
- Adapt later queries to earlier results and resolve conflicts with another search.
- Use 3 to 8 tool calls and stop when evidence is sufficient.
- Every recommendation must cite exact URLs returned by the tool.
- Never invent prices or specifications; say not verified when missing.
- Rank for the shopper's priorities and budget, then return the validated report.`});
  const prompt=`Research and recommend the best purchase.\nProduct: ${input.product}\nBudget: ${input.budget||"not specified"}\nRegion: ${input.region||"not specified"}\nPriorities: ${input.priorities||"balanced value"}\nFreshness: ${freshness}`;
  const startedAt=Date.now(); const threadId=`buying-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const result=await agent.invoke({messages:[{role:"user",content:prompt}]},{configurable:{thread_id:threadId},recursionLimit:24});
  const report=result.structuredResponse;
  if(!report)throw new Error("The agent finished without a structured recommendation.");
  const evidenceList=[...evidence.values()]; const citedSources=[...new Set(report.products.flatMap(product=>product.evidence_urls))];
  return {request:input,trace:[...trace,{label:"Model decision",status:"completed",sources:citedSources.length,reason:`Finished after ${counts.searches} external searches`}],recommendation:report,evidence:evidenceList.map(item=>({...item,categoryLabel:citedSources.includes(item.url)?"Cited evidence":"Research evidence"})),citedSources,partial:report.confidence==="low",stats:{...counts,uniqueSources:evidenceList.length,stopReason:"Model returned final structured answer",durationMs:Date.now()-startedAt}};
}

class AgentConfigError extends Error { constructor(message){super(message);this.status=400;} }

export const DEFAULT_MODEL = "gemini-3.5-flash-lite";

export function researchSession(input, send = fetch) {
  const trace = [], evidence = new Map();
  const counts = { attempts: 0, searches: 0, blocked: 0 };
  const freshness = z.enum(["last_24_hours","last_week","last_month","last_year","any"])
    .parse(input.freshness === "" ? "any" : input.freshness ?? "last_year");
  const years = new Set([input.product,input.priorities].join(" ").match(/\b(?:19|20)\d{2}\b/g));
  const searchWeb = tool(async ({query,numResults}) => {
    counts.attempts++;
    if (counts.searches >= 8) {
      counts.blocked++;
      return JSON.stringify({error:"Search limit reached. Finish now with existing evidence."});
    }
    query = query.replace(/\b(?:19|20)\d{2}\b/g, year =>
      years.has(year) || year === String(new Date().getUTCFullYear()) || input.budget?.includes(year) ? year : ""
    ).replace(/\s+/g," ").trim() || input.product;
    query = constrainSearchBudget(query, input);
    const body = {query,numResults};
    if (freshness !== "any") body.freshness = freshness;
    const start = Date.now();
    const entry = {label:"Context.dev Search",query,freshness,status:"failed",sources:0};
    trace.push(entry);
    counts.searches++;
    try {
      const response = await send("https://api.context.dev/v1/web/search", {
        method:"POST", headers:{"Content-Type":"application/json",
          Authorization:"Bearer "+process.env.CONTEXT_DEV_API_KEY},
        body:JSON.stringify(body), signal:AbortSignal.timeout(30000)
      });
      if (!response.ok) throw new Error("HTTP "+response.status);
      const data = await response.json();
      const raw = data.results ?? data.data?.results ?? data.web_results;
      const results = raw.map((item,i)=>({rank:item.rank??i+1,title:item.title||"Untitled",
        url:item.url||item.link,description:item.description||item.snippet||""}))
        .filter(item=>/^https?:\/\//i.test(item.url));
      for (const item of results) evidence.set(item.url.replace(/\/$/,""),item);
      Object.assign(entry,{status:"completed",sources:results.length});
      return JSON.stringify({query,results,remaining:8-counts.searches});
    } catch (err) {
      entry.error = /^HTTP \d+$/.test(err.message) ? err.message : "Search unavailable";
      return JSON.stringify({error:entry.error});
    } finally {
      entry.durationMs = Date.now()-start;
    }
  },{name:"context_web_search",description:"Search products, reviews and regional prices. The shopper's time filter is applied automatically.",
    schema:z.object({query:z.string().trim().min(1).max(500),numResults:z.number().int().min(1).max(10).default(6)})});
  return {searchWeb, trace, evidence, counts, freshness};
}

export function constrainSearchBudget(query, input) {
  const budget = String(input.budget || "").trim();
  if (!budget) return query;
  // Build the price clause from shopper input. Keep model identifiers like WH-CH720N.
  const suffix = " — budget limit: " + budget;
  const topic = query
    .replace(/(?:\b(?:under|below|over|above|within|up to|less than|more than|at most|at least|between|around|budget(?: of)?|priced at)\s*)?(?:[₹$€£]|\b(?:inr|rs\.?|usd|eur|gbp)\b)?\s*(?<![\w-])\d[\d,.]*(?:\s*[kK]\b)?(?![\w-])(?:\s*(?:inr|rupees|rs\.?|usd|dollars|eur|gbp)\b)?/gi, " ")
    .replace(/\s+/g, " ").trim();
  // Unparsed money wording could introduce a second limit. Use a shopper-only query.
  const ambiguous = /[₹$€£]|\b(?:under|over|above|below|between|at least|at most|up to|thousand|lakh|crore|unlimited|budget|inr|rupees?|dollars?)\b/i.test(topic);
  const terms = ambiguous || !topic ? [input.product,input.region,input.priorities].filter(Boolean).join(" ") : topic;
  return terms.slice(0,500-suffix.length).trimEnd() + suffix;
}
