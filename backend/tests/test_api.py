import json
import time

from fastapi.testclient import TestClient

from backend.main import create_app, normalize_config, normalize_video_source


def make_client(tmp_path, **kwargs):
    app = create_app(tmp_path / "state.json", start_discovery=False, **kwargs)
    return TestClient(app)


def test_config_normalization_clamps_to_tenth_and_migrates_legacy_keys():
    assert normalize_config({"brightness": 110, "green": 12.34, "magenta": -2, "blue": 55.56}) == {
        "brightness": 100.0,
        "yellow": 12.3,
        "magenta": 0.0,
        "cyan": 55.6,
    }
    assert normalize_config({"brightness": "bad"})["brightness"] == 70.0


def test_android_config_and_heartbeat_contract(tmp_path):
    with make_client(tmp_path) as client:
        initial = client.get("/api/state").json()
        assert initial["config"] == {"brightness": 70.0, "yellow": 0.0, "magenta": 0.0, "cyan": 0.0}
        assert initial["device"]["connected"] is False

        updated = client.post("/api/config", json={"config": {"brightness": 42.2, "yellow": 3.1}})
        assert updated.status_code == 200
        assert updated.json()["config"] == {"brightness": 42.2, "yellow": 3.1, "magenta": 0.0, "cyan": 0.0}

        heartbeat = client.post("/api/heartbeat", json={"deviceId": "test-phone", "model": "offline-test"})
        assert heartbeat.status_code == 200
        current = client.get("/api/state").json()
        assert current["device"]["connected"] is True
        assert current["device"]["id"] == "test-phone"
        assert current["config"]["brightness"] == 42.2


def test_heartbeat_expires_after_timeout(tmp_path):
    with make_client(tmp_path, heartbeat_timeout_ms=20) as client:
        client.post("/api/heartbeat", json={"deviceId": "test-phone"})
        assert client.get("/api/state").json()["device"]["connected"] is True
        time.sleep(0.04)
        assert client.get("/api/state").json()["device"]["connected"] is False


def test_presets_are_saved_loaded_renamed_and_deleted(tmp_path):
    with make_client(tmp_path) as client:
        client.post("/api/config", json={"config": {"yellow": 17.3, "brightness": 81}})
        created = client.post("/api/presets", json={}).json()
        assert created["name"] == "新增预设1"
        assert created["config"]["yellow"] == 17.3

        client.post("/api/config", json={"config": {"yellow": 0}})
        loaded = client.post(f"/api/presets/{created['id']}/load").json()
        assert loaded["config"]["yellow"] == 17.3
        assert client.get("/api/state").json()["config"]["brightness"] == 81.0

        renamed = client.put(f"/api/presets/{created['id']}", json={"name": "测试预设"}).json()
        assert renamed["name"] == "测试预设"
        assert client.delete(f"/api/presets/{created['id']}").json() == {"ok": True}
        assert client.get("/api/state").json()["presets"] == []
        assert client.delete(f"/api/presets/{created['id']}").status_code == 404


def test_state_persists_and_recovers_from_invalid_json(tmp_path):
    path = tmp_path / "nested" / "state.json"
    with make_client(path.parent) as client:
        client.post("/api/config", json={"cyan": 22.8})
    saved = json.loads(path.read_text())
    assert saved["config"]["cyan"] == 22.8

    path.write_text("{broken", encoding="utf-8")
    with make_client(tmp_path) as client:
        assert client.get("/api/state").json()["config"]["brightness"] == 70.0


def test_video_source_validation_and_persistence(tmp_path):
    assert normalize_video_source({"baseUrl": "http://localhost:8787/"}) == {"baseUrl": "http://localhost:8787"}
    for invalid in (
        "file:///tmp/video",
        "http://user:secret@localhost:8787",
        "http://localhost:8787?token=x",
    ):
        try:
            normalize_video_source({"baseUrl": invalid})
        except ValueError:
            pass
        else:
            raise AssertionError(f"expected invalid source {invalid}")

    with make_client(tmp_path) as client:
        response = client.post("/api/video-source", json={"baseUrl": "http://camera.local:8787"})
        assert response.json() == {"ok": True, "videoSource": {"baseUrl": "http://camera.local:8787"}}
        assert client.get("/api/video-source").json()["videoSource"]["baseUrl"] == "http://camera.local:8787"
        assert client.post("/api/video-source", json={"baseUrl": "file:///tmp"}).status_code == 400
