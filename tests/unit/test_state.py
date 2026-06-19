"""Unit tests for broadcast_state."""

from typing import TYPE_CHECKING, cast

import pytest

from chitai.server.session import SessionState
from chitai.server.websocket.state import broadcast_state

if TYPE_CHECKING:
    from fastapi import WebSocket


class FakeClient:
    """Minimal stand-in for a Starlette WebSocket.

    Records sent messages and optionally runs a callback when send_json is
    awaited, used to simulate another client disconnecting mid-broadcast.
    """

    def __init__(self, on_send=None):
        self.sent = []
        self._on_send = on_send

    async def send_json(self, message):
        if self._on_send is not None:
            self._on_send()
        self.sent.append(message)

    def as_ws(self) -> WebSocket:
        """Return self typed as a WebSocket for use in the clients set."""
        return cast("WebSocket", self)


@pytest.mark.asyncio
async def test_broadcast_state_survives_client_removed_mid_iteration():
    """A client disconnecting mid-broadcast must not break the broadcast loop.

    Reproduces the production race: while broadcast_state is suspended at an
    ``await client.send_json(...)``, a different connection's disconnect handler
    removes itself from the shared ``clients`` set. Iterating the live set here
    would raise "Set changed size during iteration"; iterating a snapshot does
    not.
    """
    clients: set[WebSocket] = set()

    victim = FakeClient()

    # When the first client is sent to, the victim disconnects and is discarded
    # from the live set, mutating it mid-iteration.
    trigger = FakeClient(on_send=lambda: clients.discard(victim.as_ws()))

    clients.add(trigger.as_ws())
    clients.add(victim.as_ws())

    # Must not raise RuntimeError("Set changed size during iteration").
    await broadcast_state(SessionState(), clients)

    # The triggering client still received its message.
    assert len(trigger.sent) == 1


@pytest.mark.asyncio
async def test_broadcast_state_sends_to_all_clients():
    """broadcast_state sends the state message to every client in the set."""
    fakes = [FakeClient(), FakeClient(), FakeClient()]
    clients: set[WebSocket] = {fake.as_ws() for fake in fakes}

    await broadcast_state(SessionState(), clients)

    for fake in fakes:
        assert len(fake.sent) == 1
        assert fake.sent[0]["type"] == "state"
