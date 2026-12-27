# 0020. Persistent storage for stateful services on OpenShift

**Date**: 2026-11-03
**Status**: Proposed

## Summary

This decision puts every stateful part of AgentShield on durable storage in OpenShift. Redis, Splunk, and Tripwire each get persistent volume claims, and the Splunk collector certificate authority moves into a Kubernetes Secret instead of a shared writable volume. The result is that a pod restart, reschedule, or redeploy no longer loses tenant records, API keys, telemetry indexes, or the Tripwire baseline. Local Docker data is not migrated; the cluster starts clean and rebuilds what it needs.

## Context

The local Docker Compose stack keeps data in named volumes: `redis-data`, `splunk-etc`, `splunk-var`, `splunk-ca`, `tripwire-data`, and `tripwire-keys`. Those volumes grew to about 27G on one laptop, and they are the reason the local stack cannot simply be lifted onto a cluster without a storage design.

The current OpenShift manifests in `deploy/kubernetes/base/` only partly match that reality. Redis and Splunk have `volumeClaimTemplates`, but Tripwire has no volumes at all, the Splunk collector certificate authority has no way to reach the gateway and the aggregator, and the telemetry aggregator is not deployed. The Splunk image also relies on a bind mounted wrapper and saved search app that do not exist in a stock image. A pod restart on the cluster would therefore lose Tripwire keys, break the collector TLS trust, and lose the Saved Searches app.

The user asked for the data to live on the OpenShift cluster. The forces are: keep Redis as the tenant and key registry, keep Splunk indexes and configuration across restarts, keep the Tripwire baseline meaningful, do not hand a signing key to every pod, and keep the manifests usable by a small team without a storage specialist. The cluster is an existing shared OpenShift instance, and its default storage class is the only portable assumption this spec makes.

This spec refines Spec 0017 AC-3. It does not change application code, tenant isolation, or any public API.

## Requirements

**User stories**:

- As an operator, I want Redis, Splunk, and Tripwire data to survive pod restarts and reschedules so that a deployment never silently loses tenant state, indexes, or the file integrity baseline.
- As an operator, I want the Splunk collector certificate authority shared safely so that the gateway and aggregator trust the collector without a signing key being readable in three places.
- As an operator, I want the storage to use the cluster default class so that the same manifests work in the dev and production namespaces without edits.
- As an operator, I want storage usage alerts so that a full volume is caught before writes fail.

**Acceptance criteria** (the contract, each criterion is IDed and independently checkable):

- **AC-1**: Redis runs as a StatefulSet with a 5Gi ReadWriteOnce claim mounted at `/data`, starts with append only mode and an every second fsync, and a pod restart preserves tenant records and API keys.
- **AC-2**: Splunk runs as a StatefulSet with a 5Gi claim at `/opt/splunk/etc` and a 20Gi claim at `/opt/splunk/var`, and a pod restart preserves configuration, the collector certificate, the Saved Searches app, and indexed events.
- **AC-3**: The Splunk collector CA lives in a Kubernetes Secret. Splunk reads the encrypted CA key to sign its collector certificate, the gateway and telemetry aggregator mount only `ca.crt`, and no writable shared volume carries the key.
- **AC-4**: Tripwire runs as a StatefulSet with a fixed hostname `agentshield-fim`, a 1Gi claim at `/var/lib/tripwire`, a 1Gi claim at `/etc/tripwire`, and the monitored source tree baked into its image, so a restart preserves keys and baseline and a pod recreate does not rename them.
- **AC-5**: Every claim omits `storageClassName`, so the cluster default provisions it, and an overlay can set a class without editing the base.
- **AC-6**: Every StatefulSet sets `persistentVolumeClaimRetentionPolicy` to `Retain`, so deleting or scaling down the workload keeps its claims.
- **AC-7**: Every stateful pod runs under the restricted security context constraint with an `fsGroup` and group writable images, and requires no `anyuid` grant.
- **AC-8**: A Prometheus rule alerts when any AgentShield PVC is above 80 percent used.
- **AC-9**: The stack still applies with one `oc apply -k deploy/kubernetes/overlays/prod` command and reaches Ready with storage enabled.
- **AC-10**: The cluster starts with empty volumes: Splunk has no local history, Redis reseeds `tenant_alpha`, and Tripwire rebuilds its baseline on first start.

## Options considered

### Option 1: Secret for the CA, StatefulSets for state, images carry the content

Store the collector CA in a Secret, run Redis, Splunk, and Tripwire as StatefulSets with claim templates, and bake the Splunk wrapper, saved search app, and Tripwire source into their images.

