const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const domain = require("../paid-media-domain.js");
const { validateFilters, adKey, summarize, validateSelectedExport } = domain;

const filters = { brandId: "brand", platform: null, accountId: null, campaignId: null, dateFrom: "2024-02-28", dateTo: "2024-03-01" };
const identity = { platform: "meta", accountId: "account", campaignId: "campaign" };
function fixture() {
  return {
    accounts: [{ platform: "meta", accountId: "account", currency: "USD", timeZone: "America/Mexico_City" }],
    assignments: [{ ...identity, brandId: "brand" }],
    campaignFacts: [{ ...identity, date: "2024-02-29", spend: 10, impressions: 100 }],
    adFacts: [{ ...identity, adId: "ad", date: "2024-02-29", spend: 4, impressions: 50 }],
    creatives: [{ ...identity, adId: "ad", name: "Original", mediaKind: "image", imageUrl: "https://example.com/original.png", mediaUrl: null, original: true, status: "paused" }],
  };
}
function summary(data = fixture(), selectedFilters = filters) { return summarize(data, selectedFilters); }

test("CommonJS and browser global expose the dependency-free API", () => {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "paid-media-domain.js"), "utf8"), context);
  assert.deepEqual(Object.keys(context.LumenPaidMediaDomain), Object.keys(domain));
  assert.equal(globalThis.LumenPaidMediaDomain, domain);
});

test("strict calendar dates, leap years, inclusive boundaries and 366-day maximum", () => {
  assert.equal(validateFilters(filters).dateFrom, "2024-02-28");
  validateFilters({ ...filters, dateFrom: "2024-01-01", dateTo: "2024-12-31" });
  validateFilters({ ...filters, dateFrom: "0001-01-01", dateTo: "0001-01-01" });
  for (const date of ["2023-02-29", "2024-02-30", "2024-04-31", "2024-2-01", "0000-01-01", "2024-01-01T00:00:00Z", null, "2024-13-01"]) {
    assert.throws(() => validateFilters({ ...filters, dateFrom: date }), /invalid_date/);
  }
  assert.throws(() => validateFilters({ ...filters, dateFrom: "2024-01-01", dateTo: "2025-01-01" }), /invalid_date_range/);
  assert.throws(() => validateFilters({ ...filters, dateTo: "2024-02-27" }), /invalid_date_range/);
  const data = fixture();
  data.campaignFacts = ["2024-02-27", "2024-02-28", "2024-03-01", "2024-03-02"].map((date) => ({ ...data.campaignFacts[0], date }));
  assert.equal(summary(data).totalsByCurrency[0].spend, 20);
});

test("platform and filter parents are strict, inputs are not coerced", () => {
  for (const platform of [null, "meta", "google", "tiktok"]) validateFilters({ ...filters, platform });
  for (const platform of ["META", "facebook", "", {}, 1]) assert.throws(() => validateFilters({ ...filters, platform }), /invalid_platform/);
  assert.throws(() => validateFilters({ ...filters, accountId: "account" }), /invalid_filter_parent/);
  assert.throws(() => validateFilters({ ...filters, platform: "meta", campaignId: "campaign" }), /invalid_filter_parent/);
  for (const brandId of [1, {}, "", " brand "]) assert.throws(() => validateFilters({ ...filters, brandId }), /invalid_id/);
});

test("totals never join-multiply; paused ads with period delivery remain visible", () => {
  const data = fixture();
  data.adFacts.push({ ...data.adFacts[0], adId: "other", spend: 6 });
  const result = summary(data);
  assert.equal(result.totalsByCurrency[0].spend, 10);
  assert.equal(result.dailySeries[0].spend, 10);
  assert.equal(result.campaignCount, 1);
  assert.equal(result.adCount, 2);
  assert.equal(result.ads.length, 2);
  assert.equal(result.ads.find((ad) => ad.adId === "ad").name, "Original");
  assert.equal(result.ads.find((ad) => ad.adId === "other").original, false);
});

test("two currencies, accounts and platforms with identical IDs remain independent", () => {
  const data = fixture();
  data.accounts.push({ ...data.accounts[0], platform: "google", currency: "MXN", timeZone: "UTC" });
  data.assignments.push({ ...data.assignments[0], platform: "google" });
  data.campaignFacts.push({ ...data.campaignFacts[0], platform: "google", spend: 200 });
  data.adFacts.push({ ...data.adFacts[0], platform: "google" });
  const result = summary(data);
  assert.deepEqual(result.totalsByCurrency.map(({ currency, spend }) => [currency, spend]), [["MXN", 200], ["USD", 10]]);
  assert.equal(result.dailySeries.length, 2);
  assert.equal(result.campaignCount, 2);
  assert.equal(result.adCount, 2);
  assert.equal(summary(data, { ...filters, platform: "meta", accountId: "account", campaignId: "campaign" }).ads.length, 1);
  const otherAccount = fixture();
  for (const name of Object.keys(otherAccount)) otherAccount[name].push({ ...otherAccount[name][0], accountId: "second" });
  assert.equal(summary(otherAccount).adCount, 2);
});

