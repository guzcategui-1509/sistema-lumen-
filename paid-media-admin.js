(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) module.exports = factory();
  else if (typeof define === "function" && define.amd) define([], factory);
  else root.LumenPaidMediaAdmin = factory();
}(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  var active = null;
  var platforms = { meta: "Meta", google: "Google", tiktok: "TikTok" };
  function mount(container, options) {
    if (!container || !container.ownerDocument || typeof container.replaceChildren !== "function") throw new TypeError("Contenedor invalido.");
    if (!options || typeof options.request !== "function" || !Array.isArray(options.brands) || !Array.isArray(options.users)) throw new TypeError("Se requieren brands, users y request.");
    if (active) active.destroy();
    var doc = container.ownerDocument, win = doc.defaultView;
    var request = options.request, dead = false, busy = false, loaded = false, version = 0;
    var catalog = { accounts: [], assignments: [], grants: [], audit: [] };
    function canonical(list) {
      var seen = new Set();
      return list.filter(function (row) {
        if (!row || typeof row.id !== "string" || !row.id.trim() || row.id !== row.id.trim() || seen.has(row.id)) return false;
        seen.add(row.id); return true;
      }).map(function (row) { return Object.assign({}, row); });
    }
    var brands = canonical(options.brands);
    var users = canonical(options.users).filter(function (user) {
      return user.isActive !== false && !["cliente", "client", "customer"].includes(String(user.role || "").trim().toLowerCase());
    });
    function el(tag, className, text) {
      var element = doc.createElement(tag);
      if (className) element.className = className;
      if (text !== undefined) element.textContent = String(text);
      return element;
    }
    function button(text) { var b = el("button", "lpma-button", text); b.type = "button"; return b; }
    function fill(select, rows, placeholder) {
      var old = select.value;
      select.replaceChildren(new win.Option(placeholder, ""));
      rows.forEach(function (row) { select.add(new win.Option(String(row[1]), row[0])); });
      select.value = rows.some(function (row) { return row[0] === old; }) ? old : "";
    }
    function field(group, label, name, type, choices) {
      var wrapper = el("label", "lpma-field", label);
      var input = el(choices ? "select" : "input"); input.name = name; input.required = true;
      if (choices) fill(input, choices, "Seleccionar");
      else { input.type = type || "text"; input.maxLength = 256; }
      wrapper.append(input); group.append(wrapper); return input;
    }
    var root = el("details", "lpma-admin");
    root.append(el("summary", "lpma-summary", "Asignaciones de Paid Media"));
    var body = el("div", "lpma-body");
    var toolbar = el("div", "lpma-toolbar"), reload = button("Actualizar catalogo");
    var status = el("p", "lpma-status"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
    toolbar.append(status, reload); body.append(toolbar);
    var forms = [], cleanups = [];
    function listen(target, type, handler) { target.addEventListener(type, handler); cleanups.push(function () { target.removeEventListener(type, handler); }); }
    function form(title, submitLabel) {
      var f = el("form", "lpma-form"), fieldset = el("fieldset", "lpma-fieldset");
      fieldset.append(el("legend", "", title));
      var grid = el("div", "lpma-fields"); fieldset.append(grid);
      var submit = button(submitLabel); submit.type = "submit";
      var actions = el("div", "lpma-actions"); actions.append(submit); fieldset.append(actions);
      f.append(fieldset); body.append(f); forms.push(fieldset); return { form: f, fields: grid, submit: submit };
    }
    var platformOptions = Object.keys(platforms).map(function (p) { return [p, platforms[p]]; });
    var accountForm = form("Registrar cuenta", "Registrar cuenta");
    var ap = field(accountForm.fields, "Plataforma", "platform", null, platformOptions);
    var ai = field(accountForm.fields, "ID de cuenta", "accountId");
    var an = field(accountForm.fields, "Nombre de cuenta", "accountName");
    var ac = field(accountForm.fields, "Moneda", "currency"); ac.placeholder = "ISO 4217"; ac.maxLength = 3; ac.pattern = "[A-Za-z]{3}";
    var at = field(accountForm.fields, "Zona horaria", "timeZone"); at.placeholder = "Zona IANA";
    var campaignForm = form("Asignar campana", "Guardar asignacion");
    var cp = field(campaignForm.fields, "Plataforma", "platform", null, platformOptions);
    var ca = field(campaignForm.fields, "Cuenta existente", "accountId", null, []);
    var ci = field(campaignForm.fields, "ID de campana", "campaignId");
    var cn = field(campaignForm.fields, "Nombre de campana", "campaignName");
    var cb = field(campaignForm.fields, "Marca", "brandId", null, brands.map(function (b) { return [b.id, b.name || b.id]; }));
    var accessForm = form("Acceso al modulo", "Guardar acceso");
    var au = field(accessForm.fields, "Usuario interno", "userId", null, users.map(function (u) { return [u.id, (u.name || u.id) + (u.role ? " (" + u.role + ")" : "")]; }));
    var toggleLabel = el("label", "lpma-toggle"), enabled = el("input"); enabled.type = "checkbox"; enabled.name = "enabled";
    toggleLabel.append(enabled, doc.createTextNode("Modulo habilitado")); accessForm.fields.append(toggleLabel);
    var lists = el("div", "lpma-catalog"); body.append(lists); root.append(body); container.replaceChildren(root);
    function current(token) { return !dead && version === token; }
    function setBusy(value) {
      busy = value; root.setAttribute("aria-busy", String(value));
      forms.forEach(function (fieldset) { fieldset.disabled = value || !loaded; });
      reload.disabled = value;
      ca.disabled = !cp.value || !catalog.accounts.some(function (a) { return a.platform === cp.value; });
      campaignForm.submit.disabled = !brands.length || !catalog.accounts.length;
      accessForm.submit.disabled = !users.length;
    }
    function notify(message, error) {
      status.textContent = message; status.classList.toggle("lpma-error", Boolean(error));
      if (error && typeof options.onError === "function") { try { options.onError(error); } catch (_) { /* Keep parent callback failures isolated. */ } }
    }
    function errorMessage(error) {
      var code = String(error && (error.code || error.message) || "");
      if (/42501|403|forbidden|denied|permission/i.test(code)) return "No tienes permiso para realizar esta operacion.";
      return "No se pudo completar la operacion. Revisa los datos y vuelve a intentar.";
    }
    function accountsForPlatform() {
      fill(ca, catalog.accounts.filter(function (a) { return a.platform === cp.value; }).map(function (a) {
        return [JSON.stringify([a.platform, a.account_id]), (a.name || a.account_id) + " | " + a.account_id];
      }), "Seleccionar cuenta");
      setBusy(busy);
    }
    function grantForUser() { enabled.checked = catalog.grants.some(function (g) { return g.user_id === au.value; }); }
    function checkCatalog(data) {
      if (!data || !["accounts", "assignments", "grants", "audit"].every(function (key) {
        return Array.isArray(data[key]) && data[key].every(function (row) { return row && typeof row === "object" && !Array.isArray(row); });
      })) throw new Error("Catalogo invalido.");
      var seen = new Set();
      data.accounts.forEach(function (a) {
        var key = JSON.stringify([a.platform, a.account_id]);
        if (!Object.prototype.hasOwnProperty.call(platforms, a.platform) || typeof a.account_id !== "string" || !a.account_id.trim() || seen.has(key)) throw new Error("Cuenta invalida en catalogo.");
        seen.add(key);
      });
      return data;
    }
    function section(title, rows, renderRow) {
      var section = el("section", "lpma-section"); section.append(el("h4", "", title));
      if (!rows.length) section.append(el("p", "lpma-empty", "Sin registros."));
      else {
        var list = el("ul", "lpma-list");
        rows.forEach(function (row) { var item = el("li", "lpma-row"); renderRow(item, row); list.append(item); }); section.append(list);
      }
      lists.append(section);
    }
    function renderCatalog() {
      lists.replaceChildren();
      section("Cuentas registradas", catalog.accounts, function (item, a) {
        item.append(el("strong", "", a.name || a.account_id), el("span", "", (platforms[a.platform] || a.platform) + " | " + a.account_id), el("span", "lpma-muted", String(a.currency || "Sin moneda") + " | " + String(a.time_zone || "Sin zona horaria")));
      });
      section("Campanas asignadas", catalog.assignments, function (item, a) {
        var brand = brands.find(function (b) { return b.id === a.brand_id; });
        item.append(el("strong", "", a.campaign_name || a.campaign_id), el("span", "", (platforms[a.platform] || a.platform) + " | " + a.account_id + " | " + a.campaign_id), el("span", "lpma-muted", brand ? brand.name || brand.id : "Marca no disponible"));
      });
      section("Accesos habilitados", users.filter(function (u) { return catalog.grants.some(function (g) { return g.user_id === u.id; }); }), function (item, user) {
        item.append(el("strong", "", user.name || user.id), el("span", "lpma-muted", "Paid Media habilitado"));
      });
      section("Auditoria", catalog.audit, function (item, entry) {
        var actor = users.find(function (u) { return u.id === entry.actor_id; });
        var timestamp = new Date(entry.created_at);
        var date = entry.created_at && Number.isFinite(timestamp.getTime()) ? timestamp.toLocaleString("es-MX") : String(entry.created_at || "Sin fecha");
        item.append(el("strong", "", entry.action || "Sin accion"), el("span", "lpma-muted", date + " | " + (actor ? actor.name || actor.id : entry.actor_id || "Sin actor")));
        var text = typeof entry.details === "string" ? entry.details : JSON.stringify(entry.details == null ? {} : entry.details, null, 2);
        item.append(el("pre", "lpma-audit-details", text));
      });
    }
    async function fetchCatalog(token) {
      var data = await request("catalog", {});
      if (!current(token)) return false;
      catalog = checkCatalog(data); loaded = true;
      accountsForPlatform(); grantForUser(); renderCatalog(); return true;
    }
    async function load() {
      if (dead || busy || !root.open) return;
      var token = ++version; setBusy(true); notify("Cargando catalogo...");
      try { if (await fetchCatalog(token)) notify("Catalogo actualizado."); }
      catch (error) { if (current(token)) { loaded = false; notify("No se pudo cargar el catalogo. Usa Actualizar catalogo para reintentar.", error); } }
      finally { if (current(token)) setBusy(false); }
    }
    function value(input, label) {
      var text = input.value.trim();
      if (!text || text.length > 256) throw new Error("VALIDATION:" + label + " es obligatorio (maximo 256 caracteres).");
      return text;
    }
    function platformValue(input) {
      if (!Object.prototype.hasOwnProperty.call(platforms, input.value)) throw new Error("VALIDATION:Selecciona una plataforma valida.");
      return input.value;
    }
    function registerPayload() {
      var currency = value(ac, "Moneda").toUpperCase(), zone = value(at, "Zona horaria");
      if (!/^[A-Z]{3}$/.test(currency)) throw new Error("VALIDATION:La moneda debe tener tres letras ISO.");
      try { new Intl.DateTimeFormat("es-MX", { timeZone: zone }); } catch (_) { throw new Error("VALIDATION:Selecciona una zona horaria IANA valida."); }
      return { target_platform: platformValue(ap), target_account_id: value(ai, "ID de cuenta"), target_name: value(an, "Nombre de cuenta"), target_currency: currency, target_time_zone: zone };
    }
    function assignmentPayload() {
      var platform = platformValue(cp);
      var account = catalog.accounts.find(function (a) { return a.platform === platform && JSON.stringify([a.platform, a.account_id]) === ca.value; });
      var brand = brands.find(function (b) { return b.id === cb.value; });
      if (!account) throw new Error("VALIDATION:Selecciona una cuenta existente de esa plataforma.");
      if (!brand) throw new Error("VALIDATION:Selecciona una marca disponible.");
      return { target_platform: platform, target_account_id: account.account_id, target_campaign_id: value(ci, "ID de campana"), target_campaign_name: value(cn, "Nombre de campana"), target_brand_id: brand.id };
    }
    function accessPayload() {
      if (!users.some(function (u) { return u.id === au.value; })) throw new Error("VALIDATION:Selecciona un usuario interno activo.");
      return { target_user_id: au.value, enabled: enabled.checked };
    }
    function handleSubmit(form, action, payload, success) {
      listen(form, "submit", async function (event) {
        event.preventDefault(); if (dead || busy || !loaded) return;
        var data;
        try { data = payload(); } catch (error) { notify(error.message.replace(/^VALIDATION:/, ""), error); return; }
        var token = ++version, saved = false; setBusy(true); notify("Guardando...");
        try {
          var response = await request(action, data);
          if (!current(token)) return;
          if (response === false || response && (response.error || response.authorized === false || response.success === false)) throw new Error("Operacion rechazada.");
          saved = true; loaded = false;
          notify("Cambios guardados. Actualizando catalogo...");
          if (await fetchCatalog(token)) notify(success);
        } catch (error) {
          if (current(token)) notify(saved ? "Cambios guardados, pero no se pudo recargar el catalogo. Usa Actualizar catalogo; no repitas el envio." : errorMessage(error), error);
        } finally { if (current(token)) setBusy(false); }
      });
    }
    handleSubmit(accountForm.form, "register-account", registerPayload, "Cuenta registrada. Catalogo actualizado.");
    handleSubmit(campaignForm.form, "assign-campaign", assignmentPayload, "Asignacion guardada. Catalogo actualizado.");
    handleSubmit(accessForm.form, "set-access", accessPayload, "Acceso al modulo actualizado.");
    listen(cp, "change", function () { ca.value = ""; accountsForPlatform(); });
    listen(au, "change", grantForUser);
    listen(reload, "click", load);
    listen(root, "toggle", function () { if (root.open && !loaded && !busy) load(); });
    setBusy(false);
    var instance = { destroy: function () {
      if (dead) return;
      dead = true; version++; cleanups.forEach(function (cleanup) { cleanup(); }); cleanups.length = 0;
      root.remove(); catalog = { accounts: [], assignments: [], grants: [], audit: [] };
      if (active === instance) active = null;
    } };
    active = instance; return instance;
  }
  return { mount: mount, destroy: function () { if (active) active.destroy(); } };
}));
