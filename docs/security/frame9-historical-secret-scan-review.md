# FRAME.9 historical secret-scan review

**Review date:** 2026-12-02  
**Repository:** `antonioportfelli-boop/FRAME.9`  
**Status:** OWNER REVIEW REQUIRED — TWO FINDINGS UNCLASSIFIED

## Scope and evidence

The historical Gitleaks issue reported for the default branch identifies commit:

`b8a594ea514ff44cadb5342986c68b1eac6e22ed`

The available prior scan summary reports **two findings** associated with that commit. The redacted evidence available to this review does not expose the detector/rule ID, file path, line or offset, finding fingerprint, or secret value. A direct GitHub commit API lookup for this SHA returned HTTP 422 (`No commit found for SHA`) through the currently connected repository API. This review therefore cannot inspect the historical commit or independently reproduce those two findings.

The current PR #71 Gitleaks job (run `46764346613`, job `143060927983`) completed successfully. Its workflow installs checksum-pinned Gitleaks v8.28.0 and scans only the commits introduced by the pull request using the base-to-head range. This successful PR-range scan is evidence about the introduced commits only; it does **not** classify, clear, suppress, or replace review of the two historical default-branch findings.

## Finding disposition

| Finding | Reported commit | Classification | Evidence-backed disposition |
|---|---|---|---|
| Historical finding 1 | `b8a594ea514ff44cadb5342986c68b1eac6e22ed` | **UNCLASSIFIED** | Insufficient redacted metadata to identify the rule, path, or credential type |
| Historical finding 2 | `b8a594ea514ff44cadb5342986c68b1eac6e22ed` | **UNCLASSIFIED** | Insufficient redacted metadata to identify the rule, path, or credential type |

Neither finding is classified as a false positive, a confirmed live credential, or a remediated exposure. Those conclusions require evidence not available in this review.

## Required owner/security-maintainer action

1. Retrieve the original historical Gitleaks run and its redacted finding metadata from the authorized GitHub Actions/security context. Do not copy secret values into this report, a pull-request comment, or ordinary chat.
2. For each finding, record only the detector/rule, repository path, line or offset where safe, commit context, and a non-reversible finding identifier. Keep any raw evidence in the access-controlled security workflow.
3. Determine whether the finding is a credential, whether it was valid or exposed, and which system/account owner is responsible. The credential owner—not this review—must decide and execute any required revocation or rotation under the applicable incident procedure.
4. Record the owner's evidence-backed classification and remediation/exception rationale. Keep unresolved findings visible and blocking for merge review.

## Controls and actions not taken

- No secret values were retrieved or recorded in this report.
- No historical finding was allowlisted, suppressed, or declared a false positive.
- No credential was rotated, revoked, or otherwise changed.
- No Git history was rewritten.
- No default branch was modified and no pull request was merged.

**Merge gate:** Keep PR #71 in draft until an authorized owner/security maintainer has reviewed and dispositioned both historical findings with evidence. A passing scan of the PR-introduced commit range is not sufficient to satisfy this gate.
