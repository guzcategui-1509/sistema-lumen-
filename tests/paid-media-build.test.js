const assert = require("node:assert/strict");
const { mkdtemp, readFile, readdir, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = resolve(__dirname, "..");
const sampleId = "00000000-0000-4000-8000-000000000001";

async function harness(t) {
  const { buildStaticWorkspace } = await import("../build-lumen-static.mjs");
  const folder = await mkdtemp(join(tmpdir(), "lumen-build-test-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const destination = join(folder, "dist");
  return { destination, build: excludedBrandIds => buildStaticWorkspace({ source, destination, excludedBrandIds }) };
}

test("deployment keeps the approved Paid Media exclusion out of Git and copies only public runtime assets", async t => {
  const { destination, build } = await harness(t);
  await build(`${sampleId}, ${sampleId}`);
  const files = await readdir(destination, { recursive: true });
  assert.deepEqual(files.sort(), [
    "app.js", "assets", "assets/lumen-logo.png", "assets/lumen-paid-media-config.js", "config.js", "index.html",
    "paid-media-admin.css", "paid-media-admin.js", "paid-media-workspace.css", "paid-media-workspace.js",
    "phase-reorder.js", "styles.css",
  ]);
  assert.deepEqual(await readFile(join(destination, "config.js")), await readFile(join(source, "config.js")));
  const scope = { window: {} };
  vm.runInNewContext(await readFile(join(destination, "assets/lumen-paid-media-config.js"), "utf8"), scope);
  assert.equal(scope.window.LUMEN_PAID_MEDIA_CONFIG.enabled, true);
  assert.equal(JSON.stringify(scope.window.LUMEN_PAID_MEDIA_CONFIG.excludedBrandIds), JSON.stringify([sampleId]));
  assert.equal(scope.window.LUMEN_SUPABASE_CONFIG, undefined);
});

test("missing or malformed configuration cannot produce a deployable build", async t => {
  const { destination, build } = await harness(t);
  for (const input of [undefined, "", "invalid", `${sampleId},`]) {
    await assert.rejects(build(input), /Set LUMEN_PAID_MEDIA_EXCLUDED_BRAND_IDS/);
    await assert.rejects(readdir(destination), { code: "ENOENT" });
  }
});
