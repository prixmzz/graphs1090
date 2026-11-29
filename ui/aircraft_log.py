"""
Aircraft log for graphs1090-ui.

graphs1090's RRD files only hold totals (aircraft now, messages per second...).
Everything per aircraft (types, operators, how often an aircraft comes back,
records, range per direction) comes from the decoder's aircraft.json, which this
module polls and condenses into a small SQLite database.

Detail is kept per hour for KEEP_HOURLY_DAYS and per day for KEEP_DAYS, so
statistics can be worked out for any time range: hourly tables for recent
ranges, daily tables for older ones.

Writes are batched into one commit every 15 seconds.
"""

import json
import math
import os
import sqlite3
import time

# where decoders write aircraft.json (host paths, including the ultrafeeder /
# adsb.im containers' /run mapped to the host)
AIRCRAFT_CANDIDATES = [
    "/run/readsb",
    "/run/dump1090-fa",
    "/run/adsb-feeder-ultrafeeder/readsb",
    "/run/dump1090",
    "/run/dump1090-mutability",
    "/run/adsbexchange-feed",
    "/usr/share/graphs1090/data-symlink/data",
]

SESSION_GAP = 1800      # an aircraft unseen for 30 minutes starts a new visit
STALE = 60              # ignore aircraft not heard for a minute
SECTOR = 5              # degrees per range sector
KEEP_DAYS = 800         # daily detail
KEEP_HOURLY_DAYS = 90   # fine detail
SLOT = 600              # seconds per slot in the *_hour tables (column "hour" is the slot start)

SCHEMA = """
CREATE TABLE IF NOT EXISTS aircraft (
    hex TEXT PRIMARY KEY, reg TEXT, type TEXT, descr TEXT, ownop TEXT, flags INTEGER DEFAULT 0,
    category TEXT, first_seen INTEGER, last_seen INTEGER, visits INTEGER DEFAULT 1, days INTEGER DEFAULT 1,
    last_day TEXT, last_flight TEXT,
    max_dist REAL, max_dist_t INTEGER, max_alt INTEGER, max_alt_t INTEGER, max_gs REAL, max_gs_t INTEGER
);
CREATE INDEX IF NOT EXISTS aircraft_first ON aircraft(first_seen);
CREATE INDEX IF NOT EXISTS aircraft_last ON aircraft(last_seen);
CREATE INDEX IF NOT EXISTS aircraft_type ON aircraft(type);
CREATE TABLE IF NOT EXISTS seen_day (
    day TEXT, hex TEXT, first INTEGER, last INTEGER, visits INTEGER DEFAULT 1,
    max_dist REAL, max_alt INTEGER, max_gs REAL, PRIMARY KEY (day, hex)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS seen_hour (
    hour INTEGER, hex TEXT, visits INTEGER DEFAULT 0,
    max_dist REAL, max_alt INTEGER, max_gs REAL, PRIMARY KEY (hour, hex)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS flights (day TEXT, flight TEXT, hex TEXT, PRIMARY KEY (day, flight, hex)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS flights_hour (hour INTEGER, flight TEXT, hex TEXT, PRIMARY KEY (hour, flight, hex)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sectors (day TEXT, sector INTEGER, max_dist REAL, hex TEXT, PRIMARY KEY (day, sector)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sectors_hour (hour INTEGER, sector INTEGER, max_dist REAL, PRIMARY KEY (hour, sector)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS alt_hist (day TEXT, bucket INTEGER, n INTEGER, PRIMARY KEY (day, bucket)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS alt_hour (hour INTEGER, bucket INTEGER, n INTEGER, PRIMARY KEY (hour, bucket)) WITHOUT ROWID;
"""


def find_json_dir(cfg):
    if cfg.get("AIRCRAFT_DIR"):
        return cfg["AIRCRAFT_DIR"]
    for d in AIRCRAFT_CANDIDATES:
        if os.path.isfile(os.path.join(d, "aircraft.json")):
            return d
    return None


def day_of(t):
    return time.strftime("%Y-%m-%d", time.localtime(t))


