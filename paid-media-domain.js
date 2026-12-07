(function exposePaidMedia(globalScope) {
  "use strict";

  const platforms = new Set(["meta", "google", "tiktok"]);
  const dayMs = 86400000;
  function fail(code) { throw new Error(code); }
  function id(value) {
    if (typeof value !== "string" || !value.trim() || value !== value.trim()) fail("invalid_id");
    return value;
  }
  function platform(value) {
    if (!platforms.has(value)) fail("invalid_platform");
    return value;
  }
  function dateValue(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) fail("invalid_date");
    const time = Date.parse(value + "T00:00:00.000Z");
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) fail("invalid_date");
    return time;
  }
  // Validation throws; successful calls return a fresh, normalized filter object.
  function validateFilters(input = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input)) fail("invalid_filters");
    const result = {};
    for (const key of ["brandId", "accountId", "campaignId"]) result[key] = input[key] == null ? null : id(input[key]);
    result.platform = input.platform == null ? null : platform(input.platform);
    if ((result.accountId && !result.platform) || (result.campaignId && !result.accountId)) fail("invalid_filter_parent");
    const from = dateValue(input.dateFrom);
    const to = dateValue(input.dateTo);
    if (to < from || (to - from) / dayMs + 1 > 366) fail("invalid_date_range");
    result.dateFrom = input.dateFrom;
    result.dateTo = input.dateTo;
    return result;
  }
  function accountKey(row) { return JSON.stringify([platform(row.platform), id(row.accountId)]); }
  function campaignKey(row) { return JSON.stringify([platform(row.platform), id(row.accountId), id(row.campaignId)]); }
  function adKey(source, accountId, adId) { return JSON.stringify([platform(source), id(accountId), id(adId)]); }
  function keyForAd(row) { return adKey(row.platform, row.accountId, row.adId); }
  function unique(map, key, row, kind) {
    if (map.has(key)) fail("duplicate_" + kind);
    map.set(key, row);
  }
  function metric(value) {
    if (value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) fail("invalid_metric");
  }
  function safeImage(value) {
    if (typeof value !== "string" || value !== value.trim() || /[\u0000-\u0020\u007f\\]/.test(value)) return false;
    try {
      const url = new URL(value);
      return url.protocol === "https:" && Boolean(url.hostname) && !url.username && !url.password;
    } catch (_) { return false; }
  }
  function accumulator() { return { spend: null, impressions: null, spendPartial: false, impressionsPartial: false, partial: false }; }
  function add(target, row) {
    for (const key of ["spend", "impressions"]) {
      if (row[key] === null) target[key + "Partial"] = true;
      else {
        target[key] = (target[key] === null ? 0 : target[key]) + row[key];
        if (!Number.isFinite(target[key])) fail("metric_overflow");
      }
    }
    target.partial = target.spendPartial || target.impressionsPartial;
  }

  // Facts are daily account-local calendar dates. Campaign facts alone fund totals and campaignCount.
  // Missing days are not fabricated as zero; partial flags accompany known subtotals.
  function summarize(data, input) {
    const filters = validateFilters(input);
    if (!data || typeof data !== "object") fail("invalid_data");
    for (const name of ["campaignFacts", "adFacts", "creatives", "assignments", "accounts"]) {
      if (!Array.isArray(data[name]) || data[name].some((row) => !row || typeof row !== "object" || Array.isArray(row))) fail("invalid_" + name);
    }
    const accounts = new Map();
    const assignments = new Map();
    const creatives = new Map();
    const adParents = new Map();
    for (const row of data.accounts) {
      if (typeof row.currency !== "string" || !/^[A-Z]{3}$/.test(row.currency)) fail("invalid_currency");
      if (typeof row.timeZone !== "string" || !row.timeZone) fail("invalid_timeZone");
      try { new Intl.DateTimeFormat("en", { timeZone: row.timeZone }); } catch (_) { fail("invalid_timeZone"); }
      unique(accounts, accountKey(row), row, "account");
    }
    function parent(row) {
      const account = accounts.get(accountKey(row));
      if (!account) fail("missing_account_parent");
      if ((row.currency !== undefined && row.currency !== account.currency) || (row.timeZone !== undefined && row.timeZone !== account.timeZone)) fail("account_mismatch");
      return account;
    }
    for (const row of data.assignments) {
      parent(row);
      id(row.brandId);
      unique(assignments, campaignKey(row), row, "assignment");
    }
    for (const row of data.creatives) {
      parent(row);
      campaignKey(row);
      if (typeof row.name !== "string" || typeof row.mediaKind !== "string" || typeof row.original !== "boolean") fail("invalid_creative");
      unique(creatives, keyForAd(row), row, "creative");
    }
    for (const [rows, kind] of [[data.campaignFacts, "campaign_fact"], [data.adFacts, "ad_fact"]]) {
      const seen = new Map();
      for (const row of rows) {
        parent(row);
        const campaign = campaignKey(row);
        dateValue(row.date);
        metric(row.spend);
        metric(row.impressions);
        const identity = kind === "ad_fact" ? keyForAd(row) : campaign;
        unique(seen, JSON.stringify([identity, row.date]), row, kind);
        if (kind === "ad_fact") {
          if (adParents.has(identity) && adParents.get(identity) !== campaign) fail("ad_campaign_mismatch");
          adParents.set(identity, campaign);
          const creative = creatives.get(identity);
          if (creative && campaignKey(creative) !== campaign) fail("creative_campaign_mismatch");
        }
      }
    }
    function included(row) {
      const assignment = assignments.get(campaignKey(row));
      return assignment && (!filters.brandId || assignment.brandId === filters.brandId)
        && (!filters.platform || row.platform === filters.platform)
        && (!filters.accountId || row.accountId === filters.accountId)
        && (!filters.campaignId || row.campaignId === filters.campaignId)
        && row.date >= filters.dateFrom && row.date <= filters.dateTo;
    }
    const totals = new Map();
    const daily = new Map();
    const activeCampaigns = new Set();
    const deliveredAds = new Map();
    const impressedAds = new Set();
    for (const row of data.campaignFacts.filter(included)) {
      const currency = accounts.get(accountKey(row)).currency;
      if (!totals.has(currency)) totals.set(currency, { currency, ...accumulator() });
      const dailyKey = JSON.stringify([currency, row.date]);
      if (!daily.has(dailyKey)) daily.set(dailyKey, { currency, date: row.date, ...accumulator() });
      add(totals.get(currency), row);
      add(daily.get(dailyKey), row);
      if (row.spend > 0 || row.impressions > 0) activeCampaigns.add(campaignKey(row));
    }
    for (const row of data.adFacts.filter(included)) {
      const key = keyForAd(row);
      if (!deliveredAds.has(key)) {
        const creative = creatives.get(key);
        const account = accounts.get(accountKey(row));
        deliveredAds.set(key, {
          adKey: key, platform: row.platform, accountId: row.accountId, campaignId: row.campaignId, adId: row.adId,
          brandId: assignments.get(campaignKey(row)).brandId, currency: account.currency, timeZone: account.timeZone,
          name: creative ? creative.name : null, mediaKind: creative ? creative.mediaKind : null,
          imageUrl: creative && safeImage(creative.imageUrl) ? creative.imageUrl : null,
          hasMedia: Boolean(creative && creative.hasMedia),
          mediaRevision: creative ? creative.mediaRevision || null : null,
          mediaUrl: creative && safeImage(creative.mediaUrl) ? creative.mediaUrl : null,
          original: creative ? creative.original : false, demo: creative ? creative.demo !== undefined && creative.demo !== false : false,
          delivered: false, ...accumulator(),
        });
      }
      const ad = deliveredAds.get(key);
      add(ad, row);
      if (row.spend > 0 || row.impressions > 0) {
        ad.delivered = true;
      }
      if (row.impressions > 0) impressedAds.add(key);
    }
    const totalsByCurrency = Array.from(totals.values()).sort((a, b) => a.currency.localeCompare(b.currency));
    const dailySeries = Array.from(daily.values()).sort((a, b) => a.currency.localeCompare(b.currency) || a.date.localeCompare(b.date));
    const ads = Array.from(deliveredAds.values()).filter((ad) => ad.delivered).sort((a, b) => a.adKey.localeCompare(b.adKey));
    return { totalsByCurrency, dailySeries, campaignCount: activeCampaigns.size, adCount: impressedAds.size, ads,
      partial: totalsByCurrency.some((row) => row.partial) || ads.some((row) => row.partial) };
  }

  // Select compound keys from the current summary, never caller-supplied creative objects.
  // Video and carousel evidence uses the original imageUrl cover, not mediaUrl.
  function validateSelectedExport(selected, ads) {
    if (!Array.isArray(selected) || selected.length < 1 || selected.length > 3 || new Set(selected).size !== selected.length) fail("invalid_export_selection");
    if (!Array.isArray(ads)) fail("invalid_export_ads");
    const byKey = new Map();
    for (const ad of ads) {
      if (!ad || ad.adKey !== keyForAd(ad)) fail("invalid_export_ad");
      unique(byKey, ad.adKey, ad, "export_ad");
    }
    return selected.map((key) => {
      const ad = byKey.get(key);
      if (!ad || ad.original !== true || (ad.demo !== undefined && ad.demo !== false) || ad.delivered !== true
        || !(ad.impressions > 0) || !["image", "video", "carousel"].includes(ad.mediaKind) || !safeImage(ad.imageUrl)) fail("ineligible_export_ad");
      return { ...ad };
    });
  }
  const api = { validateFilters, adKey, summarize, validateSelectedExport };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  globalScope.LumenPaidMediaDomain = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
