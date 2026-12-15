FROM rust:1.94.0-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY backend backend
COPY sdk sdk
RUN cargo build --locked --release -p meridian
FROM debian:bookworm-slim
COPY --from=build /src/target/release/meridian /usr/local/bin/meridian
USER 10001:10001
ENV MERIDIAN_ADMIN_BIND=0.0.0.0:6621 MERIDIAN_MACHINE_BIND=0.0.0.0:6622
EXPOSE 6621 6622
ENTRYPOINT ["meridian"]
CMD ["serve"]