def num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def haversine_nm(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 3440.065 * math.asin(min(1, math.sqrt(a)))


def bearing_deg(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def db_path(cfg):
    return os.path.join(cfg.get("STATE_DIR") or "/var/lib/graphs1090-ui", "aircraft.db")


class AircraftLog:
    def __init__(self, cfg, log):
        self.log = log
        self.cfg = cfg
        path = db_path(cfg)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.path = path
        self.db = sqlite3.connect(path, isolation_level=None, check_same_thread=False)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=NORMAL")
        self.db.executescript(SCHEMA)
        self.db.execute("BEGIN")
        self.cache = {}          # hex -> [last_seen, last_day, max_dist, max_alt, max_gs]
        self.snapshot = None     # latest aircraft.json contents, for the "right now" list
        self.receiver = None
        self.json_dir = None
        self.last_commit = time.time()
        self.last_prune = 0

    # ---------------------------------------------------------- collecting

    def _receiver(self):
        if self.cfg.get("LAT") and self.cfg.get("LON"):
            try:
                return float(self.cfg["LAT"]), float(self.cfg["LON"])
            except ValueError:
                pass
        try:
            with open(os.path.join(self.json_dir, "receiver.json")) as f:
                r = json.load(f)
            if num(r.get("lat")) is not None and num(r.get("lon")) is not None:
                return r["lat"], r["lon"]
        except (OSError, ValueError):
            pass
        return None

    def poll(self):
        if not self.json_dir or not os.path.isfile(os.path.join(self.json_dir, "aircraft.json")):
            self.json_dir = find_json_dir(self.cfg)
            if not self.json_dir:
                return False
            self.receiver = self._receiver()
            self.log("aircraft log: reading %s/aircraft.json" % self.json_dir)
        try:
            with open(os.path.join(self.json_dir, "aircraft.json")) as f:
                data = json.load(f)
        except (OSError, ValueError):
            return False
        if self.receiver is None:
            self.receiver = self._receiver()
        now = num(data.get("now")) or time.time()
        self.snapshot = {"now": now, "aircraft": data.get("aircraft") or []}
        for ac in self.snapshot["aircraft"]:
            try:
                self._track(ac, now)
            except (sqlite3.Error, ValueError, TypeError) as e:
                self.log("aircraft log: %s" % e)
        if time.time() - self.last_commit >= 15:
            self.commit()
        return True

    def _geo(self, ac):
        dist, brg = num(ac.get("r_dst")), num(ac.get("r_dir"))
        lat, lon = num(ac.get("lat")), num(ac.get("lon"))
        if (num(ac.get("seen_pos")) or 0) > STALE:
            return None, None
        if dist is None and self.receiver and lat is not None and lon is not None:
            dist = haversine_nm(self.receiver[0], self.receiver[1], lat, lon)
        if brg is None and self.receiver and lat is not None and lon is not None:
            brg = bearing_deg(self.receiver[0], self.receiver[1], lat, lon)
        return dist, brg

    def _track(self, ac, now):
        hx = str(ac.get("hex") or "").lower().strip()
        if not hx:
            return
        seen = num(ac.get("seen"))
        if seen is not None and seen > STALE:
            return
        t = int(now - (seen or 0))
        day = day_of(t)
        hour = t - t % SLOT
        dist, brg = self._geo(ac)
        alt = num(ac.get("alt_baro"))
        if alt is None:
            alt = num(ac.get("alt_geom"))
        if ac.get("alt_baro") == "ground":
            alt = 0
        alt = int(alt) if alt is not None else None
        gs = num(ac.get("gs"))
        flight = (ac.get("flight") or "").strip().upper() or None
        flags = num(ac.get("dbFlags")) or 0
        info = (ac.get("r"), ac.get("t"), ac.get("desc"), ac.get("ownOp"), int(flags), ac.get("category"))
        db = self.db

        c = self.cache.get(hx)
        if c is None:
            row = db.execute("SELECT last_seen, last_day, max_dist, max_alt, max_gs FROM aircraft WHERE hex=?", (hx,)).fetchone()
            if row is not None:
                c = self.cache[hx] = list(row)
        if c is None:
            new_visit = True
            db.execute(
                "INSERT INTO aircraft (hex, reg, type, descr, ownop, flags, category, first_seen, last_seen, visits, days,"
                " last_day, last_flight, max_dist, max_dist_t, max_alt, max_alt_t, max_gs, max_gs_t)"
                " VALUES (?,?,?,?,?,?,?,?,?,1,1,?,?,?,?,?,?,?,?)",
                (hx,) + info + (t, t, day, flight, dist, t if dist is not None else None,
                                alt, t if alt is not None else None, gs, t if gs is not None else None))
            self.cache[hx] = [t, day, dist, alt, gs]
        else:
            new_visit = t - (c[0] or 0) > SESSION_GAP
            new_day = c[1] != day
            sets = ["last_seen=?", "last_day=?", "visits=visits+?", "days=days+?",
                    "reg=COALESCE(?,reg)", "type=COALESCE(?,type)", "descr=COALESCE(?,descr)", "ownop=COALESCE(?,ownop)",
                    "flags=CASE WHEN ?>0 THEN ? ELSE flags END", "category=COALESCE(?,category)", "last_flight=COALESCE(?,last_flight)"]
            args = [t, day, int(new_visit), int(new_day), info[0], info[1], info[2], info[3], info[4], info[4], info[5], flight]
            if dist is not None and (c[2] is None or dist > c[2]):
                sets.append("max_dist=?, max_dist_t=?"); args += [dist, t]; c[2] = dist
            if alt is not None and (c[3] is None or alt > c[3]):
                sets.append("max_alt=?, max_alt_t=?"); args += [alt, t]; c[3] = alt
            if gs is not None and (c[4] is None or gs > c[4]):
                sets.append("max_gs=?, max_gs_t=?"); args += [gs, t]; c[4] = gs
            db.execute("UPDATE aircraft SET " + ", ".join(sets) + " WHERE hex=?", args + [hx])
            c[0], c[1] = t, day

        nv = int(new_visit)
        maxes = (" max_dist=MAX(COALESCE(max_dist, -1), COALESCE(excluded.max_dist, -1)),"
                 " max_alt=MAX(COALESCE(max_alt, -100000), COALESCE(excluded.max_alt, -100000)),"
                 " max_gs=MAX(COALESCE(max_gs, -1), COALESCE(excluded.max_gs, -1))")
        db.execute(
            "INSERT INTO seen_day (day, hex, first, last, visits, max_dist, max_alt, max_gs) VALUES (?,?,?,?,?,?,?,?)"
            " ON CONFLICT(day, hex) DO UPDATE SET last=excluded.last, visits=visits + excluded.visits," + maxes,
            (day, hx, t, t, nv, dist, alt, gs))
        db.execute(
            "INSERT INTO seen_hour (hour, hex, visits, max_dist, max_alt, max_gs) VALUES (?,?,?,?,?,?)"
            " ON CONFLICT(hour, hex) DO UPDATE SET visits=visits + excluded.visits," + maxes,
            (hour, hx, nv, dist, alt, gs))
        if flight:
            db.execute("INSERT OR IGNORE INTO flights (day, flight, hex) VALUES (?,?,?)", (day, flight, hx))
            db.execute("INSERT OR IGNORE INTO flights_hour (hour, flight, hex) VALUES (?,?,?)", (hour, flight, hx))
        if dist is not None and brg is not None and dist < 1000:
            sector = int(brg // SECTOR) % (360 // SECTOR)
            for d in (day, "all"):
                db.execute(
                    "INSERT INTO sectors (day, sector, max_dist, hex) VALUES (?,?,?,?)"
                    " ON CONFLICT(day, sector) DO UPDATE SET max_dist=excluded.max_dist, hex=excluded.hex"
                    " WHERE excluded.max_dist > max_dist", (d, sector, dist, hx))
            db.execute(
                "INSERT INTO sectors_hour (hour, sector, max_dist) VALUES (?,?,?)"
                " ON CONFLICT(hour, sector) DO UPDATE SET max_dist=excluded.max_dist WHERE excluded.max_dist > max_dist",
                (hour, sector, dist))
        if alt is not None:
            bucket = max(0, min(50, alt // 1000))
            db.execute("INSERT INTO alt_hist (day, bucket, n) VALUES (?,?,1) ON CONFLICT(day, bucket) DO UPDATE SET n=n+1", (day, bucket))
            db.execute("INSERT INTO alt_hour (hour, bucket, n) VALUES (?,?,1) ON CONFLICT(hour, bucket) DO UPDATE SET n=n+1", (hour, bucket))

    def commit(self):
        try:
            self.db.execute("COMMIT")
        except sqlite3.Error as e:
            self.log("aircraft log commit: %s" % e)
        if time.time() - self.last_prune > 6 * 3600:
            self.prune()
        self.db.execute("BEGIN")
        self.last_commit = time.time()

    def close(self):
        try:
            self.db.execute("COMMIT")
            self.db.close()
        except sqlite3.Error as e:
            self.log("aircraft log close: %s" % e)

    def prune(self):
        self.last_prune = time.time()
        old = day_of(time.time() - KEEP_DAYS * 86400)
        old_h = int(time.time() - KEEP_HOURLY_DAYS * 86400)
        db = self.db
        for table in ("seen_day", "flights", "alt_hist"):
            db.execute("DELETE FROM %s WHERE day < ?" % table, (old,))
        db.execute("DELETE FROM sectors WHERE day <> 'all' AND day < ?", (old,))
        for table in ("seen_hour", "flights_hour", "sectors_hour", "alt_hour"):
            db.execute("DELETE FROM %s WHERE hour < ?" % table, (old_h,))
        db.execute("DROP TABLE IF EXISTS hourly")  # replaced by seen_hour
        if len(self.cache) > 20000:
            self.cache.clear()

    # ---------------------------------------------------------- right now

    def current(self, limit=25):
        cur = []
        snap = self.snapshot
        if snap:
            for ac in snap["aircraft"]:
                if (num(ac.get("seen")) or 0) > STALE:
                    continue
                dist, brg = self._geo(ac)
                alt = ac.get("alt_baro")
                cur.append({
                    "hex": ac.get("hex"), "flight": (ac.get("flight") or "").strip() or None, "reg": ac.get("r"),
                    "type": ac.get("t"), "desc": ac.get("desc"), "alt": alt if isinstance(alt, (int, float, str)) else None,
                    "gs": num(ac.get("gs")), "dist": round(dist, 1) if dist is not None else None,
                    "dir": round(brg) if brg is not None else None, "rssi": num(ac.get("rssi")),
                    "mil": bool((num(ac.get("dbFlags")) or 0) & 1), "squawk": ac.get("squawk"),
                })
        cur.sort(key=lambda a: -(a["dist"] or -1))
        return {"count": len(cur), "with_pos": sum(1 for a in cur if a["dist"] is not None),
                "military": sum(1 for a in cur if a["mil"]), "list": cur[:limit] if limit else cur}


# ---------------------------------------------------------------- statistics for a time range
#
# Runs on its own read-only connection, so the web server can answer custom
# ranges while the collector keeps writing.

def open_reader(cfg):
    path = db_path(cfg)
    if not os.path.isfile(path):
        return None
    db = sqlite3.connect("file:%s?mode=ro" % path.replace("\\", "/"), uri=True, check_same_thread=False)
    db.execute("PRAGMA query_only=1")
    return db


def range_stats(db, t_from, t_to, now=None):
    now = now or time.time()
    t_to = min(t_to, now)
    t_from = max(0, min(t_from, t_to - 60))
    hourly = t_from >= now - (KEEP_HOURLY_DAYS - 1) * 86400

    def q(sql, args=()):
        return db.execute(sql, args).fetchall()

    def ac_row(r):
        return {"hex": r[0], "reg": r[1], "type": r[2], "desc": r[3], "flight": r[4]}

    if hourly:
        # nearest slot, so a range is right to within half a slot
        h0, h1 = int(round(t_from / SLOT) * SLOT), int(t_to)
        seen, fl, w, wa = "seen_hour", "flights_hour", "hour >= ? AND hour <= ?", (h0, h1)
    else:
        seen, fl, w, wa = "seen_day", "flights", "day >= ? AND day <= ?", (day_of(t_from), day_of(t_to))
    sw = "s." + w.replace(" AND ", " AND s.")

    out = {"from": int(t_from), "to": int(t_to), "detail": "hour" if hourly else "day"}
    out["unique"] = q("SELECT COUNT(DISTINCT hex) FROM %s WHERE %s" % (seen, w), wa)[0][0]
    out["new"] = q("SELECT COUNT(*) FROM aircraft WHERE first_seen >= ? AND first_seen <= ?", (int(t_from), int(t_to)))[0][0]
    out["visits"] = q("SELECT COALESCE(SUM(visits),0) FROM %s WHERE %s" % (seen, w), wa)[0][0]
    out["flights"] = q("SELECT COUNT(DISTINCT flight) FROM %s WHERE %s" % (fl, w), wa)[0][0]
    out["types_count"] = q("SELECT COUNT(DISTINCT a.type) FROM %s s JOIN aircraft a USING(hex) WHERE %s AND a.type IS NOT NULL AND a.type <> ''" % (seen, sw), wa)[0][0]
    out["military"] = q("SELECT COUNT(DISTINCT s.hex) FROM %s s JOIN aircraft a USING(hex) WHERE %s AND (a.flags & 1)" % (seen, sw), wa)[0][0]
    out["types"] = [{"type": r[0], "desc": r[1], "n": r[2]} for r in q(
        "SELECT a.type, MAX(a.descr), COUNT(DISTINCT s.hex) n FROM %s s JOIN aircraft a USING(hex)"
        " WHERE %s AND a.type IS NOT NULL AND a.type <> '' GROUP BY a.type ORDER BY n DESC LIMIT 15" % (seen, sw), wa)]
    out["operators"] = [{"op": r[0], "n": r[1], "flights": r[2]} for r in q(
        "SELECT substr(flight,1,3) op, COUNT(DISTINCT hex) n, COUNT(DISTINCT flight) f FROM %s"
        " WHERE %s AND flight GLOB '[A-Z][A-Z][A-Z][0-9]*' GROUP BY op ORDER BY n DESC LIMIT 15" % (fl, w), wa)]
    days_expr = "COUNT(DISTINCT date(s.hour, 'unixepoch', 'localtime'))" if hourly else "COUNT(*)"
    out["regulars"] = [dict(ac_row(r), days=r[5], visits=r[6]) for r in q(
        "SELECT s.hex, a.reg, a.type, a.descr, a.last_flight, %s d, SUM(s.visits) v FROM %s s JOIN aircraft a USING(hex)"
        " WHERE %s GROUP BY s.hex ORDER BY v DESC, d DESC LIMIT 15" % (days_expr, seen, sw), wa)]
    for key, col in (("furthest", "max_dist"), ("highest", "max_alt"), ("fastest", "max_gs")):
        out[key] = [dict(ac_row(r), value=r[5]) for r in q(
            "SELECT s.hex, a.reg, a.type, a.descr, a.last_flight, MAX(s.%s) m FROM %s s JOIN aircraft a USING(hex)"
            " WHERE %s AND s.%s > 0 GROUP BY s.hex ORDER BY m DESC LIMIT 10" % (col, seen, sw, col), wa)]
    out["newest"] = [dict(ac_row(r), first=r[5]) for r in q(
        "SELECT hex, reg, type, descr, last_flight, first_seen FROM aircraft WHERE first_seen >= ? AND first_seen <= ?"
        " ORDER BY first_seen DESC LIMIT 10", (int(t_from), int(t_to)))]
    out["rare"] = [dict(ac_row(r), last=r[5]) for r in q(
        "SELECT a.hex, a.reg, a.type, a.descr, a.last_flight, a.last_seen FROM aircraft a"
        " WHERE a.hex IN (SELECT DISTINCT hex FROM %s WHERE %s) AND a.type IN"
        " (SELECT type FROM aircraft WHERE type IS NOT NULL AND type <> '' GROUP BY type HAVING COUNT(*) = 1)"
        " ORDER BY a.last_seen DESC LIMIT 10" % (seen, w), wa)]
    out["military_list"] = [dict(ac_row(r), last=r[5]) for r in q(
        "SELECT a.hex, a.reg, a.type, a.descr, a.last_flight, a.last_seen FROM aircraft a"
        " WHERE (a.flags & 1) AND a.hex IN (SELECT DISTINCT hex FROM %s WHERE %s) ORDER BY a.last_seen DESC LIMIT 10" % (seen, w), wa)]

    if hourly:
        rows = q("SELECT sector, MAX(max_dist) FROM sectors_hour WHERE %s GROUP BY sector" % w, wa)
        alts = q("SELECT bucket, SUM(n) FROM alt_hour WHERE %s GROUP BY bucket" % w, wa)
    else:
        rows = q("SELECT sector, MAX(max_dist) FROM sectors WHERE day <> 'all' AND %s GROUP BY sector" % w, wa)
        alts = q("SELECT bucket, SUM(n) FROM alt_hist WHERE %s GROUP BY bucket" % w, wa)
    out["sectors"] = {str(r[0]): round(r[1], 1) for r in rows}
    out["sectors_all"] = {str(r[0]): round(r[1], 1) for r in q("SELECT sector, max_dist FROM sectors WHERE day = 'all'")}
    out["altitudes"] = {str(r[0]): r[1] for r in alts}

    # aircraft over time, in bins that suit the range
    span = t_to - t_from
    if hourly and span <= 3 * 86400:
        unit, size = "hour", 3600
        bins = q("SELECT hour - hour %% 3600 k, COUNT(DISTINCT hex) FROM seen_hour WHERE %s GROUP BY k ORDER BY k" % w, wa)
        new = dict(q("SELECT first_seen - first_seen % 3600, COUNT(*) FROM aircraft WHERE first_seen >= ? AND first_seen <= ? GROUP BY 1",
                     (int(t_from), int(t_to))))
        out["series"] = {"unit": unit, "bins": [{"t": r[0], "unique": r[1], "new": new.get(r[0], 0)} for r in bins]}
    else:
        bins = q("SELECT day, COUNT(*) FROM seen_day WHERE day >= ? AND day <= ? GROUP BY day ORDER BY day",
                 (day_of(t_from + 86399), day_of(t_to)))  # whole days only, plus today
        nkey = "date(first_seen, 'unixepoch', 'localtime')"
        new = dict(q("SELECT %s, COUNT(*) FROM aircraft WHERE first_seen >= ? AND first_seen <= ? GROUP BY 1" % nkey, (int(t_from), int(t_to))))
        out["series"] = {"unit": "day",
                         "bins": [{"day": r[0], "unique": r[1], "new": new.get(r[0], 0)} for r in bins]}

    # time of day: average different aircraft per hour of day in the range, against the last 4 weeks
    if hourly:
        def by_hour(a, b):
            rows = q("SELECT hour - hour % 3600 k, COUNT(DISTINCT hex) FROM seen_hour WHERE hour >= ? AND hour <= ? GROUP BY k", (a, b))
            tot, cnt = [0.0] * 24, [0] * 24
            for h, n in rows:
                lh = time.localtime(h).tm_hour
                tot[lh] += n
                cnt[lh] += 1
            return {str(i): round(tot[i] / cnt[i], 1) for i in range(24) if cnt[i]}
        out["by_hour"] = by_hour(h0, h1)
        out["by_hour_typical"] = by_hour(int(now - 28 * 86400), int(now))
    out["since"] = q("SELECT MIN(first_seen) FROM aircraft")[0][0]
    out["logged"] = q("SELECT COUNT(*) FROM aircraft")[0][0]
    return out
