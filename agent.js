import { createAgent, tool } from "langchain";
import { ChatGoogle } from "@langchain/google/node";
import { MemorySaver } from "@langchain/langgraph";
import * as z from "zod";

const Product = z.object({ name:z.string(), score:z.number().min(0).max(100), estimated_price:z.string(), best_for:z.string(), verdict:z.string(), pros:z.array(z.string()).max(5), cons:z.array(z.string()).max(5), evidence_urls:z.array(z.string().url()).min(1) });
const BuyingReport = z.object({ recommendation:z.string(), buying_advice:z.string(), confidence:z.enum(["low","medium","high"]), products:z.array(Product).min(1).max(3) });

export async function runLangGraphBuyingAgent(input) {
  if (!process.env.GOOGLE_API_KEY) throw new AgentConfigError("Add GOOGLE_API_KEY to .env to run the Gemini tool-calling agent.");
  if (!process.env.CONTEXT_DEV_API_KEY) throw new AgentConfigError("Add CONTEXT_DEV_API_KEY to .env for the Context.dev search tool.");
  const trace=[]; const evidence=new Map(); let toolCalls=0;
  const searchWeb = tool(async ({query,numResults,freshness}) => {
    toolCalls += 1;
    if (toolCalls > 8) return JSON.stringify({error:"Tool-call budget exhausted. Finish with available evidence."});
    const startedAt=Date.now(); const body={query,numResults:Math.min(numResults||6,10)};
    if (freshness && freshness!=="any") body.freshness=freshness;
    const response=await fetch("https://api.context.dev/v1/web/search",{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json",Authorization:`Bearer ${process.env.CONTEXT_DEV_API_KEY}`},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
    const data=await response.json().catch(()=>({}));
    if(!response.ok){trace.push({label:"Context.dev Search",query,status:"failed",sources:0,error:data.message||`HTTP ${response.status}`});return JSON.stringify({error:data.message||"Search failed",error_code:data.error_code});}
    const raw=data.results||data.data?.results||data.web_results||[];
    const results=raw.map((item,index)=>({rank:item.rank??index+1,title:item.title||"Untitled",url:item.url||item.link,description:item.description||item.snippet||""})).filter(item=>item.url);
    for(const result of results)evidence.set(result.url.replace(/\/$/,""),result);
    trace.push({label:"Context.dev Search",query,status:"completed",sources:results.length,durationMs:Date.now()-startedAt});
    return JSON.stringify({query,results});
  },{name:"context_web_search",description:"Search the live web with Context.dev. Use repeatedly to discover products, verify specifications, compare expert tests, inspect owner problems, and check regional prices.",schema:z.object({query:z.string().min(1).max(500),numResults:z.number().int().min(1).max(10).default(6),freshness:z.enum(["last_24_hours","last_week","last_month","last_year","any"]).default("last_year")})});

  const model=new ChatGoogle({model:process.env.GEMINI_MODEL||"gemini-2.5-flash",apiKey:process.env.GOOGLE_API_KEY,maxRetries:2});
  const agent=createAgent({model,tools:[searchWeb],checkpointer:new MemorySaver(),responseFormat:BuyingReport,systemPrompt:`You are Pickwise, an autonomous product buying agent. You control research with context_web_search.
- Plan internally and use live search, never only prior knowledge.
- Research candidates, expert testing, owner reliability, and current prices in the shopper's region.
- Adapt later queries to earlier results and resolve conflicts with another search.
- Use 3 to 8 tool calls and stop when evidence is sufficient.
- Every recommendation must cite exact URLs returned by the tool.
- Never invent prices or specifications; say not verified when missing.
- Rank for the shopper's priorities and budget, then return the validated report.`});
  const prompt=`Research and recommend the best purchase.\nProduct: ${input.product}\nBudget: ${input.budget||"not specified"}\nRegion: ${input.region||"not specified"}\nPriorities: ${input.priorities||"balanced value"}\nFreshness: ${input.freshness||"last_year"}`;
  const startedAt=Date.now(); const threadId=`buying-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const result=await agent.invoke({messages:[{role:"user",content:prompt}]},{configurable:{thread_id:threadId},recursionLimit:24});
  const report=result.structuredResponse;
  if(!report)throw new Error("The agent finished without a structured recommendation.");
  const evidenceList=[...evidence.values()]; const citedSources=[...new Set(report.products.flatMap(product=>product.evidence_urls))];
  return {request:input,trace:[...trace,{label:"Model decision",status:"completed",sources:citedSources.length,reason:`Finished after ${toolCalls} external tool calls`}],recommendation:report,evidence:evidenceList.map(item=>({...item,categoryLabel:citedSources.includes(item.url)?"Cited evidence":"Research evidence"})),citedSources,partial:report.confidence==="low",stats:{searches:toolCalls,uniqueSources:evidenceList.length,stopReason:"Model returned final structured answer",durationMs:Date.now()-startedAt}};
}

class AgentConfigError extends Error { constructor(message){super(message);this.status=400;} }
