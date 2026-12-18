import test from "node:test";
import assert from "node:assert/strict";
process.env.NODE_ENV = "test";
const { buildSearchPayload, normalizeResults, createResearchPlan, dedupeEvidence, createBuyingPlan, createAgentState, decideNextAction, applyObservation, buildBuyingInsights } = await import("../server.js");

test("buildSearchPayload trims and constrains user input", () => {
  assert.deepEqual(buildSearchPayload({ query:"  batteries  ", numResults:99, freshness:"last_week", includeDomains:"https://nature.com/, arxiv.org" }), {
    query:"batteries", numResults:20, freshness:"last_week", includeDomains:["nature.com","arxiv.org"]
  });
});

test("buildSearchPayload rejects empty queries", () => {
  assert.throws(() => buildSearchPayload({ query:"   " }), /Enter a question/);
});

test("normalizeResults supports common response wrappers", () => {
  assert.deepEqual(normalizeResults({ data:{ results:[{ title:"Result", url:"https://example.com", snippet:"Summary" }] } })[0], {
    rank:1, title:"Result", url:"https://example.com", description:"Summary", publishedAt:null
  });
});

test("research agent creates four investigation steps", () => {
  const plan = createResearchPlan("Battery startups", "find investment opportunities");
  assert.equal(plan.length, 4);
  assert.deepEqual(plan.map((step) => step.id), ["landscape", "momentum", "voice", "risk"]);
  assert.ok(plan.every((step) => step.query.includes("Battery startups")));
});

test("agent deduplicates evidence across steps", () => {
  const evidence = dedupeEvidence([
    { id:"a", label:"A", results:[{ url:"https://example.com/story/", title:"One" }] },
    { id:"b", label:"B", results:[{ url:"https://example.com/story", title:"Duplicate" }, { url:"https://other.com", title:"Two" }] },
  ]);
  assert.equal(evidence.length, 2);
  assert.equal(evidence[0].categoryLabel, "A");
});

test("agent chooses the largest evidence gap dynamically", () => {
  const state = createAgentState({ product:"Noise-cancelling headphones", budget:"$300", region:"US", priorities:"comfort" });
  assert.equal(decideNextAction(state).intent, "candidates");
  state.coverage.candidates = 6;
  assert.equal(decideNextAction(state).intent, "reviews");
});

test("buying agent requires a product", () => {
  assert.throws(() => createBuyingPlan({ product:" " }), /Enter the product/);
});

test("agent observes tool results and updates memory", () => {
  const state = createAgentState({ product:"Headphones", priorities:"comfort" });
  const action = decideNextAction(state);
  applyObservation(state, action, { results:[{ rank:1, title:"Model review", url:"https://example.com/review", description:"Comfortable option" }] });
  assert.equal(state.step, 1);
  assert.equal(state.evidence.length, 1);
  assert.equal(state.coverage.candidates, 1);
  assert.equal(buildBuyingInsights(state).products[0].score, 79);
});
