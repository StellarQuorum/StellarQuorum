#!/usr/bin/env node
/**
 * Verify that every initialize() parameter in contracts has a matching --flag
 * in scripts/deploy.sh. CI fails if they drift.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const deployPath = resolve(root, "scripts/deploy.sh");
const tokenSrcPath = resolve(root, "contracts/token/src/lib.rs");
const govSrcPath = resolve(root, "contracts/governance/src/lib.rs");

const deploySrc = readFileSync(deployPath, "utf8");
const tokenSrc = readFileSync(tokenSrcPath, "utf8");
const govSrc = readFileSync(govSrcPath, "utf8");

// Extract initialize parameters from pub fn initialize signatures
// Look for: pub fn initialize(...args...) -> Result<(), ...>
function extractInitParams(src) {
  const match = src.match(/pub fn initialize\s*\([^)]*?\)\s*->/);
  if (!match) return [];

  const initSig = match[0];
  const paramsMatch = initSig.match(/\(([^)]+)\)/);
  if (!paramsMatch) return [];

  const params = paramsMatch[1]
    .split(',')
    .map(p => p.trim())
    .filter(p => p && !p.startsWith('env:') && p !== 'env: Env')
    .map(p => {
      const name = p.split(':')[0].trim();
      return name === 'env' ? null : name;
    })
    .filter(Boolean);

  return params;
}

// Get parameters from both contracts
const tokenParams = extractInitParams(tokenSrc);
const govParams = extractInitParams(govSrc);
const allParams = new Set([...tokenParams, ...govParams]);

// Extract --flag names from the deploy.sh initialize calls.
// Handle both forms: --flag "$VAR" and --flag value
const deployFlags = new Set(
  [...deploySrc.matchAll(/--(\w+)(?:\s+"\$\{?[A-Z_]+\}?"|["\s]+[a-zA-Z0-9]+)/g)]
    .map((m) => m[1])
);

let failed = false;
for (const param of allParams) {
  if (!deployFlags.has(param)) {
    console.error(`[check-deploy-flags] MISSING: initialize() param '${param}' has no --${param} flag in deploy.sh`);
    failed = true;
  }
}

if (failed) {
  console.error("\nUpdate scripts/deploy.sh to match the initialize() signatures in contracts.");
  process.exit(1);
}
console.log(`[check-deploy-flags] OK — ${allParams.size} param(s) all present in deploy.sh`);
