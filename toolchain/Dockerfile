# Reproducer for toolchain/build-wasm-clang.sh (plan.md §5.1).
# Build:  docker build -t wasm-compiler-toolchain toolchain/
# Dry run: docker run --rm wasm-compiler-toolchain --dry-run
# Build:   docker run --rm -v "$PWD/dist:/out" -v toolchain-work:/work \
#              -e WASI_SDK_SHA256=<sha> wasm-compiler-toolchain
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        git \
        cmake \
        ninja-build \
        python3 \
        clang \
        lld \
        brotli \
        xz-utils \
        tar \
        build-essential \
    && rm -rf /var/lib/apt/lists/*

# CMake >= 3.20 is needed for CMAKE_SYSTEM_NAME=WASI; 24.04 ships 3.28.
RUN cmake --version | head -1 && git --version && ninja --version

WORKDIR /src
COPY patches/ /src/patches/
COPY toolchain/build-wasm-clang.sh /src/toolchain/build-wasm-clang.sh
RUN chmod +x /src/toolchain/build-wasm-clang.sh

ENV OUT=/out
ENV WORK=/work
ENV JOBS=4
ARG WASI_SDK_SHA256=""
ENV WASI_SDK_SHA256=${WASI_SDK_SHA256}

VOLUME ["/out", "/work"]
ENTRYPOINT ["bash", "/src/toolchain/build-wasm-clang.sh"]
CMD ["--help"]
