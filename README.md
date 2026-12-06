# lan-peer-python

The Python sibling of
[`lan-peer-node`](https://github.com/jgruber/lan-peer-node). Same
protocol, same browser code, Python server. Lets a Python game (jparty,
or any other `python-socketio`-based server) use the LAN-peer fairness
story for buzz-in races without rewriting the game in Node.

## What it provides

- `lan_peer_python.mount_socketio(sio, room_of)` — attaches the four
  signaling event handlers (`lanpeer:registerBoard`,
  `lanpeer:unregisterBoard`, `lanpeer:listBoards`, `lanpeer:signal`) and
  the two server-pushed events (`lanpeer:boardAvailable`,
  `lanpeer:boardGone`) to an existing `python-socketio` AsyncServer.
- `browser/lan-peer-board.js` and `browser/lan-peer-player.js` — the
  same client files as lan-peer-node, verbatim. Served from the host
  app at `/lan-peer/…`.

## Install (while this is a workspace package)

Using a `pyproject.toml`-based install from a sibling path:

```toml
# jparty's pyproject.toml / requirements
lan-peer-python @ file://../lan-peer-python
```

Or with pip:

```bash
pip install -e ../lan-peer-python
```

## Usage (jparty / any python-socketio app)

```python
import socketio
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from lan_peer_python import mount_socketio

sio = socketio.AsyncServer(async_mode="asgi", cors_allowed_origins="*")
app = FastAPI()

# Keep a mapping from sid → room. The host app owns room membership;
# lan-peer only asks "what room is this sid in?".
sid_to_room: dict[str, str] = {}

@sio.event
async def connect(sid, environ, auth):
    # Host app assigns the sid to a room — maybe via auth payload or a
    # join event. For jparty this is driven from ?room= and a passphrase.
    room = (auth or {}).get("room")
    if room:
        sid_to_room[sid] = room
        await sio.enter_room(sid, room)

lanpeer = mount_socketio(sio, room_of=lambda sid: sid_to_room.get(sid))

@sio.event
async def disconnect(sid):
    # Order matters: lan-peer needs to know the room before it's cleared.
    await lanpeer.on_disconnect(sid)
    sid_to_room.pop(sid, None)

# Serve the browser JS at the same URL as lan-peer-node so pages don't
# care which backend they're talking to.
import pathlib
BROWSER_DIR = pathlib.Path(__file__).parent.parent / "lan-peer-python" / "browser"
app.mount("/lan-peer", StaticFiles(directory=BROWSER_DIR), name="lan-peer")

sio_app = socketio.ASGIApp(sio, other_asgi_app=app)
# Serve sio_app with uvicorn/hypercorn as usual.
```

## Non-goals

- The protocol stays identical to lan-peer-node — nothing Python-specific
  leaks into the wire.
- No TURN / STUN plumbing. ICE host candidates on the LAN are what this
  is for.
- No upstream publishing to PyPI (private workspace package).

## Browser files

`browser/lan-peer-board.js` and `browser/lan-peer-player.js` are
**verbatim copies** of the files in lan-peer-node. If you change one,
change the other. A future refactor can split them into a third
`lan-peer-browser-js` package that both this and lan-peer-node depend
on; for now, duplicate-with-a-note.
