import { execSync } from "node:child_process";
import { existsSync } from "node:fs";

const canonicalDocs = [
  "AGENTS.md",
  "README.md",
  "CONTRIBUTING.md",
  "docs/PROJECT-STATE.md",
  "docs/DOC-MISMATCHES.md",
  "docs/MIGRATION-RUNBOOK.md",
  "docs/DEPLOYMENT.md",
  "ROADMAP.md",
  "shared/ARCHITECTURE.md",
  "UBIQUITOUS_LANGUAGE.md",
];

const errors: string[] = [];

for (const file of canonicalDocs) {
  if (!existsSync(file)) {
    errors.push(`Missing canonical harness doc: ${file}`);
    continue;
  }
  try {
    execSync(`git check-ignore -q -- ${JSON.stringify(file)}`, { stdio: "ignore" });
    errors.push(`Canonical harness doc is ignored by git: ${file}`);
  } catch {
    // not ignored
  }
}

if (errors.length > 0) {
  console.error("[docs-harness] FAIL");
  for (const e of errors) console.error(`- ${e}`);
  process.exit(1);
}

console.log(`[docs-harness] PASS (${canonicalDocs.length} canonical docs present and not ignored)`);