**Pros**:
- One CA key, held in one Secret, and only the public certificate reaches consumers.
- Stable pod identities and claim templates match how Kubernetes expects stateful data to work.
- No dependence on a shared file system or a cross node writable volume.

**Cons**:
- The CA Secret must be created once before the first deploy.
- Three custom images to build and maintain.
- Splunk and Tripwire must be adapted to run as a non root, arbitrary UID.

### Option 2: Shared ReadWriteMany volume for the CA

Keep the wrapper's current behaviour and put `splunk-ca` on a ReadWriteMany claim that Splunk writes and the other services read.

**Pros**:
- Smallest change to the Splunk entrypoint.
- No manual Secret step.

**Cons**:
- Requires an RWX storage class such as CephFS, which not every cluster has.
- A writable volume shared by three workloads is a larger blast radius than a read only Secret.
- A single writer with multiple readers adds scheduling and permission failure modes.

### Option 3: Sidecar publishes the CA to a Secret

Let the Splunk wrapper generate the CA on its etc volume, and run a sidecar with API access that copies `ca.crt` into a Secret for consumers.

**Pros**:
- No manual CA creation.
- Keeps the current wrapper logic.

**Cons**:
- Adds cluster RBAC and a sidecar to the Splunk pod.
- The publish step can fail silently while the collector still starts.
- More moving parts than generating the CA once.

### Option 4: Keep the current partial manifests

Only keep the existing Redis and Splunk claim templates and defer the rest.

**Pros**:
- Least work now.

**Cons**:
- Tripwire loses its keys and baseline on every restart.
- The collector TLS trust has no distribution path, so telemetry shipping breaks.
- The storage criterion in Spec 0017 stays half true.

## Decision

**Chosen option**: Option 1: Secret for the CA, StatefulSets for state, images carry the content.

Use the cluster default storage class, claim templates on each StatefulSet, and a `Retain` policy. Generate the Splunk collector CA once, store `ca.crt` and `ca.key` in the `agentshield-splunk-ca` Secret, and mount only `ca.crt` into the gateway and telemetry aggregator. Bake the Splunk entrypoint wrapper and saved search app into a custom Splunk image, and bake the monitored source tree into a custom Tripwire image. Start the cluster with empty volumes and let the existing startup seed and baseline rebuild logic do its work.

Specific calls:

- Redis persistence is append only with `everysec`, because Redis is the tenant and key registry and a one second loss window is acceptable while a snapshot interval is not.
- Tripwire becomes a StatefulSet, not a Deployment, because its key and baseline names embed the hostname and a stable pod identity keeps them valid.
- The CA private key stays encrypted with the existing Splunk passphrase. The Secret holds the encrypted key, not a plaintext one.
- The telemetry aggregator stays stateless and gets no claim. It reads Redis and the CA Secret only.
- No local data is migrated. Splunk history was already removed locally, Redis holds only reseeded tenant state, and the Tripwire baseline can be rebuilt.

## Rationale

Kubernetes already gives stateful workloads the primitives this stack needs: a stable identity, a claim per replica, and a retention policy. Using them keeps the storage story inside constructs the team can read in a pull request, without a storage operator or a shared file system.

The CA decision is the one with real security weight. The current compose design keeps the signing key inside the Splunk container and publishes only the public half, which is right. On a cluster, the equivalent is a Secret that mounts the key only into Splunk and mounts only `ca.crt` everywhere else. A shared writable volume would recreate the compose layout, but it would also require an RWX class and widen the set of workloads that can read the key. The Secret is smaller, portable, and auditable.

A fresh start is honest about the current state. The local Splunk data was deleted during cleanup, Redis data is tiny and reseeded at startup, and Tripwire can rebuild from the baked source. A migration job would add a copy path that nothing currently needs.

## Feature design

**Data model sketch**:

| Workload | Kind | Claim | Mount | Size | Access |
|---|---|---|---|---|---|
| `redis` | StatefulSet | `redis-data` | `/data` | 5Gi | ReadWriteOnce |
| `splunk` | StatefulSet | `splunk-etc` | `/opt/splunk/etc` | 5Gi | ReadWriteOnce |
| `splunk` | StatefulSet | `splunk-var` | `/opt/splunk/var` | 20Gi | ReadWriteOnce |
| `tripwire` | StatefulSet | `tripwire-data` | `/var/lib/tripwire` | 1Gi | ReadWriteOnce |
| `tripwire` | StatefulSet | `tripwire-keys` | `/etc/tripwire` | 1Gi | ReadWriteOnce |
| `telemetry-aggregator` | Deployment | none | none | none | none |

