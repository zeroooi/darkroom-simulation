from __future__ import annotations

import asyncio
import json
import math
import os
import socket
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles

DEFAULTS = {"brightness": 70.0, "yellow": 0.0, "magenta": 0.0, "cyan": 0.0}
HEARTBEAT_TIMEOUT_MS = 7000
DEFAULT_VIDEO_SOURCE = "http://127.0.0.1:8787"


def normalize_config(source: Any = None) -> dict[str, float]:
    source = source if isinstance(source, dict) else {}
    values = {
        "brightness": source.get("brightness", DEFAULTS["brightness"]),
        "yellow": source.get("yellow", source.get("green", DEFAULTS["yellow"])),
        "magenta": source.get("magenta", DEFAULTS["magenta"]),
        "cyan": source.get("cyan", source.get("blue", DEFAULTS["cyan"])),
    }
    result: dict[str, float] = {}
    for key, raw in values.items():
        try:
            number = float(raw)
        except (TypeError, ValueError):
            number = DEFAULTS[key]
        if not math.isfinite(number):
            number = DEFAULTS[key]
        # Match Math.round(value * 10) / 10 used by the former controller.
        result[key] = math.floor(min(100.0, max(0.0, number)) * 10 + 0.5 + 1e-9) / 10
    return result


def normalize_video_source(value: Any) -> dict[str, str]:
    raw = value.get("baseUrl", "") if isinstance(value, dict) else ""
    base_url = str(raw or DEFAULT_VIDEO_SOURCE).strip().rstrip("/")
    try:
        parsed = urlsplit(base_url)
        _ = parsed.port
    except ValueError as exc:
        raise ValueError("视频源地址格式无效") from exc
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("视频源地址必须是有效的 HTTP 或 HTTPS 地址")
    if parsed.query or parsed.fragment:
        raise ValueError("视频源地址不能包含查询参数或片段")
    return {"baseUrl": base_url}


def load_state(path: Path) -> dict[str, Any]:
    try:
        saved = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        saved = {}
    if not isinstance(saved, dict):
        saved = {}
    presets = []
    for item in saved.get("presets", []):
        if not isinstance(item, dict):
            continue
        presets.append({
            "id": str(item.get("id") or uuid.uuid4()),
            "name": str(item.get("name") or "新增预设"),
            "config": normalize_config(item.get("config")),
        })
    device = saved.get("device") if isinstance(saved.get("device"), dict) else {}
    try:
        video_source = normalize_video_source(saved.get("videoSource"))
    except ValueError:
        video_source = {"baseUrl": DEFAULT_VIDEO_SOURCE}
    return {
        "config": normalize_config(saved.get("config")),
        "videoSource": video_source,
        "presets": presets,
        "device": {
            "id": device.get("id"),
            "model": device.get("model"),
            "lastSeen": device.get("lastSeen"),
        },
    }


class DiscoveryProtocol(asyncio.DatagramProtocol):
    def __init__(self, control_port: int) -> None:
        self.control_port = control_port
        self.transport: asyncio.DatagramTransport | None = None

    def connection_made(self, transport: asyncio.BaseTransport) -> None:
        self.transport = transport  # type: ignore[assignment]

    def datagram_received(self, data: bytes, addr: tuple[str, int]) -> None:
        if data.decode("utf-8", errors="replace").strip() != "DARKROOM_DISCOVER":
            return
        if self.transport:
            self.transport.sendto(f"DARKROOM_CONTROLLER {self.control_port}".encode(), addr)


