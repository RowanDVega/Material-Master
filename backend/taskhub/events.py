"""In-process change notifications pushed to browsers over Server-Sent Events.

Writes call `bus.publish("tasks", ...)` after committing. Each open browser tab holds one
SSE connection and invalidates the matching cached queries, replacing the old 2-second polling.
The app runs as a single process, so an in-memory fan-out is enough.
"""
import asyncio
import json
import threading
from collections.abc import AsyncIterator


class EventBus:
    def __init__(self):
        self._subscribers: set[asyncio.Queue] = set()
        self._lock = threading.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None

    def bind(self, loop: asyncio.AbstractEventLoop):
        self._loop = loop

    def publish(self, *topics: str):
        """Thread-safe; callable from sync route handlers running in the threadpool."""
        if not self._loop or not topics:
            return
        message = json.dumps({"topics": sorted(set(topics))})
        with self._lock:
            queues = list(self._subscribers)
        for queue in queues:
            self._loop.call_soon_threadsafe(_offer, queue, message)

    async def stream(self) -> AsyncIterator[str]:
        queue: asyncio.Queue = asyncio.Queue(maxsize=100)
        with self._lock:
            self._subscribers.add(queue)
        try:
            yield "retry: 3000\n\n"
            while True:
                try:
                    message = await asyncio.wait_for(queue.get(), timeout=25)
                    yield f"data: {message}\n\n"
                except TimeoutError:
                    yield ": ping\n\n"
        finally:
            with self._lock:
                self._subscribers.discard(queue)


def _offer(queue: asyncio.Queue, message: str):
    if queue.full():  # a stalled tab: drop the oldest; the client refetches anyway
        queue.get_nowait()
    queue.put_nowait(message)


bus = EventBus()
