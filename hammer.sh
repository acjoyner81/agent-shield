#!/bin/sh
# hammer.sh — partitioned load generator for the AgentShield gateway.
#
#   hammer.sh [TOTAL_REQUESTS] [PARTITIONS]
#
# Defaults: 60 requests across 5 partitions (12 each), against
# http://localhost:8000/v1/chat/completions as the dev stand-in tenant.
# Requires the gateway running with DEV_MODE=true (+ APP_ENV=development),
# e.g. via docker compose. Override with env vars, see below.
#
# WHY PARTITION (the interview patterns this tool demonstrates)
# ---------------------------------------------------------------------------
# 1. Partitions cap concurrency. Like Kafka partitions cap the number of
#    active consumers (and Spark partitions cap parallel tasks), each hammer
#    partition is one closed-loop worker: it only sends its next request
#    after the previous response returns. In-flight requests therefore never
#    exceed PARTITIONS — the partition count IS the bulkhead/semaphore size,
#    so the generator applies backpressure to itself instead of melting the
#    gateway with an unbounded burst.
# 2. No partition skew. TOTAL is split as evenly as possible (the remainder
#    goes to the first partitions), so no single worker becomes a straggler
#    that dominates wall-clock time — skewed partitions are the #1 cause of
#    slow partitioned jobs.
# 3. Throughput partitions by TENANT, not by client header. The gateway's
#    token bucket is keyed rate_limit:{tenant_id} in Redis (60 rpm for
#    tenant_alpha), and it deliberately ignores caller-supplied headers for
#    identity (spec 0012 AC-3). So hammering one tenant from 50 partitions
#    still hits the same 60-token bucket and 429s; sustained throughput only
#    scales when partitions are spread across tenants/credentials. Pass
#    TOKENS="tokenA,tokenB,..." and partition i uses TOKENS[i mod N] to
#    demonstrate exactly that.
# 4. Unique prompts per request. The gateway has a semantic cache keyed by
#    tenant:model:prompt; identical prompts would hit the cache and distort
#    latency/cost. Every request here gets a run+partition+sequence-unique
#    prompt, so each one exercises the real path.
# 5. Optional stagger = ramp-up. STAGGER_SECONDS launches partition i at
#    i*STAGGER_SECONDS, modelling a ramped rollout instead of a thundering
#    herd hitting a cold bucket at t=0.
#
# Env knobs
#   URL          default http://localhost:8000/v1/chat/completions
#   TOKEN        default dev-mock-token (single credential for all partitions)
#   TOKENS       comma-separated credentials, round-robin across partitions
#   MODEL        optional model field; unset uses the tenant default model
#   TIMEOUT      per-request curl timeout in seconds (default 10)
#   STAGGER_SECONDS  delay between partition launches (default 0)
#   RUN_ID       label stamped into prompts/X-Client (default: timestamp-pid)
#
# Output: one row per partition (sent, 200, 429, 402, other, avg latency),
# then totals, wall time, and achieved throughput (sent/sec, allowed/sec).
# Exit code is non-zero if any partition failed to produce a result.

set -u

TOTAL="${1:-60}"
PARTITIONS="${2:-5}"
URL="${URL:-http://localhost:8000/v1/chat/completions}"
TIMEOUT="${TIMEOUT:-10}"
STAGGER_SECONDS="${STAGGER_SECONDS:-0}"
RUN_ID="${RUN_ID:-$(date +%s)-$$}"

case "$TOTAL" in (*[!0-9]*|'') echo "TOTAL_REQUESTS must be a positive integer: $TOTAL" >&2; exit 2;; esac
case "$PARTITIONS" in (*[!0-9]*|'') echo "PARTITIONS must be a positive integer: $PARTITIONS" >&2; exit 2;; esac
[ "$TOTAL" -ge 1 ] && [ "$PARTITIONS" -ge 1 ] || { echo "TOTAL and PARTITIONS must be >= 1" >&2; exit 2; }
[ "$PARTITIONS" -le "$TOTAL" ] || PARTITIONS="$TOTAL"

# Credential partitioning: TOKENS (comma-separated) round-robin across
# partitions; falls back to the single TOKEN for every partition.
token_for_partition() {
  _p="$1"
  if [ -n "${TOKENS:-}" ]; then
    printf '%s' "$TOKENS" | awk -F, -v p="$_p" '{ print $((p - 1) % NF + 1) }'
  else
    printf '%s' "${TOKEN:-dev-mock-token}"
  fi
}

WORKDIR=$(mktemp -d "${TMPDIR:-/tmp}/hammer.XXXXXX") || exit 1
trap 'kill $(jobs -p) 2>/dev/null; rm -rf "$WORKDIR"' INT TERM EXIT

