FROM splunk/splunk:latest

# AgentShield Splunk image: the repo-owned entrypoint wrapper, the saved
# searches app, and group writable data paths for an arbitrary OpenShift UID.
COPY entrypoint-wrapper.sh /sbin/entrypoint-wrapper.sh
COPY agent-shield-apps /opt/agentshield-apps

# The splunk base image ends with USER splunk; Buildah builders honour it for
# RUN steps (Docker builders run them as root), so the chmod/chown below must
# explicitly switch back to root or it fails with "Operation not permitted".
USER root

RUN chmod 755 /sbin/entrypoint-wrapper.sh \
    && mkdir -p /opt/splunk/etc /opt/splunk/var /opt/splunk/ca \
    && chown -R splunk:splunk /opt/splunk/etc /opt/splunk/var /opt/splunk/ca /opt/agentshield-apps

USER splunk

EXPOSE 8000 8088
ENTRYPOINT ["/sbin/entrypoint-wrapper.sh"]
CMD ["start-service"]
