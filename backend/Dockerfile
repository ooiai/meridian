FROM rust:1.94.0-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY backend backend
COPY sdk sdk
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --locked --release -p meridian && cp target/release/meridian /tmp/meridian
FROM debian:bookworm-slim
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /tmp/meridian /usr/local/bin/meridian
USER 10001:10001
ENV MERIDIAN_ADMIN_BIND=0.0.0.0:6621 MERIDIAN_MACHINE_BIND=0.0.0.0:6622
EXPOSE 6621 6622
ENTRYPOINT ["meridian"]
CMD ["serve"]
