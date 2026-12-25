# Test stack only (docker/compose.yml). Production runs on the VPS with systemd (deploy/), not from this image.
FROM rust:1-slim-bookworm AS packer
WORKDIR /p
COPY packer/Cargo.toml packer/Cargo.lock ./
COPY packer/src ./src
RUN cargo build --release --locked

FROM node:24-bookworm-slim
ENV NEXT_TELEMETRY_DISABLED=1
RUN mkdir -p /app /data/media && chown -R node:node /app /data
USER node
WORKDIR /app
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --chown=node:node . .
# The build opens a database for prerendered pages: an in-memory one in /tmp, never the real one.
RUN DATABASE_URL= DATABASE_URL_OWNER= DATA_DIR=/tmp/build-data MEDIA_DIR=/tmp/build-media npm run build && rm -rf /tmp/build-data /tmp/build-media
COPY --chown=node:node --from=packer /p/target/release/packer packer/target/release/packer
EXPOSE 3000
CMD ["npx", "next", "start", "-p", "3000", "-H", "0.0.0.0"]
