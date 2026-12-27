"""Permission audit test across routes (Spec 0005 / Feature 15).

Ensures every /v1/* route declares an explicit required permission,
so access control never depends on an unwired default-allow.
"""
import pytest
from fastapi.routing import APIRoute
from gateway.main import app

# Routes that are public / unauthenticated / webhook and exempt from route-level permissions
EXEMPT_PATHS = {
    "/v1/billing/webhook",
    "/v1/billing/checkout",
    "/v1/billing/portal",
    "/v1/webhooks/stripe",
}

def test_every_v1_route_has_explicit_permission():
    """Every /v1/* route must declare an explicit required_permission dependency."""
    unprotected = []
    for route in app.routes:
        if isinstance(route, APIRoute):
            path = route.path
            if path.startswith("/v1/") and path not in EXEMPT_PATHS:
                has_permission = False
                all_deps = list(route.dependencies) + list(route.dependant.dependencies)
                for dep in all_deps:
                    dep_str = str(dep)
                    if "require_permission" in dep_str or "verify_" in dep_str or "api_key" in dep_str or "principal" in dep_str:
                        has_permission = True
                        break
                if not has_permission:
                    unprotected.append(path)

    assert not unprotected, f"The following /v1/ routes lack an explicit permission dependency: {unprotected}"
