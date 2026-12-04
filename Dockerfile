FROM brainicism/bgutil-ytdlp-pot-provider:2.0.2

USER root
COPY --chown=node:node start.mjs /app/start.mjs

ENV BGUTIL_SERVER_ENTRY=/app/build/main.js
ENV PORT=10000
EXPOSE 10000

# Replace the image's public upstream entrypoint with the authenticated gateway.
# The gateway starts the original provider locally on 127.0.0.1:4416.
USER node
ENTRYPOINT ["node", "/app/start.mjs"]
