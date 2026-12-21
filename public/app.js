const $ = (selector) => document.querySelector(selector);
const form = $("#buyForm");
const button = $("#submitButton");
const report = $("#report");
const loading = $("#loading");
const errorBox = $("#errorBox");

fetch("/api/health").then((r) => r.json()).then((data) => {
  $("#apiStatus").classList.add("online");
  $("#apiStatus").lastChild.textContent = data.configured ? " Gemini agent ready" : " Context.dev + Gemini keys required";
}).catch(() => { $("#apiStatus").lastChild.textContent = " API unavailable"; });

document.querySelectorAll("[data-product]").forEach((item) => item.addEventListener("click", () => { $("#product").value = item.dataset.product; form.requestSubmit(); }));

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = Object.fromEntries(new FormData(form));
  report.hidden = false; loading.hidden = false; errorBox.hidden = true;
  $("#reportTitle").textContent = input.product;
  $("#resultMeta").textContent = "Agent working";
  $("#agentTrace").innerHTML = ""; $("#winner").innerHTML = ""; $("#products").innerHTML = ""; $("#advice").innerHTML = ""; $("#results").innerHTML = ""; $("#evidenceSection").hidden = true;
  button.disabled = true; button.firstElementChild.textContent = "Researching…";
  report.scrollIntoView({ behavior:"smooth", block:"start" });
  try {
    const response = await fetch("/api/buying-agent/run", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(input) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "The buying agent could not finish.");
    render(data);
  } catch (error) {
    errorBox.textContent = error.message; errorBox.hidden = false; $("#resultMeta").textContent = "Run failed";
  } finally {
    loading.hidden = true; button.disabled = false; button.firstElementChild.textContent = "Find my pick";
  }
});

function render(data) {
  const content = data.recommendation || {};
  $("#resultMeta").textContent = `${data.stats.searches} external searches · ${data.stats.blocked} blocked · ${data.stats.uniqueSources} unique sources · ${(data.stats.durationMs/1000).toFixed(1)}s${data.partial ? " · partial" : ""}`;
  $("#agentTrace").innerHTML = data.trace.map((step, index) => `<div class="trace-step"><span>STEP ${index+1}</span><strong>${esc(step.label)}</strong><p>${esc(step.query || step.reason)}</p><span class="${step.status === "completed" ? "done" : ""}">${step.status === "completed" ? `✓ ${step.sources} sources` : `× ${esc(step.error)}`}</span></div>`).join("");
  $("#winner").innerHTML = content.recommendation ? `<span>AGENT'S PICK</span><h3>${esc(content.recommendation)}</h3>` : "";
  const products = Array.isArray(content.products) ? content.products : [];
  $("#products").innerHTML = products.map((product, index) => `<article class="product-card ${index===0 ? "top-pick" : ""}"><div class="product-head"><span>#${index+1}</span><div class="score">${esc(product.score || "—")}<small>/100</small></div></div><h3>${esc(product.name)}</h3><div class="price">${esc(product.estimated_price || "Check current price")}</div><p class="best-for">Best for: ${esc(product.best_for || "Balanced use")}</p><p>${esc(product.verdict)}</p><div class="pros-cons"><div><strong>Pros</strong><ul>${list(product.pros)}</ul></div><div><strong>Cons</strong><ul>${list(product.cons)}</ul></div></div></article>`).join("");
  $("#advice").innerHTML = content.buying_advice ? `<strong>Before you buy</strong><p>${esc(content.buying_advice)}</p>` : "";
  renderEvidence(data.evidence || [], new Set(data.citedSources || []));
}

function renderEvidence(items, cited) {
  $("#evidenceSection").hidden = false;
  $("#results").innerHTML = items.map((item) => `<article class="result-card ${cited.has(item.url) ? "cited" : ""}"><div class="rank">${cited.has(item.url) ? "✓" : esc(String(item.rank).padStart(2,"0"))}</div><div><div class="source">${esc(item.categoryLabel)} · ${esc(host(item.url))}</div><h3>${esc(item.title)}</h3><p>${esc(item.description)}</p></div><a class="open-link" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">↗</a></article>`).join("");
}

function list(items) { return (Array.isArray(items) ? items : []).map((item) => `<li>${esc(item)}</li>`).join(""); }
function host(url) { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return "source"; } }
function esc(value) { const span=document.createElement("span"); span.textContent=value ?? ""; return span.innerHTML; }
