/**
 * Post-Login Action: stamp tenant, workspace, and permission claims.
 *
 * WHY THIS EXISTS
 *
 * `gateway/auth.py` requires the namespaced claim
 * `https://api.agentshield.local/tenant_id` and answers 403
 * "Token missing mandatory tenant identification claim" without it. A plain
 * Auth0 login issues no such claim, so an authenticated portal session cannot
 * make a single successful API call. The symptom is not an auth failure: it is
 * a valid session that 403s every route, which Spec 0013 correctly refuses to
 * treat as an expired session. Users see "Permission denied" forever with no way
 * to sign in again and fix it.
 *
 * SELF SERVE SIGNUP (Spec 0016)
 *
 * A user with no stored `app_metadata.tenant_id` gets a stable id derived from
 * their Auth0 `sub`. The same user always derives the same id, so the gateway
 * can create the tenant record on the first authenticated request without an
 * extra write during login. Stored metadata still wins: an operator can pin a
 * tenant or a permission set, and this Action never replaces it.
 *
 * An unverified user who has no stored tenant is refused with the message
 * "Verify your email to finish setting up your workspace." Refusing only the
 * user who would be provisioned keeps an existing customer working if they
 * later change an email address.
 *
 * WHICH TOKEN MATTERS
 *
 * Both, and the access token is the load-bearing one. `verify_token_credentials`
 * validates the `Authorization: Bearer` credential, i.e. the ACCESS token, and
 * reads all three claims from it. The ID token is set as well so the portal can
 * read the workspace name without a round trip and label its UI.
 *
 * WHY `permissions` MUST BE NAMESPACED
 *
 * This was originally `api.accessToken.setCustomClaim('permissions', ...)`, and
 * that line silently did nothing. `permissions` is reserved: Auth0's own RBAC
 * owns it. Auth0's documented behaviour on a claim collision is that the login
 * transaction does not fail and the custom claim is simply not added to the
 * token. There is no error, no failed login, and nothing in the dashboard to
 * show for it.
 *
 * The result was that RBAC was not enforcing for real users. The gateway read
 * the claim, Auth0 never issued it, every permission-gated route returned 403,
 * and `keys:write` and `tools:execute` were closed to every human. The API key
 * path was unaffected because those permissions come from the key store, which
 * is why the failure looked inconsistent: machine keys worked and interactive
 * logins did not.
 *
 * The rule is that a custom claim on an ACCESS token must be namespaced, i.e.
 * carry a URI scheme. Naming it `https://api.agentshield.local/permissions`
 * makes it an opaque string to Auth0's serializer, so it is inserted as given.
 *
 * The gateway reads these exact namespaced names. Change one, change the other.
 *
 * FAILURE POLICY
 *
 * A stored `tenant_id` that is not a non-empty string still fails the login
 * transaction, because it is an operator error that no token can paper over.
 *
 * A missing permissions list is NOT fatal. A new user gets the member scopes
 * (`tools:execute`, `logs:read`, `keys:write`) so the product works on day one,
 * and never an admin scope. An explicitly stored empty array is honored as the
 * operator's choice. The gateway distinguishes an absent claim from an empty
 * one and says which it was.
 *
 * Neither tenant nor permission values are derived from anything a client can
 * influence. Stored values come from `event.user.app_metadata`, which is only
 * writable through the Management API or the dashboard. The derived tenant id
 * comes from the immutable Auth0 `sub`.
 */

const crypto = require('crypto');

const CLAIM_NAMESPACE = 'https://api.agentshield.local';
const TENANT_CLAIM = `${CLAIM_NAMESPACE}/tenant_id`;
const PERMISSIONS_CLAIM = `${CLAIM_NAMESPACE}/permissions`;
const WORKSPACE_CLAIM = `${CLAIM_NAMESPACE}/workspace_name`;

const TENANT_ID_PREFIX = 'tenant_';
const TENANT_ID_HEX_LENGTH = 16;
const DEFAULT_WORKSPACE = 'My workspace';
const MEMBER_PERMISSIONS = ['tools:execute', 'logs:read', 'keys:write'];
const VERIFICATION_MESSAGE =
  'Verify your email to finish setting up your workspace.';

function storedTenantId(metadata) {
  const value = metadata.tenant_id;
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string') {
    throw new Error(
      'AgentShield: app_metadata.tenant_id must be a non-empty string. ' +
        'The gateway keys every record by that value.',
    );
  }
  return value;
}

function deriveTenantId(sub) {
  const digest = crypto.createHash('sha256').update(String(sub)).digest('hex');
  return `${TENANT_ID_PREFIX}${digest.slice(0, TENANT_ID_HEX_LENGTH)}`;
}

function resolveTenantId(event) {
  const metadata = event.user.app_metadata || {};
  const stored = storedTenantId(metadata);
  if (stored) {
    return stored;
  }
  if (!event.user.email_verified) {
    throw new Error(VERIFICATION_MESSAGE);
  }
  return deriveTenantId(event.user.sub);
}

function resolveWorkspaceName(event) {
  const metadata = event.user.app_metadata || {};
  const stored = metadata.workspace_name;
  if (typeof stored === 'string' && stored.trim()) {
    return stored.trim();
  }
  const email = typeof event.user.email === 'string' ? event.user.email : '';
  const localPart = email.includes('@') ? email.split('@')[0] : email;
  return localPart.trim() || DEFAULT_WORKSPACE;
}

function resolvePermissions(metadata) {
  const stored = metadata.permissions;
  if (stored === undefined || stored === null) {
    return [...MEMBER_PERMISSIONS];
  }
  if (!Array.isArray(stored) || stored.some((p) => typeof p !== 'string')) {
    throw new Error(
      'AgentShield: app_metadata.permissions must be an array of strings ' +
        `(got ${typeof stored}). The gateway compares membership directly.`,
    );
  }
  return stored;
}

function stampClaims(api, tenantId, workspaceName, permissions) {
  for (const token of [api.idToken, api.accessToken]) {
    token.setCustomClaim(TENANT_CLAIM, tenantId);
    token.setCustomClaim(PERMISSIONS_CLAIM, permissions);
    token.setCustomClaim(WORKSPACE_CLAIM, workspaceName);
  }
}

exports.onExecutePostLogin = async (event, api) => {
  const metadata = event.user.app_metadata || {};
  const tenantId = resolveTenantId(event);
  const workspaceName = resolveWorkspaceName(event);
  const permissions = resolvePermissions(metadata);

  stampClaims(api, tenantId, workspaceName, permissions);
};

// Pure helpers, exported for the Node test. Auth0 only invokes the named
// trigger export above; the extra object is inert at runtime.
exports._internals = {
  TENANT_CLAIM,
  PERMISSIONS_CLAIM,
  WORKSPACE_CLAIM,
  MEMBER_PERMISSIONS,
  VERIFICATION_MESSAGE,
  deriveTenantId,
  resolveTenantId,
  resolveWorkspaceName,
  resolvePermissions,
  stampClaims,
};
