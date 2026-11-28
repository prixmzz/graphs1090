"""
Public JSON / CSV API for graphs1090-ui, served by the built-in web server.

All endpoints are read-only, answer GET, and send `Access-Control-Allow-Origin: *`
so other dashboards can use them. See API.md for the full reference.
"""

import csv
import io
import json
import os
import time
from urllib.parse import parse_qs

RANGES = {"1h": 3600, "2h": 7200, "6h": 21600, "12h": 43200, "24h": 86400, "48h": 172800,
          "7d": 7 * 86400, "30d": 30 * 86400, "1y": 365 * 86400, "all": 0}

INDEX = {
    "name": "graphs1090-ui API",
    "docs": "https://github.com/prixmzz/graphs1090/blob/master/ui/API.md",
    "endpoints": {
        "/api/status": "service status: version, last update, data folders, available groups",
        "/api/series?group=adsb&range=24h": "time series from the graphs1090 RRD files (format=json|csv)",
        "/api/stats?range=24h": "aircraft statistics for a range, or from=&to= unix seconds",
        "/api/now": "aircraft currently tracked (format=json|csv)",
        "/api/aircraft?sort=last_seen&limit=100": "logged aircraft (format=json|csv, sort=last_seen|first_seen|visits|days)",
        "/api/aircraft/<hex>": "one aircraft: details, days seen, callsigns",
    },
}


class ApiError(Exception):
    def __init__(self, code, msg):
        Exception.__init__(self, msg)
        self.code = code


def _q(qs, key, default=None):
    v = qs.get(key)
    return v[0] if v else default


def window(qs, now=None):
    """from/to in unix seconds, from ?range= or ?from=&to="""
    now = now or time.time()
    r = _q(qs, "range")
    if r:
        if r not in RANGES:
            raise ApiError(400, "unknown range, use one of: " + ", ".join(RANGES))
        return (now - RANGES[r]) if RANGES[r] else 0, now
    try:
        t_from = int(_q(qs, "from", now - 86400))
        t_to = int(_q(qs, "to", now))
    except ValueError:
        raise ApiError(400, "from and to must be unix seconds")
    if t_to <= t_from:
        raise ApiError(400, "to must be after from")
    return t_from, min(t_to, now)


def to_csv(header, rows):
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(header)
    for r in rows:
        w.writerow(["" if v is None else v for v in r])
    return buf.getvalue()


def handle(path, query, ctx):
    """Return (status, content_type, body_bytes). ctx: data_dir, cfg, alog (may be None)."""
    qs = parse_qs(query)
    fmt = _q(qs, "format", "json")
    try:
        if path in ("/api", "/api/"):
            return _json(INDEX)
        if path == "/api/status":
            return _json(status(ctx))
        if path == "/api/series":
            data = series(qs, ctx)
            if fmt == "csv":
                cols = list(data["series"].keys())
                rows = [[t, time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(t))] + [data["series"][c][i] for c in cols]
                        for i, t in enumerate(data["time"])]
                return _csv(to_csv(["time", "local_time"] + cols, rows), "series-%s.csv" % data["group"])
            return _json(data)
        if path == "/api/stats":
            from aircraft_log import open_reader, range_stats
            t_from, t_to = window(qs)
            db = open_reader(ctx["cfg"])
            if db is None:
                raise ApiError(404, "no aircraft log yet")
            try:
                return _json(range_stats(db, t_from, t_to))
            finally:
                db.close()
        if path == "/api/now":
            alog = ctx.get("alog")
            if not alog:
                raise ApiError(404, "aircraft log is off")
            cur = alog.current(limit=None)
            if fmt == "csv":
                keys = ["hex", "flight", "reg", "type", "desc", "alt", "gs", "dist", "dir", "rssi", "squawk", "mil"]
                return _csv(to_csv(keys, [[a.get(k) for k in keys] for a in cur["list"]]), "aircraft-now.csv")
            return _json(dict(cur, generated=int(time.time())))
        if path == "/api/aircraft":
            return aircraft_list(qs, ctx, fmt)
        if path.startswith("/api/aircraft/"):
            return _json(aircraft_one(path[len("/api/aircraft/"):], ctx))
        raise ApiError(404, "no such endpoint, see /api")
    except ApiError as e:
        return e.code, "application/json", json.dumps({"error": str(e)}).encode()


def _json(obj):
    return 200, "application/json", json.dumps(obj, separators=(",", ":")).encode()


def _csv(text, name):
    return 200, "text/csv; charset=utf-8; name=" + name, text.encode()


