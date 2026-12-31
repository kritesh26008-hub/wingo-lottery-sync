#!/usr/bin/env python3
"""
WinGo lottery sync script.

Pulls the latest lottery history from the public API, keeps track of the
issue numbers it has already stored, and stores new issue numbers in the
target store:

  * default target: Firebase Realtime Database (REST, no auth needed)
  * test target: a local JSON file (default: local_db.json)

Store layout (identical for both targets):

    {
      "data": { "<issueNumber>": {number, color, premium, sum, time, seq, rel}, ... },
      "meta": { total, modeNumber, modeColor, lastNumber, lastRel }
    }

The store node in Firebase lives at /win-go (fetched/PUT as win-go.json).

Behaviour:
  * First run (store empty): the first 10 entries of the API list are used.
  * Later runs: every entry whose issueNumber is not known yet is added.
  * seq/rel/meta are recomputed for all stored entries after every sync.

Usage:
  python3 sync_lottery.py [--api URL] [--target firebase|local] [--db PATH]
                          [--interval SECONDS] [--poll]
"""

import argparse
import json
import sys
import time
from collections import Counter
from datetime import datetime, timezone

API_URL = "https://draw.ar-lottery06.com/WinGo/WinGo_1M/GetHistoryIssuePage.json"
FIREBASE_DB_BASE = "https://data-4862d-default-rtdb.firebaseio.com"
DB_PATH = "/win-go"
FIRST_RUN_COUNT = 10
DEFAULT_LOCAL_DB = "local_db.json"
DEFAULT_POLL_INTERVAL = 60

DEFAULT_META = {
    "total": 0,
    "modeNumber": None,
    "modeColor": None,
    "lastNumber": None,
    "lastRel": None,
}


# ---------------------------------------------------------------------------
# HTTP helpers
# ---------------------------------------------------------------------------

def http_get_json(url, retries=3):
    """GET a JSON document with a few retries."""
    last_err = None
    for _ in range(retries):
        try:
            import urllib.request

            with urllib.request.urlopen(url, timeout=20) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:  # noqa: BLE001 - retry on any failure
            last_err = exc
            time.sleep(1)
    raise RuntimeError("failed to GET %s: %s" % (url, last_err))


def http_put_json(url, payload, timeout=30):
    """PUT a JSON document to a Firebase Realtime Database REST URL."""
    import urllib.request

    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json"},
        method="PUT",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        resp.read()


# ---------------------------------------------------------------------------
# Store model
# ---------------------------------------------------------------------------

def empty_store():
    return {"data": {}, "meta": dict(DEFAULT_META)}


def load_store(target, db_path=None):
    """Load the store from Firebase (target='firebase') or from a local file."""
    if target == "firebase":
        url = "%s%s.json" % (FIREBASE_DB_BASE, DB_PATH)
        try:
            data = http_get_json(url)
        except Exception:
            return empty_store()
        if not data:
            return empty_store()
        store = data
    else:
        try:
            with open(db_path, "r", encoding="utf-8") as fh:
                store = json.load(fh)
        except (FileNotFoundError, json.JSONDecodeError):
            return empty_store()
        if not store:
            return empty_store()

    if not isinstance(store, dict) or not isinstance(store.get("data"), dict) or not isinstance(store.get("meta"), dict):
        return empty_store()
    return store


def save_store(target, store, db_path=None):
    """Persist the store to Firebase or to the local JSON file."""
    if target == "firebase":
        url = "%s%s.json" % (FIREBASE_DB_BASE, DB_PATH)
        http_put_json(url, store)
    else:
        with open(db_path, "w", encoding="utf-8") as fh:
            json.dump(store, fh, indent=2)


def mode_of(values):
    """Most common value; first encountered wins ties."""
    if not values:
        return None
    counts = Counter(values)
    best = max(counts.values())
    for v in values:
        if counts[v] == best:
            return v
    return None


