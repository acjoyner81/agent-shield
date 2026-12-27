exports.onExecuteCredentialsExchange = async (event, api) => {
  const md = (event.client && event.client.metadata) || {};
  const tenantId = md.tenant_id || 'tenant_alpha';
  api.accessToken.setCustomClaim('https://api.agentshield.local/tenant_id', tenantId);
  api.accessToken.setCustomClaim('https://api.agentshield.local/permissions', ['tools:execute', 'keys:write', 'billing:admin', 'telemetry:admin']);
};