def status(ctx):
    try:
        with open(os.path.join(ctx["data_dir"], "manifest.json")) as f:
            m = json.load(f)
    except (OSError, ValueError):
        m = {}
    alog = ctx.get("alog")
    tiers = m.get("tiers", [])
    last = max([t.get("updated", 0) for t in tiers] or [0])
    return {
        "version": m.get("version"),
        "now": int(time.time()),
        "last_update": last,
        "age_seconds": int(time.time() - last) if last else None,
        "rrd_dir": m.get("db"),
        "groups": {g: len(v) for g, v in (m.get("groups") or {}).items()},
        "tiers": [{"name": t["name"], "step": t["step"], "span": t["span"], "updated": t.get("updated")} for t in tiers],
        "aircraft_log": bool(alog),
        "aircraft_json": alog.json_dir if alog else None,
    }


def series(qs, ctx):
    group = _q(qs, "group", "adsb")
    if not group.replace("_", "").isalnum():
        raise ApiError(400, "bad group")
    t_from, t_to = window(qs)
    try:
        with open(os.path.join(ctx["data_dir"], "manifest.json")) as f:
            m = json.load(f)
    except (OSError, ValueError):
        raise ApiError(503, "no data exported yet")
    if group not in (m.get("groups") or {}):
        raise ApiError(404, "unknown group, available: " + ", ".join(m.get("groups") or {}))
    tiers = sorted([t for t in m.get("tiers", []) if t.get("updated")], key=lambda t: t["step"])
    if not tiers:
        raise ApiError(503, "no data exported yet")
    age = time.time() - t_from
    tier = next((t for t in tiers if t["span"] * 1.01 >= age), tiers[-1])
    with open(os.path.join(ctx["data_dir"], "%s-%s.json" % (group, tier["name"]))) as f:
        d = json.load(f)
    i0 = max(0, int((t_from - d["start"]) // d["step"]) + (1 if (t_from - d["start"]) % d["step"] else 0))
    i1 = min(d["n"] - 1, int((t_to - d["start"]) // d["step"]))
    want = _q(qs, "columns")
    cols = [c for c in (want.split(",") if want else d["cols"].keys()) if c in d["cols"]]
    return {
        "group": group, "tier": tier["name"], "step": d["step"],
        "time": [d["start"] + i * d["step"] for i in range(i0, i1 + 1)],
        "series": {c: d["cols"][c][i0:i1 + 1] for c in cols},
    }


AC_COLS = ["hex", "reg", "type", "descr", "ownop", "flags", "first_seen", "last_seen", "visits", "days",
           "last_flight", "max_dist", "max_alt", "max_gs"]


def aircraft_list(qs, ctx, fmt):
    from aircraft_log import open_reader
    sort = _q(qs, "sort", "last_seen")
    if sort not in ("last_seen", "first_seen", "visits", "days", "max_dist", "max_alt", "max_gs"):
        raise ApiError(400, "bad sort")
    try:
        limit = int(_q(qs, "limit", 0 if fmt == "csv" else 500))
    except ValueError:
        raise ApiError(400, "bad limit")
    db = open_reader(ctx["cfg"])
    if db is None:
        raise ApiError(404, "no aircraft log yet")
    try:
        sql = "SELECT %s FROM aircraft ORDER BY %s DESC" % (", ".join(AC_COLS), sort)
        rows = db.execute(sql + (" LIMIT %d" % limit if limit > 0 else "")).fetchall()
    finally:
        db.close()
    if fmt == "csv":
        return _csv(to_csv(AC_COLS, rows), "aircraft.csv")
    return _json({"count": len(rows), "aircraft": [dict(zip(AC_COLS, r)) for r in rows]})


def aircraft_one(hx, ctx):
    from aircraft_log import open_reader
    hx = hx.strip().lower()
    if not hx or len(hx) > 10 or not all(c in "0123456789abcdef~" for c in hx):
        raise ApiError(400, "bad hex")
    db = open_reader(ctx["cfg"])
    if db is None:
        raise ApiError(404, "no aircraft log yet")
    try:
        row = db.execute("SELECT %s FROM aircraft WHERE hex=?" % ", ".join(AC_COLS), (hx,)).fetchone()
        if not row:
            raise ApiError(404, "aircraft not in the log")
        out = dict(zip(AC_COLS, row))
        out["days_seen"] = [{"day": r[0], "visits": r[1], "max_dist": r[2]} for r in db.execute(
            "SELECT day, visits, max_dist FROM seen_day WHERE hex=? ORDER BY day DESC LIMIT 400", (hx,))]
        out["callsigns"] = [r[0] for r in db.execute(
            "SELECT flight FROM flights WHERE hex=? GROUP BY flight ORDER BY MAX(day) DESC LIMIT 50", (hx,))]
        return out
    finally:
        db.close()
