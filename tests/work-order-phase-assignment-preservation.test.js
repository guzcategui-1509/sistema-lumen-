const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const appSource = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");

test("maps Supabase phase assignee and deadline fields into UI fields", () => {
  const mapperStart = appSource.indexOf("function mapDbWorkOrderPhase(row)");
  assert.notEqual(mapperStart, -1, "mapDbWorkOrderPhase should exist");
  const mapperEnd = appSource.indexOf("function mapDbWorkOrderPhaseComment", mapperStart);
  const mapperSource = appSource.slice(mapperStart, mapperEnd);

  assert.match(mapperSource, /assignedTo:\s*row\.assigned_to\s*\|\|\s*""/);
  assert.match(mapperSource, /dueDate:\s*row\.due_date\s*\|\|\s*""/);
});

test("renders phase assignee and deadline from normalized phase fields", () => {
  assert.match(appSource, /phaseAssigneeLabel\(phase\.assignedTo\)/);
  assert.match(appSource, /phase\.dueDate\s*\?\s*escapeHtml\(formatDate\(phase\.dueDate\)\)\s*:\s*"Sin deadline"/);
});

test("keeps the selected phase assignee available even if the profile is not in the local user list", () => {
  const optionsStart = appSource.indexOf("function renderPhaseAssigneeOptions");
  assert.notEqual(optionsStart, -1, "renderPhaseAssigneeOptions should exist");
  const optionsEnd = appSource.indexOf("function renderWorkOrderPhaseEditorRow", optionsStart);
  const optionsSource = appSource.slice(optionsStart, optionsEnd);

  assert.match(optionsSource, /activeUserId && !hasActiveUserOption/);
  assert.match(optionsSource, /phaseAssigneeLabel\(activeUserId\)/);
});

test("blocks saving when loaded phase assignee or deadline would be cleared implicitly", () => {
  const guardStart = appSource.indexOf("function validateLoadedPhaseIntegrityBeforeSave");
  assert.notEqual(guardStart, -1, "validateLoadedPhaseIntegrityBeforeSave should exist");
  const guardEnd = appSource.indexOf("function validateWorkOrderValues", guardStart);
  const guardSource = appSource.slice(guardStart, guardEnd);

  assert.match(guardSource, /assigned_to_would_be_cleared/);
  assert.match(guardSource, /due_date_would_be_cleared/);
  assert.match(appSource, /work-order-edit:blocked-phases-not-ready/);
  assert.match(appSource, /work-order-edit:blocked-phase-integrity/);
});

function createPhaseReader(readPage) {
  const context = vm.createContext({
    workOrderPhases: (order) => order.phases,
    supabaseClient: {
      from(relation) {
        assert.equal(relation, "work_order_phases");
        const request = { order: [] };
        return {
          select(columns, options) {
            request.columns = columns;
            assert.equal(options.count, "exact");
            return this;
          },
          eq(column, value) {
            assert.equal(column, "work_order_id");
            request.orderId = value;
            return this;
          },
          order(column, options) {
            assert.equal(options.ascending, true);
            request.order.push(column);
            return this;
          },
          range(start, end) {
            assert.deepEqual(request.order, ["sort_order", "created_at", "id"]);
            return readPage({ ...request, start, end });
          },
        };
      },
    },
  });
  for (const [start, end] of [
    ["async function loadWorkOrderPhaseRows", "async function loadSupabaseData"],
    ["async function hasCurrentWorkOrderPhaseIds", "function validateWorkOrderValues"],
  ]) {
    vm.runInContext(appSource.slice(appSource.indexOf(start), appSource.indexOf(end)), context);
  }
  return context;
}

test("loads phases 8 through 10 that sort beyond the first 1000 rows", async () => {
  const lastPhases = [7, 8, 9].map((sort_order) => ({
    id: `target-${sort_order}`,
    work_order_id: "target",
    sort_order,
    assigned_to: `owner-${sort_order}`,
    due_date: "2026-12-10",
    status: "in_progress",
  }));
  const firstRows = Array.from({ length: 1000 }, (_, id) => ({
    id: `phase-${id}`,
    work_order_id: id < 7 ? "target" : "another",
  }));
  const rows = [...firstRows, ...lastPhases];
  const offsets = [];
  const { loadWorkOrderPhaseRows } = createPhaseReader(({ columns, start, end }) => {
    assert.equal(columns, "*");
    offsets.push(start);
    return { data: rows.slice(start, Math.min(end + 1, start + 275)), count: rows.length };
  });
  const result = await loadWorkOrderPhaseRows();
  assert.equal(result.error, null);
  assert.equal(result.data.length, 1003);
  const targetPhases = Array.from(result.data).filter((row) => row.work_order_id === "target");
  assert.equal(targetPhases.length, 10);
  assert.deepEqual(targetPhases.slice(-3), lastPhases);
  assert.deepEqual(offsets, [0, 275, 550, 825]);
});

test("does not expose partial rows when a subsequent page fails, repeats IDs, or changes the count", async () => {
  for (const secondPage of [
    { data: null, error: { message: "network interrupted" } },
    { data: [{ id: "first" }], count: 2 },
    { data: [{ id: "second" }], count: 3 },
    { data: [], count: 2 },
    { data: [{ id: "second" }], count: null },
  ]) {
    const { loadWorkOrderPhaseRows } = createPhaseReader(({ start }) =>
      start === 0 ? { data: [{ id: "first" }], count: 2 } : secondPage,
    );
    const result = await loadWorkOrderPhaseRows();
    assert.equal(result.data, null);
    assert.ok(result.error);
  }
});

test("a confirmed empty result is distinct from an incomplete read", async () => {
  const { loadWorkOrderPhaseRows } = createPhaseReader(() => ({ data: [], count: 0 }));
  const { data, error } = await loadWorkOrderPhaseRows();
  assert.equal(error, null);
  assert.equal(data.length, 0);
});

test("refuses to save an outdated editor that does not contain all persisted phase IDs", async () => {
  const serverIds = Array.from({ length: 10 }, (_, index) => ({ id: `existing-${index}` }));
  const { hasCurrentWorkOrderPhaseIds } = createPhaseReader(({ columns, orderId }) => {
    assert.equal(columns, "id");
    assert.equal(orderId, "target");
    return { data: serverIds, count: serverIds.length };
  });
  const phases = serverIds.map(({ id }) => ({ dbId: id }));
  assert.equal(await hasCurrentWorkOrderPhaseIds({ dbId: "target", phases: phases.slice(0, 7) }), false);
  assert.equal(await hasCurrentWorkOrderPhaseIds({ dbId: "target", phases }), true);

  const editorSource = appSource.slice(appSource.indexOf("async function updateWorkOrderFromForm"));
  const guard = editorSource.indexOf("await hasCurrentWorkOrderPhaseIds(order)");
  const update = editorSource.indexOf('from("work_orders").update(');
  assert.ok(guard !== -1 && update > guard, "must reject incomplete editors before any order write");
});