| Shared resource | Kind | Contents | Consumers |
|---|---|---|---|
| `agentshield-splunk-ca` | Secret | `ca.crt`, `ca.key` | Splunk reads both; gateway and aggregator read `ca.crt` only |

**State transitions**:

No new application state machine. A claim moves from `Pending` to `Bound` on first schedule and stays bound for the life of the workload. A retained claim after workload deletion can be rebound only by a workload with the same claim name.

**API surface**:

| Resource | Kind | Key inputs | Key outputs | Access |
|---|---|---|---|---|
| `redis` | StatefulSet | replicas 1, AOF command, 5Gi claim | Ready pod, bound claim | cluster internal |
| `splunk` | StatefulSet | replicas 1, custom image, two claims | Ready pod, bound claims | cluster internal |
| `tripwire` | StatefulSet | fixed hostname, custom image, two claims | Ready pod, bound claims | cluster internal |
| `agentshield-splunk-ca` | Secret | `ca.crt`, `ca.key` | mounted files | namespace scoped |
| PVC usage rule | PrometheusRule | kubelet volume stats | `AgentShieldPVCUsageHigh` alert | monitoring |

No public application endpoint changes.

**Value sourcing**:

| Action | Value produced or displayed | Source |
|---|---|---|
| Claim size | 5Gi, 20Gi, or 1Gi per claim | StatefulSet `volumeClaimTemplates` |
| Storage class | Cluster default, or an overlay override | `storageClassName` absent in base, patched per overlay |
| Redis durability | Append only, every second fsync | StatefulSet container command |
| Splunk hostname | `agentshield-splunk` | Service name and DNS |
| Splunk leaf certificate | Certificate with SANs for `splunk`, `localhost`, `127.0.0.1` | Wrapper signing with the Secret CA |
| Collector trust anchor | `ca.crt` | `agentshield-splunk-ca` Secret |
| Gateway CA path | `/etc/agentshield/splunk-ca/ca.crt` | Mounted Secret volume, matching `SPLUNK_HEC_CA` |
| Tripwire hostname | `agentshield-fim` | `spec.template.spec.hostname` and `subdomain` |
| Tripwire baseline key names | Hostname plus policy names | Baked image and fixed hostname |
| PVC usage percentage | Used bytes divided by capacity | `kubelet_volume_stats_used_bytes` and `kubelet_volume_stats_capacity_bytes` |
| Image contents | Wrapper, apps, and monitored source | Dockerfiles built in the OpenShift registry |

**Key invariants**:

- Every claim is ReadWriteOnce and every stateful workload has exactly one replica.
- No claim has a hardcoded `storageClassName` in the base.
- No shared writable volume holds the Splunk CA key.
- The Tripwire pod hostname never changes across restarts.
- Redis never starts without append only mode.
- A StatefulSet delete never deletes its claims.
- The application never writes tenant data outside Redis.

**Security model**:

All stateful pods run under the restricted security context constraint. Pods set `fsGroup`, `fsGroupChangePolicy: OnRootMismatch`, `runAsNonRoot`, `allowPrivilegeEscalation: false`, and drop all capabilities. Images are built with group ownership that allows an arbitrary OpenShift UID to write its data directory. The Splunk CA key is encrypted, stored in a Secret, and mounted only into Splunk. The gateway and aggregator receive only the public certificate. Secrets are not committed in plaintext; an operator creates the CA Secret with a script or a sealed secret workflow. Network policy is out of scope.

**Configuration required**:

- `agentshield-splunk-ca` Secret with `ca.crt` and `ca.key`: collector trust anchor and signing key.
- `STORAGE_CLASS` overlay patch: optional storage class name when the cluster default is not suitable.
- `SPLUNK_HEC_CA`: path to the mounted `ca.crt` in the gateway and aggregator.
- `TRIPWIRE_HOSTNAME`: fixed value `agentshield-fim`.
- `fsGroup`: namespace allocated group for the stateful pods.

**Critical test scenarios** (each maps to an acceptance criterion):

