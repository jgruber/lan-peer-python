# syntax=docker/dockerfile:1.6
#
# Containerized manual-test server for lan-peer-python. Serves the
# signaling relay + the same two-tab test page as lan-peer-node, so
# you can verify the Python implementation of the lan-peer protocol
# with WebRTC data channels end-to-end.
#
#   docker run --rm -p 4101:4101 ghcr.io/jgruber/lan-peer-python:latest

FROM python:3.12-slim
WORKDIR /app

COPY pyproject.toml README.md ./
COPY lan_peer_python ./lan_peer_python
COPY browser ./browser

RUN pip install --no-cache-dir -e . 'uvicorn[standard]' fastapi

COPY test_client ./test_client

ENV HOST=0.0.0.0 \
    PORT=4101 \
    PYTHONUNBUFFERED=1
EXPOSE 4101
CMD ["python", "-m", "test_client.server"]
