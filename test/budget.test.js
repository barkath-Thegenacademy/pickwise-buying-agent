import test from "node:test";
import assert from "node:assert/strict";
import {researchSession} from "../agent.js";

test("every external search carries the shopper's cap, including model follow-ups", async () => {
  const sent = [];
  const session = researchSession({product:"headphones",budget:"₹12,000",region:"India"}, async (_, options) => {
    sent.push(JSON.parse(options.body).query);
    return Response.json({results:[]});
  });
  for (const query of ["best ANC headphones under 15000 india","headphones ₹15,000","Sony WH-CH720N reviews","headphones under fifteen thousand rupees"]) {
    await session.searchWeb.invoke({query});
  }
  assert.ok(sent.every(q => q.endsWith("budget limit: ₹12,000") && !/15,?000|fifteen/.test(q)));
  assert.ok(sent[2].includes("WH-CH720N"));
  assert.deepEqual(session.trace.map(s => s.query),sent);
});
