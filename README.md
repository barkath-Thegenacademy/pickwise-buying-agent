# Pickwise — LangGraph Product Buying Agent

The default is `gemini-3.5-flash-lite`. Remove any older `GEMINI_MODEL` override to use the default. The server applies the shopper's freshness selection to every search. The trace counts external requests, including failures, separately from attempts blocked after eight requests.

A model-directed product buying agent built with LangChain and LangGraph. A shopper provides a product, budget, region, and priorities. Gemini decides which searches to run, observes each result, adapts subsequent searches, resolves evidence gaps, and chooses when to return a validated recommendation. Context.dev Search is its only external research tool.

## Run it

Requires Node.js 20 or newer.

1. Copy `.env.example` to `.env`.
2. Add both `CONTEXT_DEV_API_KEY` and `GOOGLE_API_KEY`. Keep them server-side and never commit `.env`.
3. Start the app:

```powershell
npm start
```

Open `http://localhost:3000`.

Context.dev currently permits basic keyless web searches, so the demo can run before a key is added. Once `CONTEXT_DEV_API_KEY` is present, the server automatically sends it as a bearer token.

## Test

```powershell
npm test
```

## Architecture

- `public/` — responsive, accessible search UI; no API secrets.
- `agent.js` — LangChain agent harness, LangGraph checkpoint memory, structured output schema, prompt and Context.dev tool.
- `server.js` — HTTP API, validation and static application server.
- The model chooses tool calls; LangGraph maintains messages and loops until the model returns the final structured report.
- `POST https://api.context.dev/v1/web/search` is the only web intelligence API.
- Gemini supplies reasoning and tool selection; it is not used as a search provider.
- A hard eight-tool-call budget and LangGraph recursion limit prevent runaway execution.
- `test/` — validation and response-normalization tests using Node's test runner.

The backend accepts `query`, `numResults`, `freshness`, and optional comma-separated `includeDomains`. It caps result count and query length, forwards only supported fields, keeps credentials server-side, applies a 30-second timeout, and maps common API failures into readable messages.

API documentation: https://docs.context.dev/search/overview
