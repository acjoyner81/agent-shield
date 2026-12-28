# Pinned (custom lint forbids :latest); 10.9.0.3 is what `latest` resolved to
# when this image was built and verified on the sandbox cluster.
FROM splunk/splunk:10.9.0.3

# AgentShield Splunk image: the repo-owned entrypoint wrapper, the saved
# searches app, and group writable data paths for an arbitrary OpenShift UID.
COPY entrypoint-wrapper.sh /sbin/entrypoint-wrapper.sh
COPY agent-shield-apps /opt/agentshield-apps

# The splunk base image ends with USER splunk; Buildah builders honour it for
# RUN steps (Docker builders run them as root), so the chmod/chown below must
# explicitly switch back to root or it fails with "Operation not permitted".
USER root

RUN chmod 755 /sbin/entrypoint-wrapper.sh \
    && mkdir -p /opt/splunk/etc /opt/splunk/var /opt/splunk/ca /opt/splunk/ca-share \
    && chown -R splunk:splunk /opt/splunk/etc /opt/splunk/var /opt/splunk/ca /opt/agentshield-apps \
    && chgrp -R 0 /opt/splunk/ca-share /opt/ansible/inventory /opt/container_artifact \
    && chmod -R g=u /opt/splunk/ca-share /opt/ansible/inventory \
    && chmod g+w /opt/container_artifact \
    && chgrp 0 /opt/ansible && chmod g+w /opt/ansible \
    && chmod o+w /opt/ansible/inventory/splunk_defaults_linux.yml \
    && sed -i -e "s,^become\s*=.*,become = false," /opt/ansible/ansible.cfg \
    && if [ -d /opt/splunk/share/splunk/search_mrsparkle/modules.new ]; then mv /opt/splunk/share/splunk/search_mrsparkle/modules.new /opt/splunk/share/splunk/search_mrsparkle/modules; fi

# Random-UID pods have no passwd entry, so HOME defaults to / and Ansible
# cannot create ~/.ansible/tmp; /tmp is writable under restricted SCC.
ENV HOME=/tmp

USER splunk

EXPOSE 8000 8088
ENTRYPOINT ["/sbin/entrypoint-wrapper.sh"]
CMD ["start-service"]
