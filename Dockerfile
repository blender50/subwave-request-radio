FROM node:22-alpine
LABEL org.opencontainers.image.source=https://github.com/blender50/subwave-request-radio
# su-exec: the entrypoint drops from root to PUID:PGID (Unraid templates pass those as variables).
RUN apk add --no-cache su-exec
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
ENV NODE_ENV=production DATA_DIR=/data PORT=7711
EXPOSE 7711
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:7711/health || exit 1
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["node", "src/server.js"]
