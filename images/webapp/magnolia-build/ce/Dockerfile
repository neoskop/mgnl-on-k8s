FROM busybox:1.38.0-musl@sha256:80e38f9a1b39188b8bdb28879178edb322a4402b081a9aedda1924609decd6f6
ARG VERSION
COPY --chown=1000 ./ce/webapp-${VERSION}.war /ROOT.war
RUN adduser -D -u 1000 appuser && \
    mkdir -p /usr/local/tomcat/webapps && \
    chown 1000:1000 /usr/local/tomcat/webapps
VOLUME [ "/usr/local/tomcat/webapps" ]
USER 1000
CMD [ "sh", "-c", "mv /ROOT.war /usr/local/tomcat/webapps" ]