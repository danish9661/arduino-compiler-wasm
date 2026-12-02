# Adversarial UI correctness results

Generated 2026-11-29T08:46:44.756Z · target http://127.0.0.1:8791/ · evidence `evidence.json`.

Compile artifacts only; no engine run, no L2, no ready claim.

| Case | Status | Checks |
|---|---|---|
| stale-artifact | PASS | 7/7 |
| cache-poison | PASS | 3/3 |
| bad-lib-selection | PASS | 3/3 |
| zip-mismatch | PASS | 3/3 |
| zip-mismatch-after-prior-artifact | FAIL | 3/5 |
| fqbn-switch | PASS | 4/4 |

Totals: **5/6 cases passed, 1 failed**; 23/25 checks passed.

Findings: F1 (Named ZIP refusal hides the artifact panel but leaves stale artifact state).

Console errors: 0; page errors: 0.
