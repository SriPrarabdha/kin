# Drama 3 TTS server (vLLM-Omni). The Python environment and the 39 GB model are mounted read-only from
# the host (see compose.yaml) so the image stays small; it only provides the OS userland, compilers for
# Triton/FlashInfer JIT kernels and a non-root user matching the host owner of those files.
FROM ubuntu:22.04
ARG UID=1001
ARG GID=1001
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      build-essential ca-certificates curl libsndfile1 ffmpeg \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g ${GID} kin && useradd -m -u ${UID} -g ${GID} -s /bin/bash kin
USER kin
ENV HOME=/home/kin PYTHONUNBUFFERED=1 HF_HUB_OFFLINE=1
