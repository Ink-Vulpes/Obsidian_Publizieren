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
RUN touch src/main.rs && cargo build --release

# ─── Runtime stage ─────────────────────────────────────────────────────────────
FROM debian:bookworm-slim

# Note export: pandoc (DOCX/ODT/Typst) + Typst (PDF). Debian's pandoc is too old for Typst output.
ARG PANDOC_VERSION=3.6.4
ARG TYPST_VERSION=0.13.1
ARG TARGETARCH

RUN apt-get update && \
    apt-get install -y ca-certificates curl xz-utils && \
    rm -rf /var/lib/apt/lists/* && \
    groupadd -r appuser && useradd -r -g appuser appuser

RUN set -eux; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "$arch" in \
      amd64) typst_arch=x86_64 ;; \
      arm64) typst_arch=aarch64 ;; \
      *) echo "unsupported architecture: $arch"; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/jgm/pandoc/releases/download/${PANDOC_VERSION}/pandoc-${PANDOC_VERSION}-linux-${arch}.tar.gz" \
      | tar -xz -C /usr/local --strip-components=1 "pandoc-${PANDOC_VERSION}/bin/pandoc"; \
    curl -fsSL "https://github.com/typst/typst/releases/download/v${TYPST_VERSION}/typst-${typst_arch}-unknown-linux-musl.tar.xz" \
      | tar -xJ -C /usr/local/bin --strip-components=1 "typst-${typst_arch}-unknown-linux-musl/typst"; \
    pandoc --version | head -n1; \
    typst --version

WORKDIR /app

COPY --from=builder /build/target/release/obsidian-publisher /app/obsidian-publisher
COPY static ./static

RUN mkdir -p /vault /config && chown -R appuser:appuser /app /vault /config

USER appuser

EXPOSE 3000

ENV CONFIG_PATH=/app/config.yml \
    RUST_LOG=info

CMD ["/app/obsidian-publisher"]
