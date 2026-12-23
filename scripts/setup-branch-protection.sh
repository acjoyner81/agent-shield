#!/usr/bin/env bash
# Applies the main-branch rules documented in CONTRIBUTING.md.
#
# Requires a gh login with admin rights on the repo:
#   gh auth login
#   ./scripts/setup-branch-protection.sh
#
# Override with REPO=owner/name BRANCH=main if needed.

set -euo pipefail

REPO="${REPO:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}"
BRANCH="${BRANCH:-main}"

echo "Protecting ${REPO}:${BRANCH} ..."

gh api -X PUT "repos/${REPO}/branches/${BRANCH}/protection" \
  -H "Accept: application/vnd.github+json" \
  --input - <<'JSON'
{
  "required_status_checks": {
    "strict": true,
    "contexts": [
      "Python tests (pytest)",
      "Python lint (ruff)",
      "Python security scan (bandit)",
      "Java build (gateway-java)",
      "Java build (mcp-server)",
      "Portal frontend build",
      "Frontend type check (tsc)",
      "CSS lint (stylelint)",
      "Custom lint",
      "Kubernetes manifests (dev)",
      "Dependency review"
    ]
  },
  "enforce_admins": false,
  "required_pull_request_reviews": {
    "required_approving_review_count": 1,
    "dismiss_stale_reviews": true,
    "require_code_owner_reviews": false,
    "require_last_push_approval": false
  },
  "restrictions": null,
  "required_linear_history": true,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": true
}
JSON

echo "Done. Current protection:"
gh api "repos/${REPO}/branches/${BRANCH}/protection" --jq '{
  required_checks: (.required_status_checks.contexts // []),
  reviews: .required_pull_request_reviews.required_approving_review_count,
  strict: .required_status_checks.strict,
  linear_history: .required_linear_history.enabled,
  conversation_resolution: .required_conversation_resolution.enabled
}'
