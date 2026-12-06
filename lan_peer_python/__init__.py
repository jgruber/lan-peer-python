"""lan-peer-python — Python sibling of lan-peer-node.

Provides `mount_socketio(sio, room_of)` to attach the lan-peer signaling
handlers to a python-socketio AsyncServer. Protocol and event names are
byte-identical to lan-peer-node so the browser JS is literally the same
files.
"""

from .server import mount_socketio

__all__ = ["mount_socketio"]
__version__ = "0.1.0"
