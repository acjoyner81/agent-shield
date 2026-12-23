const test = require('node:test');
const assert = require('node:assert/strict');

const {
  onExecutePostLogin,
  _internals,
} = require('./add-tenant-claims.js');

function user(overrides = {}) {
  return {
    sub: 'auth0|abc123',
    email: 'ada@example.com',
    email_verified: true,
    app_metadata: {},
    ...overrides,
  };
}

function mockApi() {
  const id = {};
  const access = {};
  return {
    id,
    access,
    api: {
      idToken: { setCustomClaim: (name, value) => (id[name] = value) },
      accessToken: { setCustomClaim: (name, value) => (access[name] = value) },
    },
  };
}

test('deriveTenantId is stable and matches the gateway format', () => {
  const first = _internals.deriveTenantId('auth0|abc123');
  const second = _internals.deriveTenantId('auth0|abc123');

  assert.equal(first, second);
  assert.match(first, /^tenant_[0-9a-f]{16}$/);
  assert.notEqual(first, _internals.deriveTenantId('auth0|other'));
});

test('a verified user with no stored tenant gets a derived id', () => {
  const tenantId = _internals.resolveTenantId({
    user: user(),
  });

  assert.equal(tenantId, _internals.deriveTenantId('auth0|abc123'));
});

test('a stored tenant always wins over the derived id', () => {
  const tenantId = _internals.resolveTenantId({
    user: user({ app_metadata: { tenant_id: 'tenant_alpha' } }),
  });

  assert.equal(tenantId, 'tenant_alpha');
});

test('an unverified user with no tenant is refused with the verification message', () => {
  assert.throws(
    () => _internals.resolveTenantId({ user: user({ email_verified: false }) }),
    { message: _internals.VERIFICATION_MESSAGE },
  );
});

test('an unverified user who already has a tenant still signs in', () => {
  const tenantId = _internals.resolveTenantId({
    user: user({
      email_verified: false,
      app_metadata: { tenant_id: 'tenant_alpha' },
    }),
  });

  assert.equal(tenantId, 'tenant_alpha');
});

test('a non string stored tenant is refused rather than stringified', () => {
  assert.throws(
    () =>
      _internals.resolveTenantId({
        user: user({ app_metadata: { tenant_id: 42 } }),
      }),
    /app_metadata.tenant_id must be a non-empty string/,
  );
});

test('missing permissions default to the member scopes, never admin', () => {
  const permissions = _internals.resolvePermissions({});

  assert.deepEqual(permissions, [
    'tools:execute',
    'logs:read',
    'keys:write',
  ]);
  assert.equal(permissions.includes('telemetry:admin'), false);
});

test('a stored empty permissions array is honored', () => {
  assert.deepEqual(_internals.resolvePermissions({ permissions: [] }), []);
});

test('a stored admin scope is honored because an operator assigned it', () => {
  assert.deepEqual(
    _internals.resolvePermissions({ permissions: ['telemetry:admin'] }),
    ['telemetry:admin'],
  );
});

test('a non array permissions value is refused', () => {
  assert.throws(
    () => _internals.resolvePermissions({ permissions: 'tools:execute' }),
    /must be an array of strings/,
  );
});

test('workspace name comes from the email local part', () => {
  assert.equal(
    _internals.resolveWorkspaceName({ user: user() }),
    'ada',
  );
});

test('a stored workspace name overrides the email local part', () => {
  assert.equal(
    _internals.resolveWorkspaceName({
      user: user({ app_metadata: { workspace_name: 'Acme Support' } }),
    }),
    'Acme Support',
  );
});

test('workspace falls back to My workspace when email is absent', () => {
  assert.equal(
    _internals.resolveWorkspaceName({
      user: user({ email: undefined }),
    }),
    'My workspace',
  );
});

test('the handler stamps all three claims on both tokens', async () => {
  const { api, id, access } = mockApi();

  await onExecutePostLogin({ user: user() }, api);

  for (const claims of [id, access]) {
    assert.equal(claims[_internals.TENANT_CLAIM], 'tenant_ef0e3f35fd0c280f');
    assert.deepEqual(claims[_internals.PERMISSIONS_CLAIM], [
      'tools:execute',
      'logs:read',
      'keys:write',
    ]);
    assert.equal(claims[_internals.WORKSPACE_CLAIM], 'ada');
  }
});