- Happy path: apply the prod overlay, all stateful pods reach Ready, and every claim is Bound, verifies **AC-1**, **AC-2**, **AC-4**, **AC-5**, **AC-9**.
- Restart: delete the Redis, Splunk, and Tripwire pods, then read back a tenant record, an indexed event, and the Tripwire baseline, verifies **AC-1**, **AC-2**, **AC-4**.
- Certificate: the gateway and aggregator complete a TLS post to the collector using only `ca.crt` from the Secret, verifies **AC-3**.
- Retention: delete a StatefulSet and confirm its claims remain, verifies **AC-6**.
- Security: the pods start under the restricted SCC with no `anyuid` grant, verifies **AC-7**.
- Monitoring: fill a test claim past 80 percent and confirm the PVC alert fires, verifies **AC-8**.
- Fresh start: the cluster has empty volumes, Redis reseeds, and Tripwire rebuilds its baseline, verifies **AC-10**.

## Build plan

The project uses Tracer Bullet: prove the thinnest storage thread on one workload, then thicken. Redis comes first because it is the smallest stateful service and proves the class, claim, fsGroup, and retention settings for every later workload.

1. Add the storage knobs to the base: omit `storageClassName`, set `persistentVolumeClaimRetentionPolicy: Retain`, add `fsGroup` and the restricted security context, and switch Redis to the append only command. Satisfies **AC-1**, **AC-5**, **AC-6**, **AC-7**.
2. Build a custom Redis image only if the stock image cannot write `/data` as an arbitrary UID. Otherwise document the existing image's group permissions. Satisfies **AC-7**.
3. Build the custom Splunk image with `entrypoint-wrapper.sh`, `agent-shield-apps`, and group writable paths, then wire the two Splunk claims and the `SPLUNK_HEC_CA` setting. Satisfies **AC-2**, **AC-7**.
4. Add a CA generation script that creates `agentshield-splunk-ca` with `ca.crt` and `ca.key`, and adapt the wrapper to copy the mounted CA into its etc volume on first boot instead of generating a new one. Mount `ca.crt` into the gateway and add the telemetry aggregator Deployment with the same mount. Satisfies **AC-3**.
5. Convert Tripwire to a StatefulSet with the fixed hostname, both claims, and a Dockerfile that bakes the monitored tree at `/mnt`. Satisfies **AC-4**, **AC-7**.
6. Add the PVC usage PrometheusRule. Satisfies **AC-8**.
7. Apply the dev overlay to a test namespace and run the restart, retention, certificate, and fresh start checks. Then apply the prod overlay. Satisfies **AC-1** through **AC-10**.

## Consequences

**Positive**:

- Tenant state, API keys, Splunk indexes, and the Tripwire baseline survive restarts and reschedules.
- The collector CA has one owner and a read only public distribution path.
- Tripwire's key and baseline names remain valid across recreates.
- A single `oc apply -k` still deploys the stack.

**Negative / tradeoffs**:

- The cluster reserves about 32Gi of storage across the claims.
- Three custom images must be built and maintained.
- The CA Secret must be created before the first deploy, and rotating it is a manual step.
- Splunk and Tripwire need image work to run under an arbitrary UID.
- There is no backup or restore in this slice.

**Neutral**:

- No application code changes.
- No public API changes.
- The dev overlay may need a storage class patch if its namespace differs from production.
- The local compose stack keeps its named volumes and is unaffected.

## Migration plan

**Strategy**: fresh start with a feature flagged cutover. There is no data migration because the local Splunk history was removed, Redis state is reseeded at startup, and Tripwire can rebuild.

**Phases**:

1. Build the custom images and push them to the OpenShift registry.
2. Apply the manifests to the dev namespace and verify claims, restarts, and TLS.
3. Create the CA Secret in production, apply the prod overlay, and confirm the baseline and indexes rebuild.
4. Point traffic at the cluster once the prod pods are Ready and the collector accepts a post.

**Rollback**: revert the manifest change and reapply the previous overlay. Retained claims keep the data, and the local compose stack is untouched. If the CA Secret is the problem, delete and recreate it, then restart Splunk so the leaf is reissued.

**Risks**: the default storage class may be absent or may not support the requested sizes; the Splunk image may still need a UID adjustment; an RWO claim can delay scheduling when a pod moves nodes; a CA mismatch causes the collector to refuse posts until Splunk is restarted.

## Follow-up

- [ ] Add backups and restore with OADP or Velero.
- [ ] Automate CA rotation and document the procedure.
- [ ] Enable volume expansion and add a resize runbook.
- [ ] Set a Splunk index retention policy so `splunk-var` does not grow without bound.
- [ ] Move the manifests to GitOps with Argo CD or OpenShift Pipelines.
- [ ] Store the CA Secret with Sealed Secrets or External Secrets instead of a manual script.
- [ ] Confirm the production storage class and update the prod overlay.
