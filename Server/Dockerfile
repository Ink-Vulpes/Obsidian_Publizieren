# ─── Build stage ───────────────────────────────────────────────────────────────
# Same Debian release as the runtime stage, otherwise the binary needs a newer glibc.
FROM rust:1.89-slim-bookworm AS builder

RUN apt-get update && apt-get install -y pkg-config libssl-dev && rm -rf /var/lib/apt/lists/*

WORKDIR /build

# Cache dependencies first
COPY Cargo.toml Cargo.lock* ./
RUN mkdir -p src/bin && \
    echo "fn main(){}" > src/main.rs && \
    echo "fn main(){}" > src/bin/uploader.rs && \
    cargo build --release && \
    rm -rf src

# Build actual application
COPY src ./src
COPY templates ./templates
COPY migrations ./migrations
COPY locales ./locales
RUN touch src/main.rs && cargo build --release

# ─── Runtime stage ─────────────────────────────────────────────────────────────
FROM debian:bookworm-slim

# Note export: Chrome's headless shell prints PDFs from the rendered note page; pandoc
# writes DOCX/ODT (Debian's pandoc 2.17 lacks features we use).
# The headless shell (Chrome for Testing) needs far fewer libraries than Debian's
# desktop Chromium; the packages below are exactly what `ldd` reports it links against.
ARG PANDOC_VERSION=3.6.4
ARG CHROME_VERSION=158.0.8127.107
ARG TARGETARCH

RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates curl unzip \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libdbus-1-3 libexpat1 libgbm1 \
      libglib2.0-0 libnspr4 libnss3 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 \
      libxfixes3 libxkbcommon0 libxrandr2 \
      fontconfig fonts-liberation fonts-dejavu-core fonts-noto-color-emoji && \
    rm -rf /var/lib/apt/lists/* && \
    groupadd -r appuser && useradd -r -g appuser appuser

RUN set -eux; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "$arch" in \
      amd64) cft=linux64 ;; \
      arm64) cft=linux-arm64 ;; \
      *) echo "unsupported architecture: $arch"; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/jgm/pandoc/releases/download/${PANDOC_VERSION}/pandoc-${PANDOC_VERSION}-linux-${arch}.tar.gz" \
      | tar -xz -C /usr/local --strip-components=1 "pandoc-${PANDOC_VERSION}/bin/pandoc"; \
    curl -fsSL -o /tmp/chrome.zip \
      "https://storage.googleapis.com/chrome-for-testing-public/${CHROME_VERSION}/${cft}/chrome-headless-shell-${cft}.zip"; \
    unzip -q /tmp/chrome.zip -d /opt; \
    mv "/opt/chrome-headless-shell-${cft}" /opt/chrome-headless-shell; \
    rm /tmp/chrome.zip; \
    find /opt/chrome-headless-shell/locales -type f ! -name 'en-US.pak' ! -name 'de.pak' -delete; \
    ln -s /opt/chrome-headless-shell/chrome-headless-shell /usr/local/bin/chrome-headless-shell; \
    pandoc --version | head -n1; \
    chrome-headless-shell --version

WORKDIR /app

COPY --from=builder /build/target/release/obsidian-publisher /app/obsidian-publisher
COPY static ./static

RUN mkdir -p /vault /config && chown -R appuser:appuser /app /vault /config

USER appuser

EXPOSE 3000

ENV CONFIG_PATH=/app/config.yml \
    RUST_LOG=info

CMD ["/app/obsidian-publisher"]
