# The MicroPython Unix port at the board's firmware version, so a virtual node runs the interpreter the Pico runs.
FROM debian:bookworm-slim AS build

ARG MICROPYTHON_VERSION=1.21.0
ARG MICROPYTHON_COMMIT=e00a144008f368df878c12606fdbf651af2a1dc0

RUN apt-get update \
  && apt-get install -y --no-install-recommends build-essential ca-certificates git libffi-dev pkg-config python3 \
  && rm -rf /var/lib/apt/lists/*

RUN git clone --depth 1 --branch "v$MICROPYTHON_VERSION" https://github.com/micropython/micropython /micropython \
  && test "$(git -C /micropython rev-parse HEAD)" = "$MICROPYTHON_COMMIT"

WORKDIR /micropython
# Single-precision floats, as the RP2040 build has: near today's epoch seconds they step by 128 s.
RUN make -C mpy-cross -j"$(nproc)" \
  && make -C ports/unix submodules \
  && make -C ports/unix -j"$(nproc)" CFLAGS_EXTRA="-DMICROPY_FLOAT_IMPL=MICROPY_FLOAT_IMPL_FLOAT"

FROM debian:bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends libffi8 \
  && rm -rf /var/lib/apt/lists/*

COPY --from=build /micropython/ports/unix/build-standard/micropython /usr/local/bin/micropython

ENTRYPOINT ["/usr/local/bin/micropython"]
