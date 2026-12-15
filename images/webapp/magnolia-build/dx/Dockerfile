FROM busybox:1.38.0-musl@sha256:85e6d0ef3fa63059514f71dd0fb0b8f0a99f01a509f25b3bfdfa0bb43a2e97e5
ARG VERSION
COPY --chown=1000 ./dx/webapp-${VERSION}.war /ROOT.war
RUN mkdir -p /usr/local/tomcat/webapps && \
    chown 1000:1000 /usr/local/tomcat/webapps
VOLUME [ "/usr/local/tomcat/webapps" ]
CMD [ "sh", "-c", "mv /ROOT.war /usr/local/tomcat/webapps" ]