#!/usr/bin/env node
// Merge the measured reports into one JSON evidence file. No new measurements.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => JSON.parse(fs.readFileSync(path.join(HERE, f), 'utf8'));
const node = read('github-tier-node-report.json');
const browser = read('github-tier-browser-report.json');
const contract = read('github-tier-contract-report.json');
const authoring = read('github-authoring-report.json');

const report = {
  schema: 1, task: 'D5 tier 2 — github:owner/repo@<sha>',
  verdict: [node.verdict, browser.verdict, contract.verdict].every((v) => v === 'pass') ? 'pass' : 'fail',
  cases: { node: node.cases, browser: browser.cases, contract: contract.cases },
  passed: { node: node.passed, browser: browser.passed, contract: contract.passed },
  workingEndpoint: 'https://raw.githubusercontent.com/<owner>/<repo>/<sha>/<path> (ACAO: *)',
  blockedEndpoints: [
    'https://api.github.com/repos/<owner>/<repo>/tarball/<sha> → 302 → codeload.github.com (ACAO: https://render.githubusercontent.com only)',
    'https://codeload.github.com/<owner>/<repo>/tar.gz/<sha> (same wrong ACAO)',
  ],
  apiEndpointsAuthoringOnly: ['commits/<ref> → immutable SHA', 'git/trees/<sha>?recursive=1 (CORS *)'],
  pinnedLibraries: authoring.pins.map((p) => ({
    manifestEntry: `github:${p.owner}/${p.repo}@${p.sha}`, resolvedFromRef: p.resolvedFromRef,
    name: p.name, version: p.version, depends: p.depends, arch: p.arch,
    fileCount: p.fileCount, bytes: p.bytes, treeSha256: p.treeSha256,
  })),
  browserMeasurement: {
    origin: browser.origin, executablePath: browser.executablePath, browser: browser.browser,
    fetchCount: browser.resolution?.fetchLogCount, resolutionMs: browser.resolution?.ms,
    order: browser.resolution?.order,
    libraries: browser.resolution?.libraries?.map((l) => ({
      sha: l.sha, fileCount: l.fileCount, bytes: l.bytes, treeSha256: l.treeSha256,
      treeSha256Recomputed: l.treeSha256, match: l.treeSha256 === l.treeSha256Expected,
    })),
    corsConsoleEvidence: browser.corsConsoleEvidence,
    failureCase: browser.failureCase,
  },
  tierOrder: contract.tierOrder,
  combinedOrder: contract.combinedOrder,
  mainReadOnlySha256: contract.readOnlySha256,
  limitations: [
    'No in-page compile/L2 evidence; verified=false and ready=false unchanged.',
    'Archive endpoints are CORS-blocked; only per-file raw source is used.',
    'Unauthenticated GitHub API rate limit 60/hour applies to authoring only.',
    'ZIP tier is owned by another lane; unavailable resolver is a named error.',
    'No runtime server: the Playwright server is a static test-file server only.',
  ],
  reports: {
    node: 'packs/github-tier-node-report.json',
    browser: 'packs/github-tier-browser-report.json',
    contract: 'packs/github-tier-contract-report.json',
    authoring: 'packs/github-authoring-report.json',
    doc: 'docs/github-tier.md',
  },
};
fs.writeFileSync(path.join(HERE, 'github-tier-report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`${report.verdict}: node ${report.passed.node}/${report.cases.node}, browser ${report.passed.browser}/${report.cases.browser}, contract ${report.passed.contract}/${report.cases.contract}`);
process.exit(report.verdict === 'pass' ? 0 : 1);
