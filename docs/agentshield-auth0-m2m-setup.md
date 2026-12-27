# AgentShield — Auth0 M2M setup (to close AC-6 / G-AC-2)

App: **Agent Shield Gateway API (Test Application)** — `CLDpUnxsNiOzEzuO0KbXEku3xM7nlDzk`
Tenant: `dev-zymaiayb0afkpn7n.us.auth0.com` · API audience: `https://api.agentshield.local`

---

## 1. Application Metadata

Dashboard → Applications → this app → Settings → scroll to **Metadata** → add these two rows → **Save Changes**.

Use the JSON file `agentshield-m2m-metadata.json` (same folder) as the source of truth.

| Key | Value |
| --- | --- |
| `tenant_id` | `tenant_alpha` |
| `permissions` | `["tools:execute","keys:write","billing:admin","telemetry:admin"]` |

Values are stored as **strings**. The Action in step 2 accepts a JSON-array string for `permissions`.

---

## 2. Client Credentials Exchange Action

Actions → Library → **Build Custom**.
- Name: `agentshield-m2m-tenant-claims`
- Trigger: **Machine To Machine → Client Credentials Exchange**
- Runtime: **Node 18**

Paste this, then **Deploy**:

```js
const NS = 'https://api.agentshield.local';

exports.onExecuteCredentialsExchange = async (event, api) => {
  const md = (event.client && event.client.client_metadata) || {};

  const tenantId = md.tenant_id;
  if (!tenantId || typeof tenantId !== 'string') {
    throw new Error(`AgentShield: client "${event.client.client_id}" has no client_metadata.tenant_id; no token the gateway accepts can be issued.`);
  }

  let perms = md.permissions;
  if (typeof perms === 'string') {
    try { perms = JSON.parse(perms); } catch { perms = []; }
  }
  if (perms === undefined || perms === null) perms = [];
  if (!Array.isArray(perms) || perms.some((p) => typeof p !== 'string')) {
    throw new Error('AgentShield: client_metadata.permissions must be a JSON array of strings');
  }

  api.accessToken.setCustomClaim('https://api.agentshield.local/tenant_id', tenantId);
  api.accessToken.setCustomClaim('https://api.agentshield.local/permissions', perms);
};
```

Bind it: Actions → **Triggers** → **Machine To Machine** → **Client Credentials Exchange** → **Add Action → Custom** → `agentshield-m2m-tenant-claims` → **Apply**.

---

## 3. Mint the token

```bash
curl -s -X POST https://dev-zymaiayb0afkpn7n.us.auth0.com/oauth/token \
  -H 'content-type: application/json' \
  -d '{"grant_type":"client_credentials","client_id":"CLDpUnxsNiOzEzuO0KbXEku3xM7nlDzk","client_secret":"<paste-secret>","audience":"https://api.agentshield.local"}'
```

Paste the JSON response (or just the `access_token`) back into the chat.

---

## Notes

- The API audience is already authorized for this app (the edge accepted the token earlier and 403'd at Python on the missing tenant claim, not 401), so no API scopes are needed to close AC-6.
- To confirm it worked without the chat: decode the access token and check for the namespaced claims:

  ```
  echo "<access_token>" | cut -d. -f2 | tr '_-' '/+' | base64 -d 2>/dev/null | jq '."https://api.agentshield.local/tenant_id", ."https://api.agentshield.local/permissions"'
  ```

  Expected: `"tenant_alpha"` and the permissions array.