test("shared accounts require explicit campaign-to-brand assignments; unmapped excluded", () => {
  const data = fixture();
  for (const campaignId of ["foreign", "unmapped"]) {
    data.campaignFacts.push({ ...data.campaignFacts[0], campaignId, spend: 999 });
    data.adFacts.push({ ...data.adFacts[0], campaignId, adId: campaignId });
  }
  data.assignments.push({ ...identity, campaignId: "foreign", brandId: "otherBrand" });
  assert.equal(summary(data).totalsByCurrency[0].spend, 10);
  assert.equal(summary(data).ads.length, 1);
  assert.equal(summary(data, { ...filters, brandId: null }).totalsByCurrency[0].spend, 1009);
  assert.equal(summary(data, { ...filters, brandId: "missing" }).ads.length, 0);
});

test("null differs from zero, partial flags preserve known subtotals", () => {
  const data = fixture();
  data.campaignFacts[0].spend = null;
  data.campaignFacts[0].impressions = 0;
  let result = summary(data);
  assert.equal(result.totalsByCurrency[0].spend, null);
  assert.equal(result.totalsByCurrency[0].impressions, 0);
  assert.equal(result.totalsByCurrency[0].spendPartial, true);
  assert.equal(result.totalsByCurrency[0].impressionsPartial, false);
  data.campaignFacts.push({ ...identity, date: "2024-02-28", spend: 0, impressions: null });
  result = summary(data);
  assert.equal(result.totalsByCurrency[0].spend, 0);
  assert.equal(result.totalsByCurrency[0].partial, true);
  assert.equal(result.partial, true);
});

test("activity counts use positive metrics, not status or creative existence", () => {
  const data = fixture();
  data.campaignFacts[0].spend = 0;
  data.campaignFacts[0].impressions = null;
  data.adFacts[0].spend = 0;
  data.adFacts[0].impressions = null;
  assert.equal(summary(data).campaignCount, 0);
  assert.equal(summary(data).adCount, 0);
  assert.equal(summary(data).ads.length, 0);
  data.adFacts[0].spend = 1;
  assert.equal(summary(data).campaignCount, 0);
  assert.equal(summary(data).adCount, 0);
  assert.equal(summary(data).ads.length, 1);
  data.adFacts[0].impressions = 1;
  assert.equal(summary(data).adCount, 1);
  assert.equal(summary(data).campaignCount, 0);
  data.campaignFacts[0].impressions = 1;
  assert.equal(summary(data).campaignCount, 1);
  data.campaignFacts[0].impressions = 0;
  data.campaignFacts[0].spend = 1;
  assert.equal(summary(data).campaignCount, 1);
  data.campaignFacts[0].date = "2024-03-02";
  assert.equal(summary(data).campaignCount, 0);
  data.campaignFacts = [];
  assert.equal(summary(data).campaignCount, 0);
});

test("duplicates fail before aggregation for every table", () => {
  for (const name of ["accounts", "assignments", "creatives", "campaignFacts", "adFacts"]) {
    const data = fixture();
    data[name].push({ ...data[name][0] });
    assert.throws(() => summary(data), /duplicate_/);
  }
  const data = fixture();
  data.assignments.push({ ...data.assignments[0], brandId: "other" });
  assert.throws(() => summary(data), /duplicate_assignment/);
});

test("invalid dates, metrics and account parents fail even outside selected brand", () => {
  for (const name of ["campaignFacts", "adFacts"]) {
    for (const change of [{ date: "2024-02-30" }, { spend: undefined }, { spend: "10" }, { impressions: NaN }, { spend: Infinity }, { spend: -1 }, { accountId: "missing" }, { currency: "EUR" }, { timeZone: "UTC" }]) {
      const data = fixture();
      Object.assign(data[name][0], change);
      assert.throws(() => summary(data, { ...filters, brandId: "absent" }), /invalid_|missing_account_parent|account_mismatch/);
    }
  }
  for (const name of ["creatives", "assignments"]) {
    const data = fixture();
    data[name][0].accountId = "missing";
    assert.throws(() => summary(data), /missing_account_parent/);
  }
  for (const change of [{ currency: "usd" }, { timeZone: "Not/AZone" }]) {
    const data = fixture();
    Object.assign(data.accounts[0], change);
    assert.throws(() => summary(data), /invalid_/);
  }
});

test("creative and ad campaign mismatches fail instead of crossing parents", () => {
  const data = fixture();
  data.creatives[0].campaignId = "different";
  assert.throws(() => summary(data), /creative_campaign_mismatch/);
  data.creatives = [];
  data.adFacts.push({ ...data.adFacts[0], campaignId: "different", date: "2024-03-01" });
  assert.throws(() => summary(data), /ad_campaign_mismatch/);
});

