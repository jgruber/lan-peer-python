"""Small manual-test server for lan-peer-python.

Run:
    python -m test_client.server
    # or with uvicorn directly:
    uvicorn test_client.server:asgi --host 127.0.0.1 --port 4101

Then open:
    http://localhost:4101/#role=board
    http://localhost:4101/#role=player

Same HTML page as lan-peer-node's test-client/index.html — the page
is a byte-identical copy so the same manual test exercises both
signaling implementations.
"""

from __future__ import annotations

import pathlib

import socketio
import uvicorn
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from lan_peer_python import mount_socketio

HERE = pathlib.Path(__file__).parent
BROWSER_DIR = HERE.parent / "browser"


sio = socketio.AsyncServer(
    async_mode="asgi",
    cors_allowed_origins="*",
    serve_client=False,
)

# Minimal room tracking — the auth payload declares which room the
# socket belongs to; lan-peer's room_of() reads from here.
_sid_to_room: dict[str, str] = {}


@sio.event
async def connect(sid, environ, auth):
    auth = auth or {}
    room = str(auth.get("room") or "TEST")
    await sio.enter_room(sid, room)
    _sid_to_room[sid] = room


lanpeer = mount_socketio(sio, room_of=lambda s: _sid_to_room.get(s))


@sio.event
async def disconnect(sid):
    await lanpeer.on_disconnect(sid)
    _sid_to_room.pop(sid, None)


# Catch the Socket.IO fallback event that the lan-peer-player client
# emits when its WebRTC data channel never came up. The server has
# no gameplay to run; we just echo back for the log viewer.
@sio.on("peer:testFallback")
async def on_test_fallback(sid, msg):
    room = _sid_to_room.get(sid)
    if not room:
        return
    await sio.emit("peer:testFallback:ack", {"from": sid, "msg": msg}, room=room)


app = FastAPI()
app.mount("/lan-peer", StaticFiles(directory=str(BROWSER_DIR)), name="lan-peer")
# index.html is served from this dir; use html=True so GET / yields it.
app.mount("/", StaticFiles(directory=str(HERE), html=True), name="test-client")

asgi = socketio.ASGIApp(sio, other_asgi_app=app)


def main() -> None:
    import os
    uvicorn.run(
        "test_client.server:asgi",
        host=os.environ.get("HOST", "127.0.0.1"),
        port=int(os.environ.get("PORT", "4101")),
        log_level="info",
    )


if __name__ == "__main__":
    main()