class StateStore:
    def __init__(self, path: Path, heartbeat_timeout_ms: int = HEARTBEAT_TIMEOUT_MS) -> None:
        self.path = path
        self.heartbeat_timeout_ms = heartbeat_timeout_ms
        self.data = load_state(path)
        self.version = 1
        self.lock = asyncio.Lock()
        self.subscribers: set[asyncio.Queue[str]] = set()

    def connected(self, now_ms: int | None = None) -> bool:
        last_seen = self.data["device"].get("lastSeen")
        if not isinstance(last_seen, (int, float)) or isinstance(last_seen, bool):
            return False
        now = now_ms if now_ms is not None else int(time.time() * 1000)
        return now - last_seen < self.heartbeat_timeout_ms

    def public_state(self) -> dict[str, Any]:
        return {
            "config": dict(self.data["config"]),
            "videoSource": dict(self.data["videoSource"]),
            "device": {
                **self.data["device"],
                "connected": self.connected(),
            },
            "presets": [
                {**preset, "config": dict(preset["config"])}
                for preset in self.data["presets"]
            ],
            "version": self.version,
        }

    def persist(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_suffix(self.path.suffix + ".tmp")
        temporary.write_text(json.dumps(self.data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        temporary.replace(self.path)

    def broadcast(self) -> None:
        event = f"event: state\ndata: {json.dumps(self.public_state(), ensure_ascii=False)}\n\n"
        for queue in tuple(self.subscribers):
            if queue.full():
                try:
                    queue.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                queue.put_nowait(event)
            except asyncio.QueueFull:
                pass


def create_app(
    state_path: str | Path | None = None,
    *,
    heartbeat_timeout_ms: int = HEARTBEAT_TIMEOUT_MS,
    start_discovery: bool = True,
    frontend_dist: str | Path | None = None,
) -> FastAPI:
    resolved_state = Path(state_path or os.environ.get("STATE_FILE", "control/data/state.json"))
    control_port = int(os.environ.get("PORT", "8765"))
    discovery_port = int(os.environ.get("DISCOVERY_PORT", "8766"))
    host = os.environ.get("HOST", "0.0.0.0")
    store = StateStore(resolved_state, heartbeat_timeout_ms)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        transport: asyncio.DatagramTransport | None = None
        watchdog: asyncio.Task[None] | None = None
        if start_discovery:
            loop = asyncio.get_running_loop()
            transport, _protocol = await loop.create_datagram_endpoint(
                lambda: DiscoveryProtocol(control_port),
                local_addr=(host, discovery_port),
                allow_broadcast=True,
                family=socket.AF_INET,
            )
        async def watch_heartbeats() -> None:
            was_connected = store.connected()
            while True:
                await asyncio.sleep(0.5)
                is_connected = store.connected()
                if was_connected != is_connected:
                    store.broadcast()
                    was_connected = is_connected

        watchdog = asyncio.create_task(watch_heartbeats())
        try:
            yield
        finally:
            watchdog.cancel()
            try:
                await watchdog
            except asyncio.CancelledError:
                pass
            if transport:
                transport.close()

    app = FastAPI(title="Darkroom Controller", version="1.0.0", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
        allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type"],
    )
    app.state.store = store

    @app.get("/api/state")
    async def get_state() -> dict[str, Any]:
        return store.public_state()

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        return {"ok": True, "service": "darkroom-controller", "version": app.version}

    @app.get("/api/events")
    async def events(request: Request) -> StreamingResponse:
        async def stream() -> AsyncIterator[str]:
            queue: asyncio.Queue[str] = asyncio.Queue(maxsize=1)
            store.subscribers.add(queue)
            try:
                yield f"event: state\ndata: {json.dumps(store.public_state(), ensure_ascii=False)}\n\n"
                while not await request.is_disconnected():
                    try:
                        yield await asyncio.wait_for(queue.get(), timeout=15)
                    except TimeoutError:
                        yield ": keep-alive\n\n"
            finally:
                store.subscribers.discard(queue)

        return StreamingResponse(
            stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
        )

    @app.post("/api/heartbeat")
    async def heartbeat(body: dict[str, Any]) -> dict[str, Any]:
        async with store.lock:
            store.data["device"] = {
                "id": str(body.get("deviceId") or "android-device"),
                "model": str(body.get("model") or "Android device"),
                "lastSeen": int(time.time() * 1000),
            }
            store.persist()
            store.broadcast()
        return {"ok": True, "connected": True, "serverTime": int(time.time() * 1000)}

    @app.post("/api/config")
    async def update_config(body: dict[str, Any]) -> dict[str, Any]:
        async with store.lock:
            payload = body.get("config", body)
            store.data["config"] = normalize_config({**store.data["config"], **(payload if isinstance(payload, dict) else {})})
            store.version += 1
            store.persist()
            store.broadcast()
            return {"ok": True, "config": dict(store.data["config"]), "version": store.version}

    @app.get("/api/video-source")
    async def get_video_source() -> dict[str, Any]:
        return {"videoSource": dict(store.data["videoSource"])}

    @app.post("/api/video-source")
    async def update_video_source(body: dict[str, Any]) -> dict[str, Any]:
        try:
            source = normalize_video_source(body.get("videoSource", body))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        async with store.lock:
            store.data["videoSource"] = source
            store.persist()
            store.broadcast()
        return {"ok": True, "videoSource": dict(source)}

    @app.post("/api/presets", status_code=201)
    async def add_preset(body: dict[str, Any]) -> dict[str, Any]:
        async with store.lock:
            next_number = len(store.data["presets"]) + 1
            name = str(body.get("name") or f"新增预设{next_number}").strip() or f"新增预设{next_number}"
            preset = {
                "id": str(uuid.uuid4()),
                "name": name,
                "config": normalize_config(body.get("config") or store.data["config"]),
            }
            store.data["presets"].append(preset)
            store.persist()
            store.broadcast()
            return {**preset, "config": dict(preset["config"])}

    def find_preset(preset_id: str) -> dict[str, Any]:
        preset = next((item for item in store.data["presets"] if item["id"] == preset_id), None)
        if not preset:
            raise HTTPException(status_code=404, detail="Preset not found")
        return preset

    @app.post("/api/presets/{preset_id}/load")
    async def load_preset(preset_id: str) -> dict[str, Any]:
        async with store.lock:
            preset = find_preset(preset_id)
            store.data["config"] = normalize_config(preset["config"])
            store.version += 1
            store.persist()
            store.broadcast()
            return {"ok": True, "config": dict(store.data["config"]), "version": store.version}

    @app.put("/api/presets/{preset_id}")
    async def rename_preset(preset_id: str, body: dict[str, Any]) -> dict[str, Any]:
        async with store.lock:
            preset = find_preset(preset_id)
            preset["name"] = str(body.get("name") or "新增预设").strip() or "新增预设"
            store.persist()
            store.broadcast()
            return {**preset, "config": dict(preset["config"])}

    @app.delete("/api/presets/{preset_id}")
    async def delete_preset(preset_id: str) -> dict[str, bool]:
        async with store.lock:
            preset = find_preset(preset_id)
            store.data["presets"].remove(preset)
            store.persist()
            store.broadcast()
        return {"ok": True}

    static_dir = Path(frontend_dist) if frontend_dist else None
    if static_dir and static_dir.is_dir() and (static_dir / "index.html").is_file():
        app.mount("/", StaticFiles(directory=static_dir, html=True), name="frontend")

    return app


app = create_app(
    frontend_dist=os.environ.get("FRONTEND_DIST")
    or Path(__file__).resolve().parents[1] / "frontend" / "dist"
)
