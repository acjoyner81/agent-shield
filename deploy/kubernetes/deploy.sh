#!/usr/bin/env bash
set -euo pipefail

REGISTRY="${REGISTRY:-image-registry.openshift-image-registry.svc:5000}"
NAMESPACE="${NAMESPACE:-acjoyner-dev}"
OVERLAY="${OVERLAY:-dev}"

echo "Building and pushing images to $REGISTRY/$NAMESPACE ..."

docker build -t "$REGISTRY/$NAMESPACE/gateway-python:latest" -f gateway/Dockerfile .
docker push "$REGISTRY/$NAMESPACE/gateway-python:latest"

(cd java-services/gateway-java && ./mvnw -DskipTests package -q && docker build -t "$REGISTRY/$NAMESPACE/gateway-java:latest" . && docker push "$REGISTRY/$NAMESPACE/gateway-java:latest")
(cd java-services/mcp-server && ./mvnw -DskipTests package -q && docker build -t "$REGISTRY/$NAMESPACE/mcp-server:latest" . && docker push "$REGISTRY/$NAMESPACE/mcp-server:latest")

(cd portal-frontend && npm ci --silent && npm run build && docker build -t "$REGISTRY/$NAMESPACE/portal:latest" . && docker push "$REGISTRY/$NAMESPACE/portal:latest")

echo "Applying manifests ..."
kubectl apply -k "deploy/kubernetes/overlays/$OVERLAY"

echo "Waiting for rollouts ..."
kubectl rollout status deployment/gateway-python -n "$NAMESPACE" --timeout=300s
kubectl rollout status deployment/gateway-java -n "$NAMESPACE" --timeout=300s
kubectl rollout status deployment/mcp-server -n "$NAMESPACE" --timeout=300s
kubectl rollout status deployment/portal -n "$NAMESPACE" --timeout=300s

echo "Done. Routes:"
kubectl get route -n "$NAMESPACE"