# Closed-loop worker for one partition: sends $2 requests sequentially,
# classifies each response, accumulates latency, writes one summary line:
#   partition sent ok429... -> p sent allowed denied(429) quota(402) other lat_sum
run_partition() {
  _p="$1"; _n="$2"; _token="$3"
  _allowed=0; _denied=0; _quota=0; _other=0; _lat=0; _i=0
  while [ "$_i" -lt "$_n" ]; do
    _i=$((_i + 1))
    _prompt="load test run ${RUN_ID} partition ${_p} request ${_i}"
    if [ -n "${MODEL:-}" ]; then
      _body="{\"prompt\":\"${_prompt}\",\"model\":\"${MODEL}\",\"temperature\":0.7}"
    else
      _body="{\"prompt\":\"${_prompt}\",\"temperature\":0.7}"
    fi
    _result=$(curl -s -o /dev/null -w '%{http_code} %{time_total}' \
      --max-time "$TIMEOUT" \
      -H "Authorization: Bearer ${_token}" \
      -H "Content-Type: application/json" \
      -H "X-Client: hammer-${RUN_ID}-p${_p}" \
      --data "$_body" "$URL" 2>/dev/null) || _result="000 0"
    _code=$(printf '%s' "$_result" | awk '{print $1}')
    _secs=$(printf '%s' "$_result" | awk '{print $2}')
    case "$_code" in
      200) _allowed=$((_allowed + 1)) ;;
      429) _denied=$((_denied + 1)) ;;
      402) _quota=$((_quota + 1)) ;;
      *)   _other=$((_other + 1)) ;;
    esac
    _lat=$(awk -v a="$_lat" -v b="${_secs:-0}" 'BEGIN { printf "%.6f", a + b }')
    # failures (000 = curl could not connect / timed out) land in "other"
  done
  printf '%s %s %s %s %s %s %s\n' "$_p" "$_n" "$_allowed" "$_denied" "$_quota" "$_other" "$_lat" > "$WORKDIR/p${_p}.txt"
}

echo "hammer: total=${TOTAL} partitions=${PARTITIONS} url=${URL} run=${RUN_ID}"
[ -n "${TOKENS:-}" ] && echo "hammer: tenant partitioning ON (${TOKENS} round-robin; header-only partitioning does not bypass the per-tenant bucket)"
echo "hammer: in-flight cap = ${PARTITIONS} (closed-loop workers); stagger=${STAGGER_SECONDS}s"

_start=$(date +%s)
_p=1
while [ "$_p" -le "$PARTITIONS" ]; do
  # Even split, remainder to the first partitions: no skew, no straggler.
  _n=$(( TOTAL / PARTITIONS ))
  [ $((_p - 1)) -lt $(( TOTAL % PARTITIONS )) ] && _n=$((_n + 1))
  _tok=$(token_for_partition "$_p")
  (
    [ "$STAGGER_SECONDS" != "0" ] && sleep $(( (_p - 1) * STAGGER_SECONDS ))
    run_partition "$_p" "$_n" "$_tok"
  ) &
  _p=$((_p + 1))
done
wait
_elapsed=$(( $(date +%s) - _start ))
[ "$_elapsed" -ge 1 ] || _elapsed=1

echo "partition sent  ok(200) denied(429) quota(402) other  avg_ms"
# Per-partition rows, in partition order:
for f in $(ls "$WORKDIR"/p*.txt 2>/dev/null | sort -t p -k 2 -n); do
  awk '{ avg = ($2 > 0) ? ($7 / $2 * 1000) : 0; printf "p%-9s %-5s %-7s %-12s %-10s %-6s %.1f\n", $1, $2, $3, $4, $5, $6, avg }' "$f"
done
awk -v elapsed="$_elapsed" '
  { sent+=$2; ok+=$3; denied+=$4; quota+=$5; other+=$6; lat+=$7 }
  END {
    printf "TOTAL sent=%d ok=%d denied429=%d quota402=%d other=%d avg_ms=%.1f wall=%ds throughput=%.1f req/s (%.1f ok/s)\n",
      sent, ok, denied, quota, other, (sent ? lat / sent * 1000 : 0), elapsed, sent / elapsed, ok / elapsed
  }' "$WORKDIR"/p*.txt

_missing=0
_p=1
while [ "$_p" -le "$PARTITIONS" ]; do [ -f "$WORKDIR/p${_p}.txt" ] || _missing=$((_missing + 1)); _p=$((_p + 1)); done
trap - INT TERM EXIT
rm -rf "$WORKDIR"
[ "$_missing" -eq 0 ] || { echo "hammer: ${_missing} partition(s) produced no result" >&2; exit 1; }
