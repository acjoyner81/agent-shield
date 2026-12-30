FROM maven:3.9.11-eclipse-temurin-21-noble AS build
WORKDIR /build
COPY pom.xml .
RUN mvn -q -DskipTests dependency:go-offline
COPY src ./src
RUN mvn -q -DskipTests package

FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /build/target/gateway-java-0.1.0-SNAPSHOT.jar app.jar
# AppDynamics Java Agent: the FULL unpacked distribution must be present in the
# build context at ./appdynamics-agent (stage it with scripts/stage-appd-agent.sh;
# gitignored — see docs/runbooks/apm-appdynamics-dynatrace.md §0a). A lone
# javaagent.jar is only the bootstrap stub and will not register.
COPY appdynamics-agent /opt/appdynamics/agent
RUN chmod -R a+rwX /opt/appdynamics/agent
EXPOSE 8080
ENTRYPOINT ["/bin/sh","-c","exec java -javaagent:/opt/appdynamics/agent/javaagent.jar -Dappdynamics.controller.hostName=${APPDYNAMICS_CONTROLLER_HOST_NAME:-invaders202612290030322.saas.appdynamics.com} -Dappdynamics.controller.port=${APPDYNAMICS_CONTROLLER_PORT:-443} -Dappdynamics.controller.ssl.enabled=${APPDYNAMICS_CONTROLLER_SSL_ENABLED:-true} -Dappdynamics.agent.accountName=${APPDYNAMICS_AGENT_ACCOUNT_NAME:-invaders202612290030322} -Dappdynamics.agent.accountAccessKey=${APPDYNAMICS_AGENT_ACCOUNT_ACCESS_KEY:-$APPDYNAMICS_AGENT_ACCESS_KEY} -Dappdynamics.agent.applicationName=${APPDYNAMICS_AGENT_APPLICATION_NAME:-agent-shield} -Dappdynamics.agent.tierName=${APPDYNAMICS_AGENT_TIER_NAME:-agent-shield-tier} -Dappdynamics.agent.nodeName=${APPDYNAMICS_AGENT_NODE_NAME:-$HOSTNAME} -jar app.jar"]