def recompute(store):
    """Assign seq/rel to every stored entry and rebuild meta."""
    items = sorted(store["data"].items(), key=lambda kv: kv[0])
    prev = None
    for idx, (issue, rec) in enumerate(items, start=1):
        rec["seq"] = idx
        if prev is None:
            rec["rel"] = None
        else:
            if rec["number"] > prev["number"]:
                rec["rel"] = "big"
            elif rec["number"] < prev["number"]:
                rec["rel"] = "small"
            else:
                rec["rel"] = "same"
        prev = rec

    store["meta"] = {
        "total": len(items),
        "modeNumber": mode_of([rec["number"] for _, rec in items]) if items else None,
        "modeColor": mode_of([rec["color"] for _, rec in items]) if items else None,
        "lastNumber": items[-1][1]["number"] if items else None,
        "lastRel": items[-1][1]["rel"] if items else None,
    }


# ---------------------------------------------------------------------------
# Sync logic
# ---------------------------------------------------------------------------

def fetch_history(api_url):
    """Fetch the lottery history and return the raw entry list."""
    payload = http_get_json(api_url)
    entries = payload.get("data", {}).get("list", [])
    return entries


def make_record(entry, now):
    """Convert a raw API entry into a stored record (without seq/rel)."""
    return {
        "number": int(entry["number"]),
        "color": entry["color"],
        "premium": int(entry["premium"]),
        "sum": int(entry["sum"]),
        "time": now,
    }


def sync_once(api_url, target, db_path=None):
    """
    Fetch the history, add new issue numbers to the store, recompute
    seq/rel/meta, and save the store.
    Returns (added_issues, store).
    """
    entries = fetch_history(api_url)
    store = load_store(target, db_path)
    known = set(store["data"].keys())

    if not known:
        # First run: use the first 10 entries of the API list.
        new_entries = entries[:FIRST_RUN_COUNT]
    else:
        # Later runs: add entries that are not known yet.
        new_entries = [e for e in entries if e.get("issueNumber") not in known]

    added = []
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    for entry in new_entries:
        issue = entry.get("issueNumber")
        if issue is None or issue in known:
            continue
        store["data"][issue] = make_record(entry, now)
        known.add(issue)
        added.append(issue)

    recompute(store)
    save_store(target, store, db_path)
    return added, store


def run_sync(api_url, target, db_path=None):
    added, store = sync_once(api_url, target, db_path)
    meta = store["meta"]
    print("Added %d new issue(s): %s" % (len(added), ", ".join(added) if added else "(none)"))
    print("Total stored: %d" % meta["total"])
    print("Mode number: %s, mode color: %s" % (meta["modeNumber"], meta["modeColor"]))
    print("Last number: %s (rel: %s)" % (meta["lastNumber"], meta["lastRel"]))
    return store


def main(argv=None):
    parser = argparse.ArgumentParser(description="WinGo lottery sync")
    parser.add_argument("--api", default=API_URL, help="Lottery history API URL")
    parser.add_argument("--target", choices=["firebase", "local"], default="firebase",
                        help="Store target (default: firebase)")
    parser.add_argument("--db", default=DEFAULT_LOCAL_DB,
                        help="Local database file (used with --target local)")
    parser.add_argument("--interval", type=int, default=DEFAULT_POLL_INTERVAL,
                        help="Polling interval in seconds (with --poll)")
    parser.add_argument("--poll", action="store_true",
                        help="Keep running and check for new data every --interval seconds")
    args = parser.parse_args(argv)

    target = args.target
    db_path = args.db if target == "local" else None

    if not args.poll:
        run_sync(args.api, target, db_path)
        return 0

    interval = args.interval
    print("Polling every %ds; press Ctrl+C to stop." % interval)
    while True:
        try:
            run_sync(args.api, target, db_path)
        except Exception as exc:  # noqa: BLE001
            print("sync error: %s" % exc, file=sys.stderr)
        time.sleep(interval)


if __name__ == "__main__":
    sys.exit(main())
