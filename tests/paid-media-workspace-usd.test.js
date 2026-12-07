const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const workspace = require("../paid-media-workspace.js");
const { projectUSD, canExportUSD, formatUSD } = workspace;
const source = readFileSync(require.resolve("../paid-media-workspace.js"), "utf8");

function ad(currency, spend, id = "ad") {
  return { key: JSON.stringify(["meta", "account", id]), platform: "meta", accountId: "account", adId: id,
    campaignId: "campaign", name: "Pieza " + id, campaignName: "Campana", currency, spend,
    impressions: 100, original: true, hasMedia: true, mediaKind: "image", timeZone: "America/Guatemala" };
}
function summary(ads) {
  return { dataVersion: "a".repeat(64), campaignCount: 1, adCount: ads.length, ads,
    totalsByCurrency: ads.map(a => ({ currency: a.currency, spend: a.spend, partial: false })),
    dailySeries: ads.map(a => ({ date: "2026-11-01", currency: a.currency, spend: a.spend })),
    platformBreakdown: [{ platform: "meta", campaignCount: 1, adCount: ads.length,
      totalsByCurrency: ads.map(a => ({ currency: a.currency, spend: a.spend, partial: false })) }],
    accounts: [{ id: "account", name: "Cuenta", platform: "meta", currency: ads[0]?.currency, timeZone: "America/Guatemala" }],
    campaigns: [{ id: "campaign", accountId: "account", platform: "meta", name: "Campana" }],
    coverage: { complete: true, lastUpdated: "2026-11-06", warnings: [] } };
}
function freeze(value) {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

function withReferenceUsd(input, amount, { pending = false } = {}) {
  const { dataVersion, ads } = input, date = "2026-11-01";
  const total = { currency: "USD", spend: pending ? null : amount, partial: pending };
  return Object.assign({}, input, { usdView: {
    contract: "lumen-usd-view-v1", method: "banguat-reference-daily", dataVersion,
    rateBasis: pending ? [] : [{ date, gtqPerUsd: "7.63985", reference: "https://banguat.gob.gt/tipo_cambio" }],
    totals: [total], daily: [{ ...total, date }], platforms: [{ platform: "meta", spend: total.spend, partial: pending }],
    ads: ads.map(({ key }) => ({ key, spend: total.spend, partial: pending })),
  } });
}

test("native USD remains exact, with no input mutation or authorization identity changes", () => {
  const input = freeze(summary([ad("USD", 12.345)]));
  const before = JSON.stringify(input), view = projectUSD(input);
  assert.equal(view.ads[0].usdAmount, 12.345);
  assert.equal(view.totalsByCurrency[0].usdAmount, 12.345);
  assert.equal(view.usdCoverage.pending, false);
  assert.equal(view.usdCoverage.partial, false);
  assert.deepEqual(view.usdCoverage.warnings, []);
  assert.equal(view.ads[0].spend, input.ads[0].spend);
  assert.equal(view.ads[0].currency, "USD");
  assert.equal(view.ads[0].key, input.ads[0].key);
  assert.equal(view.dataVersion, input.dataVersion);
  assert.equal(view.accounts, input.accounts);
  assert.equal(view.campaigns, input.campaigns);
  assert.equal(view.coverage, input.coverage);
  assert.notEqual(view, input); assert.notEqual(view.ads[0], input.ads[0]);
  assert.equal(JSON.stringify(input), before);
  assert.equal(canExportUSD(view.ads), true);
  assert.equal(formatUSD(12.345, "USD"), "12.35 USD");
});

test("mixed GTQ/USD keeps every row, native amounts and metadata; only USD resolves", () => {
  const input = freeze(summary([ad("GTQ", 12345, "local"), ad("USD", 20, "usd")]));
  const view = projectUSD(input);
  for (const list of [view.ads, view.totalsByCurrency, view.dailySeries, view.platformBreakdown[0].totalsByCurrency]) {
    assert.equal(list.length, 2);
    assert.equal(list[0].usdAmount, null); assert.equal(list[0].usdPending, true);
    assert.equal(list[0].spend, 12345); assert.equal(list[0].currency, "GTQ");
    assert.equal(list[1].usdAmount, 20); assert.equal(list[1].usdPending, false);
  }
  assert.equal(view.usdCoverage.partial, true);
  assert.match(view.usdCoverage.warnings.join(" "), /Cobertura USD parcial/);
  assert.equal(canExportUSD([view.ads[1]]), true);
  assert.equal(canExportUSD([view.ads[0]]), false);
  assert.equal(canExportUSD(view.ads), false);
  assert.equal(formatUSD(12345, "GTQ"), "USD pendiente");
});

test("only non-USD never becomes a zero or an invented converted amount", () => {
  const input = summary([Object.assign(ad("GTQ", 100), { usdSpend: 13, exchangeRate: 0.13, convertedCurrency: "USD" })]);
  const view = projectUSD(input);
  assert.equal(view.ads[0].usdAmount, null);
  assert.equal(view.usdCoverage.pending, true);
  assert.equal(canExportUSD(view.ads), false);
  assert.equal(formatUSD(view.ads[0].spend, view.ads[0].currency), "USD pendiente");
});

test("zero is valid only for native USD; null, invalid currency and malformed spend stay pending", () => {
  assert.equal(projectUSD(summary([ad("USD", 0)])).ads[0].usdAmount, 0);
  assert.equal(formatUSD(0, "USD"), "0 USD");
  assert.equal(canExportUSD([ad("USD", 0)]), true);
  for (const [currency, spend] of [["GTQ", 0], ["USD", null], ["USD", undefined], ["USD", NaN], ["USD", Infinity],
    ["USD", -1], ["USD", "10"], ["usd", 10], [" USD ", 10], ["XYZ", 10], [null, 10], ["", 10], ["<USD>", 10]]) {
    const row = ad(currency, spend), view = projectUSD(summary([row]));
    assert.equal(view.ads[0].usdAmount, null, String(currency) + ":" + spend);
    assert.equal(view.usdCoverage.pending, true);
    assert.equal(canExportUSD([row]), false);
    assert.equal(formatUSD(spend, currency), "USD pendiente");
  }
  assert.equal(canExportUSD([]), false);
  assert.equal(canExportUSD([null]), false);
  assert.equal(canExportUSD(new Array(1)), false);
  assert.equal(canExportUSD(Array.from({ length: 4 }, () => ad("USD", 1))), false);
});

test("partial USD subtotal remains a known subtotal, not a full converted total", () => {
  const input = summary([ad("USD", 10)]); input.totalsByCurrency[0].partial = true;
  const view = projectUSD(input);
  assert.equal(view.totalsByCurrency[0].usdAmount, 10);
  assert.equal(view.totalsByCurrency[0].usdPartial, true);
  assert.equal(view.usdCoverage.partial, true);
  assert.equal(view.usdCoverage.pending, false);
  const noTotals = summary([ad("USD", 10)]); noTotals.totalsByCurrency = [];
  assert.equal(projectUSD(noTotals).usdCoverage.pending, true);
});

test("versioned USD projection retains the native amount and rejects mismatched authority or duplicate rows", () => {
  const input = freeze(withReferenceUsd(summary([ad("GTQ", 763.985)]), 100));
  const view = projectUSD(input);
  assert.equal(view.ads[0].usdAmount, 100);
  assert.equal(view.ads[0].spend, 763.985);
  assert.equal(view.ads[0].currency, "GTQ");
  assert.equal(input.ads[0].usdAmount, undefined);
  for (const replacement of [
    { dataVersion: "b".repeat(64) },
    { method: "unverified" },
    { rateBasis: [{ ...input.usdView.rateBasis[0], reference: "https://example.com" }] },
    { rateBasis: [...input.usdView.rateBasis, ...input.usdView.rateBasis] },
    { rateBasis: [{ ...input.usdView.rateBasis[0], gtqPerUsd: "7.12345678901" }] },
    { ads: [...input.usdView.ads, ...input.usdView.ads] },
    { ads: [] },
  ]) {
    assert.throws(() => projectUSD({ ...input, usdView: { ...input.usdView, ...replacement } }), /Vista USD invalida/);
  }
});

// Minimal DOM/canvas adapters exercise the real render/export functions in Node.
// They do not launch a browser, open a URL, or perform network operations.
function element(tag = "div") {
  return { tag, className: "", textContent: "", children: [], dataset: {}, style: {},
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    get childNodes() { return this.children; },
    setAttribute() {}, addEventListener() {},
    classList: { remove() {} }, remove() {} };
}
function walk(root) { return [root, ...root.children.flatMap(walk)]; }
function slice(start, end) { return source.slice(source.indexOf(start), source.indexOf(end)); }
function renderSummary(input) {
  const results = element();
  const context = { summary: input, display: projectUSD(input), results,
    doc: { createElement: element, createTextNode: text => Object.assign(element("text"), { textContent: text }) },
    brands: [{ id: "brand", name: "Marca" }], applied: { brandId: "brand", dateFrom: "2026-11-01", dateTo: "2026-11-06" },
    platforms: { meta: "Meta" }, money: formatUSD, canExportUSD, selected: new Set(), media: new Map(), updateSelection() {} };
  vm.runInNewContext(slice("  function node(", "  function money(") + slice("  function evidenceEligible(", "  function mount(") + slice("    function button(", "    function fill(") +
    slice("    function coverageText(", "    function decode(") + "\nrender();", context);
  return results;
}
test("real renderer retains ads and daily rows without non-USD numbers or zero bars for pending values", () => {
  const root = renderSummary(summary([ad("GTQ", 12345, "local"), ad("USD", 20, "usd"), ad("XYZ", 999, "invalid")]));
  const nodes = walk(root), text = nodes.map(n => n.textContent).join(" ");
  assert.equal(nodes.filter(n => n.className === "lpm-ad").length, 3);
  assert.equal(nodes.filter(n => n.className === "lpm-bar-row").length, 3);
  assert.equal(nodes.filter(n => n.className === "lpm-bar").length, 1);
  assert.match(text, /20 USD/); assert.match(text, /USD pendiente/); assert.match(text, /Cobertura USD parcial/);
  assert.doesNotMatch(text, /GTQ|12345|12,345|999|XYZ|\bQ\s*\d/);
  const pending = walk(renderSummary(summary([ad("GTQ", 0)])));
  assert.equal(pending.filter(n => n.className === "lpm-bar").length, 0);
  assert.doesNotMatch(pending.map(n => n.textContent).join(" "), /\b0 USD/);
});

async function exportSummary(input, keys, { afterEncode, deny } = {}) {
  const calls = [], messages = [], canvasText = [], downloads = [];
  const applied = { brandId: "brand", platform: null, accountId: null, campaignId: null, dateFrom: "2026-11-01", dateTo: "2026-11-06" };
  const fields = Object.keys(applied), controls = Object.fromEntries(fields.map(key => [key, { value: applied[key] || "" }]));
  const context = { dead: false, exporting: false, summary: input, display: projectUSD(input), revision: 1,
    applied, fields, controls,
    brands: [{ id: "brand", name: "Marca" }], media: new Map(input.ads.map(a => [a.key, { kind: a.mediaKind, image: { naturalWidth: 100, naturalHeight: 100 } }])),
    current: () => true, canExportUSD,
    updateSelection() {}, notice: element(), report: (error, message) => messages.push(message), money: formatUSD,
    urls: new Set(), timers: new Set(), root: element(), revoke() {},
    win: { URL: { createObjectURL: () => "blob:unit-test" }, setTimeout: () => 1 },
    request: async (action, payload) => {
      calls.push({ action, payload });
      if (deny) throw new Error("Permiso revocado.");
      return { authorized: true, keys: payload.ads.map(a => a.key), dataVersion: input.dataVersion, coverage: input.coverage };
    },
    doc: { createElement(tag) {
      const result = element(tag);
      if (tag === "canvas") {
        result.getContext = () => ({ measureText: text => ({ width: text.length * 9 }), fillRect() {}, drawImage() {}, fillText: text => canvasText.push(text) });
        result.toBlob = (done, type) => {
          afterEncode?.(controls, calls);
          done(new Blob(["unit canvas"], { type }));
        };
      }
      if (tag === "a") result.click = () => downloads.push(result.download);
      return result;
    } }, Blob };
  vm.runInNewContext(slice("  function node(", "  function validDate(") + slice("  function evidenceEligible(", "  function mount(") +
    slice("    function matchesAppliedFilters(", "    function filters(") + slice("    function displayedAd(", "    async function submit(") +
    slice("    function coverageText(", "    function render(") +
    slice("    function mediaLabel(", "    function decode(") +
    slice("    function wrap(", "    function exportSelection(") + "\nglobalThis.runExport=exportAds;", context);
  await context.runExport(keys);
  return { calls, messages, canvasText, downloads, applied: context.applied };
}
test("PNG blocks pending non-USD before authorization/canvas, even if images and impressions exist", async () => {
  for (const row of [ad("GTQ", 100), ad("GTQ", 0), ad("USD", null), ad("XYZ", 10)]) {
    const result = await exportSummary(summary([row]), [row.key]);
    assert.equal(result.calls.length, 0); assert.equal(result.canvasText.length, 0); assert.equal(result.downloads.length, 0);
    assert.match(result.messages.join(" "), /USD pendiente/);
  }
});
test("USD still reaches authorized canvas/download path in mixed data, preserving filters/keys/dataVersion", async () => {
  const rows = [ad("GTQ", 12345, "local"), ad("USD", 0, "zero"), ad("USD", 20, "usd")];
  const input = freeze(summary(rows)), before = JSON.stringify(input);
  const result = await exportSummary(input, [rows[1].key, rows[2].key]);
  assert.deepEqual(result.messages, []); assert.equal(result.downloads.length, 1);
  assert.equal(result.calls.length, 1); assert.equal(result.calls[0].action, "export-authorize");
  const payload = result.calls[0].payload;
  for (const key of Object.keys(result.applied)) assert.equal(payload[key], result.applied[key]);
  assert.equal(payload.dataVersion, input.dataVersion);
  assert.deepEqual(Array.from(payload.ads, a => a.key), [rows[1].key, rows[2].key]);
  assert.deepEqual(Object.keys(payload).sort(), [...Object.keys(result.applied), "dataVersion", "ads"].sort());
  assert.match(result.canvasText.join(" "), /0 USD/); assert.match(result.canvasText.join(" "), /20 USD/);
  assert.match(result.canvasText.join(" "), /Cobertura USD parcial/);
  assert.doesNotMatch(result.canvasText.join(" "), /GTQ|12345|12,345|\bQ\s*\d/);
  assert.equal(JSON.stringify(input), before);
  const blocked = await exportSummary(input, [rows[0].key, rows[2].key]);
  assert.equal(blocked.calls.length, 0); assert.equal(blocked.downloads.length, 0);
});
test("native USD allows 1/2/3 PNG paths; backend incomplete coverage continues to block", async () => {
  const rows = [ad("USD", 1, "one"), ad("USD", 2, "two"), ad("USD", 3, "three")];
  for (const count of [1, 2, 3]) {
    const result = await exportSummary(summary(rows), rows.slice(0, count).map(a => a.key));
    assert.equal(result.downloads.length, 1); assert.equal(result.messages.length, 0);
  }
  const input = summary(rows); input.coverage.complete = false;
  const result = await exportSummary(input, [rows[0].key]);
  assert.equal(result.downloads.length, 0); assert.equal(result.calls.length, 0);
});

test("only authorizes after encoding, and refuses a download if filters or permissions change", async () => {
  const row = ad("USD", 20);
  const input = summary([row]);
  const changed = await exportSummary(input, [row.key], { afterEncode(controls, calls) {
    assert.equal(calls.length, 0);
    controls.dateTo.value = "2026-11-07";
  } });
  assert.deepEqual(changed.calls, []);
  assert.deepEqual(changed.downloads, []);
  const revoked = await exportSummary(input, [row.key], { deny: true });
  assert.equal(revoked.calls.length, 1);
  assert.deepEqual(revoked.downloads, []);
  assert.deepEqual(revoked.messages, ["Permiso revocado."]);
});

test("reference USD reaches the canvas only when the server projection resolves the selected ad", async () => {
  const row = ad("GTQ", 763.985);
  const converted = await exportSummary(freeze(withReferenceUsd(summary([row]), 100)), [row.key]);
  assert.equal(converted.downloads.length, 1);
  assert.match(converted.canvasText.join(" "), /100 USD/);
  assert.match(converted.canvasText.join(" "), /Banco de Guatemala/);
  assert.doesNotMatch(converted.canvasText.join(" "), /763\.99 USD/);
  const pending = await exportSummary(withReferenceUsd(summary([row]), null, { pending: true }), [row.key]);
  assert.equal(pending.calls.length, 0);
  assert.equal(pending.downloads.length, 0);
});

test("summary/media/filter request shapes stay native and currency gates are wired into controls", () => {
  assert.match(source, /request\("summary", Object\.assign\(\{\}, next\)\)/);
  assert.match(source, /request\("media", Object\.assign\(\{\}, applied, \{ platform: ad\.platform, accountId: ad\.accountId, adId: ad\.adId \}\)\)/);
  assert.match(source, /input\.disabled =[^\n]*!exportable/);
  assert.match(source, /b\.disabled =[^\n]*!exportable/);
  assert.match(source, /exportButton\.disabled =[^\n]*!exportable/);
  assert.match(source, /selected\.size < 3 && media\.has\(ad\.key\) && exportable\(\[ad\.key\]\)/);
  assert.doesNotMatch(source, /\bfetch\s*\(|exchangeRate\s*[:=]|fxRate\s*[:=]/);
});
