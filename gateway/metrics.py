"""Prometheus metrics for the AgentShield gateway (Spec 0018).

Kept in its own module so the middleware and the /metrics route share one
registry instance. Labels are bounded: method, path template, status code.
No tenant ids or request ids, to avoid cardinality explosions.
"""

from prometheus_client import Counter, Histogram, generate_latest, CONTENT_TYPE_LATEST

REQUEST_COUNT = Counter(
    "agentshield_http_requests_total",
    "Total HTTP requests handled by the gateway.",
    ["method", "path", "status_code"],
)

REQUEST_LATENCY = Histogram(
    "agentshield_http_request_duration_seconds",
    "HTTP request latency in seconds.",
    ["method", "path"],
    buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0),
)


def record_request(method: str, path: str, status_code: int, latency_seconds: float) -> None:
    REQUEST_COUNT.labels(method=method, path=path, status_code=str(status_code)).inc()
    REQUEST_LATENCY.labels(method=method, path=path).observe(latency_seconds)


def render_metrics() -> tuple[bytes, str]:
    return generate_latest(), CONTENT_TYPE_LATEST
