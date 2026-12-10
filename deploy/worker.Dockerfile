ARG NODE_IMAGE=node:24.12.0-bookworm-slim
FROM ${NODE_IMAGE}
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv python3-pil ffmpeg fonts-noto-cjk coreutils ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY speech-linux.lock.txt /opt/runweft-speech/
RUN python3 -m venv /opt/runweft-speech/venv && /opt/runweft-speech/venv/bin/pip install --no-cache-dir --require-hashes -r /opt/runweft-speech/speech-linux.lock.txt
COPY download-speech-model.py transcribe.py whisper-LICENSE.txt /opt/runweft-speech/
RUN python3 /opt/runweft-speech/download-speech-model.py
WORKDIR /workspace
USER node
CMD ["node", "--version"]
