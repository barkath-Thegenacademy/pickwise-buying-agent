import test from "node:test";
import assert from "node:assert/strict";
import {researchSession,DEFAULT_MODEL} from "../agent.js";

test("Gemini default and shopper-selected month survive model arguments",async()=>{
  assert.equal(DEFAULT_MODEL,"gemini-3.5-flash-lite");
  const bodies=[];
  const session=researchSession({product:"headphones",freshness:"last_month"},async (_,opts)=>{
    bodies.push(JSON.parse(opts.body));
    return Response.json({results:[]});
  });
  await Promise.all(Array.from({length:9},()=>session.searchWeb.invoke({query:"headphones 2024 India",freshness:"last_year"})));
  assert.equal(bodies.length,8);
  assert.ok(bodies.every(b=>b.query==="headphones India" && b.freshness==="last_month"));
  assert.deepEqual(session.counts,{attempts:9,searches:8,blocked:1});
  assert.equal(session.trace.length,8);
});

test("any time omits filter and preserves explicit year even on failed searches",async()=>{
  let body;
  const session=researchSession({product:"2024 laptop",freshness:""},async (_,opts)=>{
    body=JSON.parse(opts.body);
    return new Response(null,{status:429});
  });
  await session.searchWeb.invoke({query:"2024 laptop"});
  assert.equal(body.query,"2024 laptop");
  assert.equal("freshness" in body,false);
  assert.equal(session.trace[0].status,"failed");
  assert.equal(session.counts.searches,1);
});
