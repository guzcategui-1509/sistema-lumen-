(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) module.exports = factory();
  else if (typeof define === "function" && define.amd) define([], factory);
  else root.LumenPaidMediaWorkspace = factory();
}(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  var active = null;
  var platforms = { meta: "Meta", google: "Google", tiktok: "TikTok" };
  var fields = ["brandId", "platform", "accountId", "campaignId", "dateFrom", "dateTo"];
  function node(doc, tag, className, text) {
    var el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = String(text);
    return el;
  }
  function validDate(value) {
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith("0000") &&
      Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
      new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
  }
  function money(value, currency) {
    if (!resolvedUSD({ spend: value, currency: currency })) return "USD pendiente";
    return new Intl.NumberFormat("es-MX", { maximumFractionDigits: 2 }).format(value) + " USD";
  }
  function resolvedUSD(row) {
    return Boolean(row && row.currency === "USD" && typeof row.spend === "number" && Number.isFinite(row.spend) && row.spend >= 0);
  }
  function canExportUSD(ads) {
    return Array.isArray(ads) && ads.length >= 1 && ads.length <= 3 && Array.from(ads).every(resolvedUSD);
  }
  function contractedUsdView(data) {
    var view=data.usdView;
    function invalid() { throw new Error("Vista USD invalida."); }
    function row(value) {
      return value && typeof value.partial === "boolean" &&
        ((value.spend === null && value.partial) || (typeof value.spend === "number" && Number.isFinite(value.spend) && value.spend >= 0 && !value.partial));
    }
    if (!view || view.contract!=="lumen-usd-view-v1" || view.method!=="banguat-reference-daily" ||
        view.dataVersion!==data.dataVersion || !/^[0-9a-f]{64}$/.test(view.dataVersion) ||
        !["rateBasis","totals","daily","platforms","ads"].every(function (key) { return Array.isArray(view[key]); }) ||
        view.totals.length>1 || view.daily.length>366 || view.rateBasis.length>366 ||
        !view.totals.every(function (value) { return row(value) && value.currency === "USD"; })) invalid();
    var dates=new Set(), rateDates=new Set(), amounts=new Map(), perPlatform=new Map();
    view.daily.forEach(function (value) {
      if (!row(value) || value.currency!=="USD" || !validDate(value.date) || dates.has(value.date)) invalid();
      dates.add(value.date);
    });
    view.rateBasis.forEach(function (rate) {
      if (!rate || !validDate(rate.date) || rateDates.has(rate.date) || typeof rate.gtqPerUsd!=="string" ||
          !/^\d{1,10}(?:\.\d{1,10})?$/.test(rate.gtqPerUsd) ||
          Number(rate.gtqPerUsd)<=0 || rate.reference!=="https://banguat.gob.gt/tipo_cambio") invalid();
      rateDates.add(rate.date);
    });
    view.platforms.forEach(function (value) {
      if (!row(value) || !Object.prototype.hasOwnProperty.call(platforms,value.platform) || perPlatform.has(value.platform)) invalid();
      perPlatform.set(value.platform,value);
    });
    view.ads.forEach(function (value) {
      if (!row(value) || typeof value.key!=="string" || amounts.has(value.key)) invalid();
      amounts.set(value.key,value);
    });
    if (!Array.isArray(data.ads) || amounts.size!==data.ads.length) invalid();
    var pending=false;
    function project(row,amount) {
      pending=pending || amount.spend===null;
      return Object.assign({},row,{usdAmount:amount.spend,usdPending:amount.spend===null,usdPartial:amount.partial});
    }
    var totals=view.totals.map(function (value) { return project(value,value); });
    var daily=view.daily.map(function (value) { return project(value,value); });
    var ads=data.ads.map(function (ad) {
      if (!amounts.has(ad.key)) invalid();
      return project(ad,amounts.get(ad.key));
    });
    var breakdown=(Array.isArray(data.platformBreakdown) ? data.platformBreakdown : []).map(function (entry) {
      var value=perPlatform.get(entry.platform);
      return Object.assign({},entry,{totalsByCurrency:value ? [project({currency:"USD"},value)] : []});
    });
    var warnings=[];
    if (rateDates.size) {
      warnings.push("USD estimado para GTQ: tipo de cambio de referencia diario del Banco de Guatemala ("+rateDates.size+(rateDates.size===1?" fecha":" fechas")+"). No equivale al cargo bancario.");
    }
    if (pending) warnings.push("Hay importes USD pendientes por datos o tasas no disponibles. No se exportan los anuncios pendientes.");
    return Object.assign({},data,{totalsByCurrency:totals,dailySeries:daily,ads:ads,platformBreakdown:breakdown,
      usdCoverage:{pending:pending,partial:pending,warnings:warnings}});
  }
  // A display-only projection: native amounts, identities and authorization stay intact.
  // Only this versioned projection from the authorized summary can provide converted values.
  function projectUSD(data) {
    if (Object.prototype.hasOwnProperty.call(data,"usdView")) return contractedUsdView(data);
    var pending = false, partial = false;
    function rows(list) {
      return (Array.isArray(list) ? list : []).map(function (row) {
        var resolved = resolvedUSD(row);
        pending = pending || !resolved;
        partial = partial || !resolved || row.partial === true;
        return Object.assign({}, row, { usdAmount: resolved ? row.spend : null, usdPending: !resolved, usdPartial: !resolved || row.partial === true });
      });
    }
    var totals = rows(data.totalsByCurrency), daily = rows(data.dailySeries), ads = rows(data.ads);
    var breakdown = (Array.isArray(data.platformBreakdown) ? data.platformBreakdown : []).map(function (platform) {
      return Object.assign({}, platform, { totalsByCurrency: rows(platform.totalsByCurrency) });
    });
    if (!totals.length && ads.length) { pending = true; partial = true; }
    return Object.assign({}, data, { totalsByCurrency: totals, dailySeries: daily, ads: ads, platformBreakdown: breakdown,
      usdCoverage: { pending: pending, partial: partial, warnings: partial ? ["Cobertura USD parcial: hay importes USD pendientes o parciales. Solo se muestran importes nativos USD; no se aplican tipos de cambio. No se exportan anuncios con importe USD pendiente."] : [] } });
  }
  function evidenceEligible(ad) {
    return ad.original === true && ad.hasMedia === true && typeof ad.impressions === "number" && ad.impressions > 0;
  }
  function mount(container, options) {
    if (!container || !container.ownerDocument || typeof container.replaceChildren !== "function") throw new TypeError("Contenedor invalido.");
    if (!options || typeof options.request !== "function" || !Array.isArray(options.brands)) throw new TypeError("Se requieren brands y request.");
    if (active) active.destroy();
    var doc = container.ownerDocument;
    var win = doc.defaultView;
    var request = options.request;
    var brands = options.brands.filter(function (b) { return b && typeof b.id === "string" && b.id.trim() === b.id && b.id.length; })
      .filter(function (b, i, list) { return list.findIndex(function (other) { return other.id === b.id; }) === i; })
      .map(function (b) { return { id: b.id, name: String(b.name || b.id) }; });
    var dead = false, revision = 0, applied = null, summary = null, display = null, exporting = false;
    var selected = new Set(), media = new Map(), urls = new Set(), timers = new Set(), decoders = new Set();
    var root = node(doc, "section", "lpm-workspace");
    root.setAttribute("aria-label", "Paid media");
    var header = node(doc, "header", "lpm-header");
    header.append(node(doc, "h3", "", "Inversion y evidencias"));
    var exportButton = button("Descargar PNG (0/3)", true);
    header.append(exportButton);
    var form = node(doc, "form", "lpm-filters");
    var controls = {};
    [["brandId", "Marca"], ["platform", "Plataforma"], ["accountId", "Cuenta"], ["campaignId", "Campana"], ["dateFrom", "Desde"], ["dateTo", "Hasta"]].forEach(function (pair) {
      var label = node(doc, "label", "lpm-field", pair[1]);
      var input = node(doc, pair[0].startsWith("date") ? "input" : "select");
      input.name = pair[0];
      if (input.tagName === "INPUT") { input.type = "date"; input.required = true; }
      label.append(input); form.append(label); controls[pair[0]] = input;
    });
    fill(controls.brandId, brands.map(function (b) { return [b.id, b.name]; }), "Seleccionar marca");
    if (brands.length) controls.brandId.value = brands[0].id;
    fill(controls.platform, Object.keys(platforms).map(function (p) { return [p, platforms[p]]; }), "Todas");
    var today = new Date();
    var localDay = function (d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
    controls.dateTo.value = localDay(today);
    controls.dateFrom.value = localDay(new Date(today.getFullYear(), today.getMonth(), 1));
    var applyButton = button("Aplicar filtros"); applyButton.type = "submit";
    applyButton.disabled = !brands.length;
    var actions = node(doc, "div", "lpm-filter-actions"); actions.append(applyButton); form.append(actions);
    var notice = node(doc, "div", "lpm-notice"); notice.setAttribute("role", "status"); notice.setAttribute("aria-live", "polite");
    var results = node(doc, "div", "lpm-results");
    results.append(node(doc, "p", "lpm-empty", brands.length ? "Sin consulta aplicada." : "No hay marcas disponibles."));
    root.append(header, form, notice, results); container.replaceChildren(root);
    refreshParents();

    function button(label, ghost) {
      var el = node(doc, "button", "lpm-button" + (ghost ? " lpm-button-ghost" : ""), label);
      el.type = "button"; return el;
    }
    function fill(select, entries, placeholder) {
      var previous = select.value;
      select.replaceChildren(new win.Option(placeholder, ""));
      var seen = new Set();
      entries.forEach(function (entry) {
        if (typeof entry[0] !== "string" || !entry[0] || seen.has(entry[0])) return;
        seen.add(entry[0]); select.add(new win.Option(String(entry[1] || entry[0]), entry[0]));
      });
      select.value = seen.has(previous) ? previous : "";
    }
    function refreshParents() {
      var sameBrand = applied && applied.brandId === controls.brandId.value;
      var accounts = sameBrand && summary ? summary.accounts : [];
      var campaigns = sameBrand && summary ? summary.campaigns : [];
      fill(controls.accountId, accounts.filter(function (a) { return a.platform === controls.platform.value; }).map(function (a) { return [a.id, a.name]; }), "Todas");
      controls.accountId.disabled = !controls.platform.value;
      fill(controls.campaignId, campaigns.filter(function (c) { return c.platform === controls.platform.value && c.accountId === controls.accountId.value; }).map(function (c) { return [c.id, c.name]; }), "Todas");
      controls.campaignId.disabled = !controls.accountId.value;
    }
    function change(event) {
      var name = event.target.name;
      if (name === "brandId" || name === "platform") { controls.accountId.value = ""; controls.campaignId.value = ""; }
      if (name === "accountId") controls.campaignId.value = "";
      refreshParents();
      notice.textContent = applied ? "Filtros modificados. Resultados de la ultima consulta aplicada." : "";
      updateSelection();
    }
    function matchesAppliedFilters() {
      return applied && fields.every(function (key) { return (controls[key].value || null) === applied[key]; });
    }
    function filters() {
      var f = {};
      fields.forEach(function (key) { f[key] = controls[key].value || null; });
      if (!brands.some(function (b) { return b.id === f.brandId; })) throw new Error("Selecciona una marca disponible.");
      if (f.platform && !Object.prototype.hasOwnProperty.call(platforms, f.platform)) throw new Error("Plataforma invalida.");
      if ((f.accountId && !f.platform) || (f.campaignId && !f.accountId)) throw new Error("Selecciona primero plataforma y cuenta.");
      if (!validDate(f.dateFrom || "") || !validDate(f.dateTo || "") || f.dateFrom > f.dateTo ||
          (Date.parse(f.dateTo) - Date.parse(f.dateFrom)) / 86400000 >= 366) throw new Error("Selecciona fechas validas, en orden, con un maximo de 366 dias.");
      return f;
    }
    function report(error, message) {
      notice.textContent = message;
      notice.classList.add("lpm-error");
      if (typeof options.onError === "function") { try { options.onError(error); } catch (_) { /* Parent callbacks must not break cleanup. */ } }
    }
    function current(token) { return !dead && token === revision; }
    function release() {
      decoders.forEach(function (cancel) { cancel(); }); decoders.clear();
      urls.forEach(function (url) { win.URL.revokeObjectURL(url); }); urls.clear(); media.clear(); selected.clear();
    }
    function updateSelection() {
      var mayUseEvidence = !exporting && matchesAppliedFilters() && summary && summary.coverage.complete === true;
      exportButton.textContent = exporting ? "Preparando PNG..." : "Descargar PNG (" + selected.size + "/3)";
      exportButton.disabled = !mayUseEvidence || !selected.size || !exportable(Array.from(selected));
      results.querySelectorAll("input[data-ad-key]").forEach(function (input) {
        input.checked = selected.has(input.dataset.adKey);
        input.disabled = !mayUseEvidence || (!input.checked && selected.size >= 3) || !media.has(input.dataset.adKey) || !exportable([input.dataset.adKey]);
      });
      results.querySelectorAll("button[data-evidence]").forEach(function (b) {
        b.disabled = !mayUseEvidence || !media.has(b.dataset.evidence) || !exportable([b.dataset.evidence]);
      });
    }
    function displayedAd(key) {
      return display && display.ads.find(function (ad) { return ad.key === key; });
    }
    function exportable(keys) {
      return keys.length >= 1 && keys.length <= 3 && keys.every(function (key) {
        var ad=displayedAd(key);
        return ad && ad.usdPending === false && (!summary.usdView || ad.usdPartial === false);
      });
    }
    async function submit(event) {
      event.preventDefault();
      var next;
      try { next = filters(); } catch (error) { report(error, error.message); return; }
      var token = ++revision;
      release(); exporting = false; summary = null; display = null; applied = Object.assign({}, next);
      notice.classList.remove("lpm-error"); notice.textContent = "Consultando...";
      root.setAttribute("aria-busy", "true");
      results.replaceChildren(node(doc, "p", "lpm-empty", "Cargando resultados...")); updateSelection();
      try {
        var data = await request("summary", Object.assign({}, next));
        if (!current(token)) return;
        validateSummary(data); display = projectUSD(data); summary = data;
        refreshParents(); render();
        notice.textContent = "Consulta actualizada.";
        loadGallery(token);
      } catch (error) {
        if (!current(token)) return;
        results.replaceChildren(node(doc, "p", "lpm-empty", "No se pudieron cargar los resultados."));
        report(error, "Error de consulta. Vuelve a aplicar los filtros para reintentar.");
      } finally { if (current(token)) root.setAttribute("aria-busy", "false"); }
    }
    function validateSummary(data) {
      if (!data || !["totalsByCurrency", "dailySeries", "ads", "accounts", "campaigns"].every(function (key) { return Array.isArray(data[key]); }) ||
          !data.coverage || !Array.isArray(data.coverage.warnings) || typeof data.dataVersion !== "string" || !/^[0-9a-f]{64}$/.test(data.dataVersion)) throw new Error("Resumen invalido.");
      var seen = new Set();
      data.ads.forEach(function (ad) {
        if (!ad || typeof ad.key !== "string" || ad.key !== JSON.stringify([ad.platform, ad.accountId, ad.adId]) ||
            ![ad.platform, ad.accountId, ad.adId].every(function (v) { return typeof v === "string" && v.length; }) || seen.has(ad.key)) throw new Error("Clave compuesta invalida.");
        seen.add(ad.key);
      });
    }
    function coverageText(coverage) {
      var text = [coverage.complete === true ? "Cobertura completa" : "Cobertura incompleta: exportacion bloqueada"];
      text.push("Actualizado: " + String(coverage.lastUpdated || "sin dato"));
      coverage.warnings.forEach(function (w) { text.push(typeof w === "string" ? w : JSON.stringify(w)); });
      return text;
    }
    function render() {
      results.replaceChildren();
      var context = node(doc, "p", "lpm-context", brands.find(function (b) { return b.id === applied.brandId; }).name + " | " + applied.dateFrom + " - " + applied.dateTo);
      results.append(context);
      var reportAccounts = summary.accounts.filter(function (a) {
        return (!applied.platform || a.platform === applied.platform) && (!applied.accountId || a.accountId === applied.accountId);
      });
      results.append(node(doc, "p", "lpm-muted", "Zonas horarias del reporte: " + Array.from(new Set(reportAccounts.map(function (a) { return a.timeZone; }).filter(Boolean))).join(", ")));
      var totals = node(doc, "div", "lpm-totals");
      display.totalsByCurrency.forEach(function (total) {
        var item = node(doc, "div", "lpm-total");
        item.append(node(doc, "span", "", "Inversion USD"), node(doc, "strong", "", money(total.usdAmount, "USD")), node(doc, "small", "", total.usdPartial ? "Parcial" : display.usdView && display.usdView.rateBasis.length ? "Con conversion estimada" : "Reportada")); totals.append(item);
      });
      if (!display.totalsByCurrency.length) totals.append(node(doc, "p", "lpm-muted", "USD pendiente: sin total USD reportado."));
      [["Campanas", summary.campaignCount], ["Anuncios", summary.adCount]].forEach(function (pair) {
        var item = node(doc, "div", "lpm-total"); item.append(node(doc, "span", "", pair[0]), node(doc, "strong", "", Number.isFinite(pair[1]) ? pair[1] : "Sin dato")); totals.append(item);
      });
      results.append(totals);
      if (display.platformBreakdown.length) {
        var breakdown = node(doc, "section", "lpm-breakdown");
        breakdown.append(node(doc, "h4", "", "Por plataforma"));
        display.platformBreakdown.forEach(function (row) {
          var line = node(doc, "div", "lpm-breakdown-row");
          line.append(node(doc, "strong", "", platforms[row.platform] || row.platform));
          var currencies = node(doc, "div", "lpm-breakdown-currencies");
          (Array.isArray(row.totalsByCurrency) ? row.totalsByCurrency : []).forEach(function (total) {
            currencies.append(node(doc, "span", "", money(total.usdAmount, "USD") + (total.usdPartial ? " (parcial)" : "")));
          });
          if (!currencies.childNodes.length) {
            var noActivity = summary.coverage.complete === true && row.campaignCount === 0 && row.adCount === 0;
            currencies.append(node(doc, "span", "lpm-muted", noActivity ? "Sin actividad" : "USD pendiente"));
          }
          line.append(currencies, node(doc, "span", "lpm-muted", "Campanas: " + (Number.isFinite(row.campaignCount) ? row.campaignCount : "sin dato") + " | Anuncios: " + (Number.isFinite(row.adCount) ? row.adCount : "sin dato")));
          breakdown.append(line);
        });
        results.append(breakdown);
      }
      var coverage = node(doc, "div", "lpm-coverage" + (summary.coverage.complete === true && !display.usdCoverage.partial ? "" : " lpm-warning"));
      coverageText(summary.coverage).concat(display.usdCoverage.warnings).forEach(function (line) { coverage.append(node(doc, "p", "", line)); });
      if (display.usdView && display.usdView.rateBasis.length) {
        var rates = node(doc, "details", "lpm-rates");
        rates.append(node(doc, "summary", "", "Tasas por fecha"));
        var rateList = node(doc, "dl", "lpm-rate-list");
        display.usdView.rateBasis.forEach(function (rate) {
          var group = node(doc, "div", "lpm-rate-row");
          var dateTerm = node(doc, "dt", "");
          var day = node(doc, "time", "", rate.date);
          day.dateTime = rate.date;
          dateTerm.append(day);
          group.append(dateTerm, node(doc, "dd", "", rate.gtqPerUsd + " GTQ por USD"));
          rateList.append(group);
        });
        var bank = node(doc, "a", "", "Fuente: Banco de Guatemala");
        bank.href = display.usdView.rateBasis[0].reference;
        bank.target = "_blank";
        bank.rel = "noopener noreferrer";
        rates.append(rateList, bank);
        coverage.append(rates);
      }
      results.append(coverage);
      var chart = node(doc, "section", "lpm-chart"); chart.append(node(doc, "h3", "", "Inversion diaria USD"));
      var rows = display.dailySeries.filter(function (r) { return validDate(r.date); }).sort(function (a, b) { return a.date.localeCompare(b.date); });
      if (rows.length) {
        var bars = node(doc, "div", "lpm-bars");
        var max = Math.max.apply(null, [0].concat(rows.filter(function (r) { return !r.usdPending; }).map(function (r) { return r.usdAmount; })));
        rows.forEach(function (row) {
          var barRow = node(doc, "div", "lpm-bar-row");
          var track = node(doc, "div", "lpm-track"); var bar = node(doc, "div", "lpm-bar");
          if (!row.usdPending) { bar.style.width = (max ? row.usdAmount / max * 100 : 0) + "%"; track.append(bar); }
          track.setAttribute("aria-hidden", "true");
          barRow.append(node(doc, "time", "", row.date), track, node(doc, "span", "", money(row.usdAmount, "USD"))); bars.append(barRow);
        }); chart.append(bars);
      }
      if (!rows.length) chart.append(node(doc, "p", "lpm-empty", "Sin hechos diarios reportados."));
      results.append(chart, node(doc, "h3", "", "Anuncios"));
      var gallery = node(doc, "div", "lpm-gallery");
      display.ads.forEach(function (ad) {
        var card = node(doc, "article", "lpm-ad");
        var preview = node(doc, "div", "lpm-preview", evidenceEligible(ad) ? "Cargando imagen..." : "Sin imagen elegible para evidencia");
        preview.dataset.previewKey = ad.key;
        var body = node(doc, "div", "lpm-ad-body");
        body.append(node(doc, "h4", "", ad.name || ad.adId), node(doc, "p", "", ad.campaignName || ad.campaignId || "Sin campana"),
          node(doc, "p", "lpm-muted", (platforms[ad.platform] || ad.platform) + " | " + ad.accountId + " | " + ad.adId),
          node(doc, "p", "", money(ad.usdAmount, "USD") + " | Impresiones: " + (Number.isFinite(ad.impressions) ? ad.impressions : "sin dato")),
          node(doc, "small", "lpm-muted", mediaLabel(ad.mediaKind, ad.hasMedia === true && ad.original === true)));
        var row = node(doc, "div", "lpm-ad-actions");
        var label = node(doc, "label", "lpm-select"); var checkbox = node(doc, "input"); checkbox.type = "checkbox"; checkbox.dataset.adKey = ad.key; checkbox.disabled = true;
        checkbox.addEventListener("change", function () { if (checkbox.checked && selected.size < 3 && media.has(ad.key) && exportable([ad.key])) selected.add(ad.key); else selected.delete(ad.key); updateSelection(); });
        label.append(checkbox, doc.createTextNode("Seleccionar"));
        var evidence = button("Evidencia PNG", true); evidence.dataset.evidence = ad.key; evidence.disabled = true;
        evidence.addEventListener("click", function () { exportAds([ad.key]); });
        row.append(label, evidence); body.append(row); card.append(preview, body); gallery.append(card);
      });
      if (!summary.ads.length) gallery.append(node(doc, "p", "lpm-empty", "No hay anuncios para estos filtros."));
      results.append(gallery); updateSelection();
    }
    function mediaLabel(kind, available) {
      if (kind === "text") return "Anuncio de texto";
      if (!available) return "Sin medio original disponible";
      return kind === "video" ? "Portada de video" : kind === "carousel" ? "Portada de carrusel" : "Imagen original";
    }
    function decode(url) {
      return new Promise(function (resolve, reject) {
        var img = new win.Image();
        var timer = win.setTimeout(function () { finish(new Error("Tiempo de imagen agotado.")); }, 15000); timers.add(timer);
        function finish(error) {
          win.clearTimeout(timer); timers.delete(timer); decoders.delete(cancel); img.onload = null; img.onerror = null;
          if (error) reject(error); else resolve(img);
        }
        function cancel() { finish(new Error("Imagen cancelada.")); img.src = ""; }
        decoders.add(cancel);
        img.onload = function () { finish(img.naturalWidth && img.naturalHeight ? null : new Error("Imagen vacia.")); };
        img.onerror = function () { finish(new Error("Imagen no decodificable.")); }; img.src = url;
      });
    }
    async function loadGallery(token) {
      var queue = summary.ads.filter(evidenceEligible), index = 0;
      async function worker() {
        while (current(token) && index < queue.length) {
          var ad = queue[index++], url;
          var preview = Array.from(results.querySelectorAll("[data-preview-key]")).find(function (el) { return el.dataset.previewKey === ad.key; });
          try {
            var response = await request("media", Object.assign({}, applied, { platform: ad.platform, accountId: ad.accountId, adId: ad.adId }));
            if (!current(token)) return;
            if (!response || !(response.blob instanceof win.Blob) || !/^image\/(png|jpeg|webp|gif|avif)$/i.test(response.blob.type) || !response.blob.size) throw new Error("Media invalida.");
            url = win.URL.createObjectURL(response.blob); urls.add(url);
            var img = await decode(url);
            if (!current(token)) { revoke(url); return; }
            img.alt = String(ad.name || ad.adId); img.className = "lpm-image";
            preview.replaceChildren(img);
            media.set(ad.key, { image: img, kind: ad.mediaKind || response.kind, evidenceProof: response.evidenceProof }); updateSelection();
          } catch (error) {
            if (url) revoke(url);
            if (!current(token)) return;
            preview.textContent = "Imagen no disponible";
            report(error, "Una imagen no pudo cargarse. Vuelve a aplicar los filtros para reintentar.");
          }
        }
      }
      for (var i = 0; i < Math.min(4, queue.length); i++) worker();
    }
    function revoke(url) { if (urls.delete(url)) win.URL.revokeObjectURL(url); }
    // Wrap by measured pixels, including long IDs, so no text can escape the PNG.
    function wrap(ctx, text, width) {
      var lines = [], line = "";
      Array.from(String(text).replace(/[\r\n]+/g, " ")).forEach(function (char) {
        if (line && ctx.measureText(line + char).width > width) { lines.push(line); line = ""; }
        line += char;
      });
      if (line) lines.push(line);
      return lines.length ? lines : [""];
    }
    async function exportAds(keys) {
      if (dead || exporting || !summary || !matchesAppliedFilters()) return;
      var token = revision, snapshot = Object.assign({}, applied);
      var ads = keys.map(function (key) { return summary.ads.find(function (ad) { return ad.key === key; }); });
      try {
        if (!keys.length || keys.length > 3 || new Set(keys).size !== keys.length || ads.some(function (ad) { return !ad || !evidenceEligible(ad) || !media.has(ad.key); })) throw new Error("Selecciona de uno a tres anuncios con imagen e impresiones.");
        if (!exportable(keys)) throw new Error("Importe USD pendiente: no se puede exportar este anuncio sin USD verificado.");
        if (summary.coverage.complete !== true) throw new Error("La cobertura incompleta no permite exportar evidencia.");
        exporting = true; updateSelection(); notice.classList.remove("lpm-error"); notice.textContent = "Preparando evidencia...";
        var canvas = doc.createElement("canvas"), ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas no disponible.");
        var width = 1200, pad = 40, gap = 24, col = (width - pad * 2 - gap * (ads.length - 1)) / ads.length;
        ctx.font = "18px sans-serif";
        var brand = brands.find(function (b) { return b.id === snapshot.brandId; }).name;
        var top = ["Paid media | " + brand, snapshot.dateFrom + " - " + snapshot.dateTo,
          "Plataforma: " + (snapshot.platform || "todas") + " | Cuenta: " + (snapshot.accountId || "todas") + " | Campana: " + (snapshot.campaignId || "todas")];
        var topLines = top.flatMap(function (line) { return wrap(ctx, line, width - pad * 2); });
        var details = ads.map(function (ad) {
          return [ad.name || ad.adId, ad.campaignName || ad.campaignId || "Sin campana", ad.platform + " | " + ad.accountId + " | " + ad.adId,
            mediaLabel(media.get(ad.key).kind, true), money(displayedAd(ad.key).usdAmount, "USD"), "Impresiones: " + ad.impressions,
            "Zona horaria: " + (ad.timeZone || "sin dato")]
            .flatMap(function (line) { return wrap(ctx, line, col); });
        });
        var foot = coverageText(summary.coverage).concat(display.usdCoverage.warnings).flatMap(function (line) { return wrap(ctx, line, width - pad * 2); });
        var images = ads.map(function (ad) {
          var image = media.get(ad.key).image;
          var scale = Math.min(col / image.naturalWidth, 480 / image.naturalHeight);
          return { image: image, width: image.naturalWidth * scale, height: image.naturalHeight * scale };
        });
        var imageY = pad + topLines.length * 26 + 24;
        var imageHeight = Math.max.apply(null, images.map(function (item) { return item.height; }));
        var detailY = imageY + imageHeight + 28;
        var footY = detailY + Math.max.apply(null, details.map(function (lines) { return lines.length; })) * 26 + 28;
        var height = footY + foot.length * 26 + pad;
        if (height > 8192) throw new Error("El contenido excede las dimensiones de evidencia permitidas.");
        canvas.width = width; canvas.height = height; ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, width, height);
        ctx.font = "18px sans-serif"; ctx.fillStyle = "#14231c";
        topLines.forEach(function (line, i) { ctx.fillText(line, pad, pad + 20 + i * 26); });
        images.forEach(function (item, i) {
          var x = pad + i * (col + gap);
          ctx.drawImage(item.image, x + (col - item.width) / 2, imageY + (imageHeight - item.height) / 2, item.width, item.height);
          details[i].forEach(function (line, j) { ctx.fillText(line, x, detailY + j * 26); });
        });
        ctx.fillStyle = "#667169"; foot.forEach(function (line, i) { ctx.fillText(line, pad, footY + i * 26); });
        var blob = await new Promise(function (resolve, reject) { canvas.toBlob(function (value) { if (value) resolve(value); else reject(new Error("No se pudo generar el PNG.")); }, "image/png"); });
        if (!current(token) || !matchesAppliedFilters()) return;
        notice.textContent = "Autorizando evidencia...";
        var authorization = await request("export-authorize", Object.assign({}, snapshot, { dataVersion:summary.dataVersion, ads: ads.map(function (ad) {
          var item = { key: ad.key, platform: ad.platform, accountId: ad.accountId, adId: ad.adId };
          var proof = media.get(ad.key).evidenceProof;
          if (proof) item.evidenceProof = proof;
          return item;
        }) }));
        if (!current(token) || !matchesAppliedFilters()) return;
        if (!authorization || authorization.authorized !== true || !Array.isArray(authorization.keys) || authorization.keys.length !== keys.length ||
            new Set(authorization.keys).size !== keys.length || !keys.every(function (key) { return authorization.keys.includes(key); })) throw new Error("Evidencia no autorizada.");
        if (!authorization.coverage || authorization.coverage.complete !== true || !Array.isArray(authorization.coverage.warnings)) throw new Error("La cobertura autorizada esta incompleta.");
        if (authorization.dataVersion !== summary.dataVersion) throw new Error("Los datos cambiaron. Vuelve a aplicar los filtros antes de descargar.");
        var url = win.URL.createObjectURL(blob); urls.add(url);
        var link = node(doc, "a"); link.href = url; link.download = "lumen-paid-media-" + snapshot.dateFrom + "-" + snapshot.dateTo + ".png";
        root.append(link); link.click(); link.remove();
        var timer = win.setTimeout(function () { timers.delete(timer); revoke(url); }, 1000); timers.add(timer);
        notice.textContent = "PNG generado. Descarga iniciada.";
      } catch (error) { if (current(token)) report(error, error.message || "No se pudo exportar la evidencia."); }
      finally { if (current(token)) { exporting = false; updateSelection(); } }
    }
    function exportSelection() { exportAds(Array.from(selected)); }
    form.addEventListener("submit", submit); form.addEventListener("change", change); exportButton.addEventListener("click", exportSelection);
    var instance = { destroy: function () {
      if (dead) return;
      dead = true; revision++; release(); timers.forEach(function (timer) { win.clearTimeout(timer); }); timers.clear();
      form.removeEventListener("submit", submit); form.removeEventListener("change", change); exportButton.removeEventListener("click", exportSelection);
      root.remove(); summary = null; display = null; applied = null;
      if (active === instance) active = null;
    } };
    active = instance; updateSelection(); return instance;
  }
  return { mount: mount, destroy: function () { if (active) active.destroy(); }, projectUSD: projectUSD, canExportUSD: canExportUSD, formatUSD: money };
}));
