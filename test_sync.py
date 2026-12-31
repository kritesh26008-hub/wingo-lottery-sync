#!/usr/bin/env python3
"""Automated tests for sync_lottery.py using local fixtures.

Starts a tiny HTTP server that serves the fixture JSON files, runs the
sync script in local mode, and checks the resulting store.
"""

import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
FIXTURES = os.path.join(HERE, "fixtures")
SCRIPT = os.path.join(HERE, "sync_lottery.py")


class FixtureHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        name = os.path.basename(self.path.split("?")[0])
        path = os.path.join(FIXTURES, name)
        if not os.path.isfile(path):
            self.send_error(404)
            return
        with open(path, "rb") as fh:
            body = fh.read()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def start_server():
    server = ThreadingHTTPServer(("127.0.0.1", 0), FixtureHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


def run_sync(api_url, db_path):
    cmd = [
        sys.executable, SCRIPT,
        "--api", api_url,
        "--target", "local",
        "--db", db_path,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    if proc.returncode != 0:
        raise AssertionError("script failed: %s %s" % (proc.stdout, proc.stderr))
    return proc


def load_db(db_path):
    with open(db_path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def check_store(store):
    """Validate store invariants: seq order, rel computation, meta."""
    entries = store["data"]
    items = sorted(entries.items(), key=lambda kv: kv[0])
    assert [rec["seq"] for _, rec in items] == list(range(1, len(items) + 1)), "seq wrong"
    prev = None
    for issue, rec in items:
        if prev is None:
            assert rec["rel"] is None
        else:
            if rec["number"] > prev["number"]:
                assert rec["rel"] == "big", (issue, rec)
            elif rec["number"] < prev["number"]:
                assert rec["rel"] == "small", (issue, rec)
            else:
                assert rec["rel"] == "same", (issue, rec)
        assert set(rec.keys()) == {"number", "color", "premium", "sum", "time", "seq", "rel"}, rec
        prev = rec
    meta = store["meta"]
    assert meta["total"] == len(items)
    assert meta["lastNumber"] == (items[-1][1]["number"] if items else None)
    assert meta["lastRel"] == (items[-1][1]["rel"] if items else None)


class SyncTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = start_server()
        cls.base = "http://127.0.0.1:%d" % cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_first_run_uses_10_entries(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
            db = fh.name
        try:
            run_sync(self.base + "/v1.json", db)
            store = load_db(db)
            assert len(store["data"]) == 10, len(store["data"])
            check_store(store)
            print("first run OK: 10 entries")
        finally:
            os.unlink(db)

    def test_new_data_added_on_second_run(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
            db = fh.name
        try:
            run_sync(self.base + "/v1.json", db)
            run_sync(self.base + "/v2.json", db)
            store = load_db(db)
            assert len(store["data"]) == 12, len(store["data"])
            check_store(store)
            issues = set(store["data"].keys())
            assert "20261230100010952" in issues
            assert "20261230100010953" in issues
            print("second run OK: 12 entries (2 new added)")
        finally:
            os.unlink(db)

    def test_first_run_caps_at_10_even_if_more_available(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
            db = fh.name
        try:
            run_sync(self.base + "/v2.json", db)
            store = load_db(db)
            assert len(store["data"]) == 10, len(store["data"])
            check_store(store)
            print("first run on v2 OK: capped at 10 entries")
        finally:
            os.unlink(db)


if __name__ == "__main__":
    unittest.main(verbosity=2)