test("compound JSON keys withstand delimiter collisions and prototype names", () => {
  assert.notEqual(adKey("meta", "a:b", "c"), adKey("meta", "a", "b:c"));
  assert.deepEqual(JSON.parse(adKey("meta", 'a",[', "__proto__")), ["meta", 'a",[', "__proto__"]);
  const data = fixture();
  for (const name of Object.keys(data)) data[name].forEach((row) => { row.accountId = "__proto__"; });
  data.adFacts[0].adId = "constructor";
  data.creatives[0].adId = "constructor";
  assert.equal(summary(data).ads.length, 1);
  assert.equal({}.polluted, undefined);
});

test("export accepts 1 through 3 unique original image, video and carousel covers", () => {
  const data = fixture();
  for (const adId of ["two", "three"]) {
    data.adFacts.push({ ...data.adFacts[0], adId });
    data.creatives.push({ ...data.creatives[0], adId });
  }
  const ads = summary(data).ads;
  for (const count of [1, 2, 3]) assert.equal(validateSelectedExport(ads.slice(0, count).map((ad) => ad.adKey), ads).length, count);
  for (const selected of [[], [ads[0].adKey, ads[0].adKey], ["ad"], ["missing"], [1, 2, 3, 4]]) {
    assert.throws(() => validateSelectedExport(selected, ads), /invalid_export_selection|ineligible_export_ad/);
  }
  for (const mediaKind of ["image", "video", "carousel"]) {
    const covers = ads.map((ad) => ({ ...ad, mediaKind, spend: 0, mediaUrl: null }));
    for (const count of [1, 2, 3]) {
      const selection = covers.slice(0, count);
      const exported = validateSelectedExport(selection.map((ad) => ad.adKey), covers);
      assert.deepEqual(exported, selection);
      assert.notEqual(exported[0], selection[0]);
    }
  }
  for (const change of [{ original: false }, { original: "true" }, { demo: true }, { demo: "false" }, { delivered: false }, { mediaKind: "audio" }, { mediaKind: "IMAGE" }, { imageUrl: null }, { impressions: 0, spend: 0 }]) {
    assert.throws(() => validateSelectedExport([ads[0].adKey], [{ ...ads[0], ...change }]), /ineligible_export_ad/);
  }
  assert.throws(() => validateSelectedExport([ads[0].adKey], [ads[0], ads[0]]), /duplicate_export_ad/);
});

test("positive spend without impressions is not export evidence for any supported kind", () => {
  for (const mediaKind of ["image", "video", "carousel"]) {
    for (const impressions of [0, null]) {
      const data = fixture();
      data.creatives[0].mediaKind = mediaKind;
      data.adFacts[0].impressions = impressions;
      const ads = summary(data).ads;
      assert.equal(ads.length, 1);
      assert.ok(ads[0].spend > 0);
      assert.throws(() => validateSelectedExport([ads[0].adKey], ads), /ineligible_export_ad/);
    }
    for (const imageUrl of [null, "javascript:alert(1)"]) {
      const data = fixture();
      Object.assign(data.creatives[0], { mediaKind, imageUrl, mediaUrl: "https://example.com/media.mp4" });
      const ads = summary(data).ads;
      assert.throws(() => validateSelectedExport([ads[0].adKey], ads), /ineligible_export_ad/);
    }
  }
});

test("unsafe image URLs cannot enter summaries or exports; demo creatives cannot export", () => {
  for (const imageUrl of ["javascript:alert(1)", "data:image/png;base64,abc", "http://example.com/x.png", "//example.com/x.png", "https://user:pass@example.com/x.png", "https://example.com/\nx.png", "https://example.com\\x.png"]) {
    const data = fixture();
    data.creatives[0].imageUrl = imageUrl;
    const ads = summary(data).ads;
    assert.equal(ads[0].imageUrl, null);
    assert.throws(() => validateSelectedExport([ads[0].adKey], ads), /ineligible_export_ad/);
  }
  const data = fixture();
  data.creatives[0].demo = true;
  const ads = summary(data).ads;
  assert.throws(() => validateSelectedExport([ads[0].adKey], ads), /ineligible_export_ad/);
});

test("summary is deterministic, empty-safe and does not mutate frozen inputs", () => {
  const data = fixture();
  const original = JSON.stringify(data);
  Object.values(data).forEach((rows) => { rows.forEach(Object.freeze); Object.freeze(rows); });
  Object.freeze(data);
  Object.freeze(filters);
  assert.deepEqual(summary(data), summary(data));
  assert.equal(JSON.stringify(data), original);
  assert.deepEqual(summary({ accounts: [], assignments: [], campaignFacts: [], adFacts: [], creatives: [] }), {
    totalsByCurrency: [], dailySeries: [], campaignCount: 0, adCount: 0, ads: [], partial: false,
  });
});
