"""Signaling relay for lan-peer.

Byte-identical to lan-peer-node/server/index.js in protocol: four client
events, two server-pushed events, SDP + ICE payloads relayed verbatim.
No inspection, no business logic.

The host app owns room membership. We only ask ``room_of(sid)`` to tell
us what room a connection belongs to. If that returns ``None`` or the
source and destination rooms differ, the signal is dropped — a signal
can never leak between rooms.

Unlike lan-peer-node, this module does NOT register a ``disconnect``
handler — python-socketio only allows a single handler per event, and
the host app typically already has one. ``mount_socketio`` returns
a ``MountedPeer`` with ``on_disconnect(sid)`` that the host must call
from its own disconnect handler.
"""

from dataclasses import dataclass, field
from typing import Awaitable, Callable, Dict, Optional, Set

import socketio


@dataclass
class MountedPeer:
    """Return value of ``mount_socketio``.

    - ``boards_by_room``: internal map, for tests / introspection. Do
      not mutate.
    - ``on_disconnect``: await this from the host's disconnect handler
      so lan-peer can unregister board sockets and emit ``boardGone``
      to their rooms.
    """

    boards_by_room: Dict[str, Set[str]]
    on_disconnect: Callable[[str], Awaitable[None]]


def mount_socketio(
    sio: socketio.AsyncServer,
    room_of: Callable[[str], Optional[str]],
) -> MountedPeer:
    """Attach lan-peer signaling handlers to an AsyncServer.

    Args:
        sio: The python-socketio AsyncServer the host app already owns.
        room_of: Callable mapping ``sid`` → room code (or ``None`` if
            the socket hasn't joined a room). Called once per event; keep
            it cheap.

    Returns:
        A ``MountedPeer``. The host app must call
        ``mounted.on_disconnect(sid)`` from its own ``@sio.event
        disconnect`` handler.
    """
    boards_by_room: Dict[str, Set[str]] = {}

    async def _register_board(sid: str) -> dict:
        room = room_of(sid)
        if not room:
            return {"ok": False, "error": "not_in_room"}
        board_set = boards_by_room.setdefault(room, set())
        if sid in board_set:
            return {"ok": True, "already": True}
        board_set.add(sid)
        await sio.emit(
            "lanpeer:boardAvailable",
            {"boardId": sid},
            room=room,
        )
        return {"ok": True}

    async def _unregister_board(sid: str) -> None:
        room = room_of(sid)
        if not room:
            return
        board_set = boards_by_room.get(room)
        if not board_set or sid not in board_set:
            return
        board_set.discard(sid)
        await sio.emit(
            "lanpeer:boardGone",
            {"boardId": sid},
            room=room,
        )
        if not board_set:
            boards_by_room.pop(room, None)

    @sio.on("lanpeer:registerBoard")
    async def register_board(sid, _data=None):
        return await _register_board(sid)

    @sio.on("lanpeer:unregisterBoard")
    async def unregister_board(sid, _data=None):
        await _unregister_board(sid)
        return {"ok": True}

    @sio.on("lanpeer:listBoards")
    async def list_boards(sid, _data=None):
        room = room_of(sid)
        if not room:
            return {"ok": False, "boards": []}
        return {
            "ok": True,
            "boards": list(boards_by_room.get(room, set())),
        }

    @sio.on("lanpeer:signal")
    async def signal(sid, msg):
        # Relay-only. No inspection, no auth beyond the same-room check.
        if not msg or not msg.get("to") or not msg.get("kind"):
            return
        target = msg["to"]
        src_room = room_of(sid)
        dst_room = room_of(target)
        if not src_room or src_room != dst_room:
            # Signals can never leak across rooms.
            return
        await sio.emit(
            "lanpeer:signal",
            {"from": sid, "kind": msg["kind"], "data": msg.get("data")},
            to=target,
        )

    return MountedPeer(
        boards_by_room=boards_by_room,
        on_disconnect=_unregister_board,
    )
