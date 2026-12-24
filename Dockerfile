# syntax=docker/dockerfile:1
# FileShelf:Rust 编译 → distroless(无 shell、非 root)运行镜像
FROM rust:1-bookworm AS build
WORKDIR /src
# 先只编译依赖,利用层缓存
COPY Cargo.toml Cargo.lock build.rs VERSION ./
RUN mkdir -p src web && echo 'fn main(){}' > src/main.rs && touch web/.keep \
 && cargo build --release --locked && rm -rf src web target/release/fileshelf target/release/deps/fileshelf*
COPY src ./src
COPY web ./web
RUN touch src/main.rs && cargo build --release --locked && mkdir /data-empty

FROM gcr.io/distroless/cc-debian12:nonroot
LABEL org.opencontainers.image.title="FileShelf" \
      org.opencontainers.image.description="Self-hosted personal file browser, Markdown notes and book reader" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.source="https://github.com/DMing623/FileShelf"
COPY --from=build /src/target/release/fileshelf /usr/local/bin/fileshelf
COPY --from=build --chown=65532:65532 /data-empty /data
ENV FILESHELF_DATA=/data FILESHELF_PORT=8080 FILESHELF_BIND=0.0.0.0
VOLUME /data
EXPOSE 8080
USER 65532:65532
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["/usr/local/bin/fileshelf", "healthcheck"]
ENTRYPOINT ["/usr/local/bin/fileshelf"]
