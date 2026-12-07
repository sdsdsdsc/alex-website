// Browser tests for the private Collector pages. Everything runs on this computer: Firebase
// emulators with this repository's rules, the real pages, and the Collector service from the
// heritage-collector repository when it is next to this one (COLLECTOR_REPO to change that).
// The "demo-" project ID keeps the Firebase tools away from production.

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const collector = resolve(process.env.COLLECTOR_REPO ?? join(root, "../heritage-collector"));
const work = mkdtempSync(join(tmpdir(), "collector-browser-"));
try {
  for (const name of ["firestore.rules", "storage.rules"]) cpSync(join(root, name), join(work, name));
  writeFileSync(join(work, "firebase.json"), JSON.stringify({
    firestore: { rules: "firestore.rules" },
    storage: { rules: "storage.rules" },
    emulators: { auth: { port: 9399 }, firestore: { port: 8380 }, storage: { port: 9398 }, ui: { enabled: false }, singleProjectMode: true }
  }));
  const command = `"${join(root, "node_modules/.bin/playwright")}" test --config "${join(root, "tests/collector-browser.config.mjs")}" ${process.argv.slice(2).join(" ")}`;
  const result = spawnSync(join(root, "node_modules/.bin/firebase"), ["emulators:exec", "--only", "auth,firestore,storage", "--project", "demo-collector", command], {
    cwd: work, stdio: "inherit",
    env: {
      ...process.env,
      COLLECTOR_TEST_OUTPUT: join(work, "results"),
      COLLECTOR_REPO: existsSync(join(collector, "service/test/server.mjs")) ? collector : ""
    }
  });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
