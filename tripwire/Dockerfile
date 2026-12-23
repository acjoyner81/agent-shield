FROM debian:bookworm-slim

RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    tripwire \
    ca-certificates \
    curl && \
    apt-get clean && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /etc/tripwire

COPY tripwire/twcfg.txt /etc/tripwire-src/twcfg.txt
COPY tripwire/twpol.txt /etc/tripwire-src/twpol.txt
COPY tripwire/entrypoint.sh /entrypoint.sh
COPY tripwire/approve.sh /approve.sh

# Bake the monitored source tree into the image so a container recreate does not
# depend on host bind mounts, and so the baseline is stable across recreates.
COPY gateway /mnt/gateway
COPY java-services /mnt/java-services
COPY config /mnt/config
COPY portal-frontend/nginx.conf /mnt/nginx.conf
COPY tripwire /mnt/tripwire

RUN chmod +x /entrypoint.sh /approve.sh \
    && mkdir -p /mnt/gateway /mnt/java-services /mnt/config /mnt/tripwire /var/lib/tripwire /etc/tripwire

ENTRYPOINT ["/entrypoint.sh"]
