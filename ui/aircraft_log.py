"""
Aircraft log for graphs1090-ui.

graphs1090's RRD files only hold totals (aircraft now, messages per second...).
Everything per aircraft (types, operators, how often an aircraft comes back,
records, range per direction) comes from the decoder's aircraft.json, which this
module polls and condenses into a small SQLite database.

Writes are batched: one commit per minute, so an SD card is not worn down.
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
KEEP_DAYS = 400         # daily detail kept this long (all-time totals forever)
KEEP_HOURLY_DAYS = 35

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
CREATE TABLE IF NOT EXISTS flights (day TEXT, flight TEXT, hex TEXT, PRIMARY KEY (day, flight, hex)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sectors (day TEXT, sector INTEGER, max_dist REAL, hex TEXT, PRIMARY KEY (day, sector)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS alt_hist (day TEXT, bucket INTEGER, n INTEGER, PRIMARY KEY (day, bucket)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS hourly (day TEXT, hour INTEGER, hex TEXT, PRIMARY KEY (day, hour, hex)) WITHOUT ROWID;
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


class AircraftLog:
    def __init__(self, cfg, log):
        self.log = log
        self.cfg = cfg
        state = cfg.get("STATE_DIR") or "/var/lib/graphs1090-ui"
        os.makedirs(state, exist_ok=True)
        self.db = sqlite3.connect(os.path.join(state, "aircraft.db"), isolation_level=None)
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
        if time.time() - self.last_commit >= 60:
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
        hour = time.localtime(t).tm_hour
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
            if row is None:
                db.execute(
                    "INSERT INTO aircraft (hex, reg, type, descr, ownop, flags, category, first_seen, last_seen, visits, days,"
                    " last_day, last_flight, max_dist, max_dist_t, max_alt, max_alt_t, max_gs, max_gs_t)"
                    " VALUES (?,?,?,?,?,?,?,?,?,1,1,?,?,?,?,?,?,?,?)",
                    (hx,) + info + (t, t, day, flight, dist, t if dist is not None else None,
                                    alt, t if alt is not None else None, gs, t if gs is not None else None))
                self.cache[hx] = [t, day, dist, alt, gs]
                c = None
            else:
                c = self.cache[hx] = list(row)
        if c is not None:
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
            prev_seen = c[0]
            c[0], c[1] = t, day
        else:
            prev_seen = None

        db.execute(
            "INSERT INTO seen_day (day, hex, first, last, visits, max_dist, max_alt, max_gs) VALUES (?,?,?,?,1,?,?,?)"
            " ON CONFLICT(day, hex) DO UPDATE SET last=excluded.last,"
            " visits=visits + (CASE WHEN excluded.last - last > ? THEN 1 ELSE 0 END),"
            " max_dist=MAX(COALESCE(max_dist, -1), COALESCE(excluded.max_dist, -1)),"
            " max_alt=MAX(COALESCE(max_alt, -100000), COALESCE(excluded.max_alt, -100000)),"
            " max_gs=MAX(COALESCE(max_gs, -1), COALESCE(excluded.max_gs, -1))",
            (day, hx, t, t, dist, alt, gs, SESSION_GAP))
        db.execute("INSERT OR IGNORE INTO hourly (day, hour, hex) VALUES (?,?,?)", (day, hour, hx))
        if flight:
            db.execute("INSERT OR IGNORE INTO flights (day, flight, hex) VALUES (?,?,?)", (day, flight, hx))
        if dist is not None and brg is not None and dist < 1000:
            sector = int(brg // SECTOR) % (360 // SECTOR)
            for d in (day, "all"):
                db.execute(
                    "INSERT INTO sectors (day, sector, max_dist, hex) VALUES (?,?,?,?)"
                    " ON CONFLICT(day, sector) DO UPDATE SET max_dist=excluded.max_dist, hex=excluded.hex"
                    " WHERE excluded.max_dist > max_dist", (d, sector, dist, hx))
        if alt is not None:
            bucket = max(0, min(50, alt // 1000))
            db.execute("INSERT INTO alt_hist (day, bucket, n) VALUES (?,?,1)"
                       " ON CONFLICT(day, bucket) DO UPDATE SET n=n+1", (day, bucket))

    def commit(self):
        try:
            self.db.execute("COMMIT")
        except sqlite3.Error as e:
            self.log("aircraft log commit: %s" % e)
        if time.time() - self.last_prune > 6 * 3600:
            self.prune()
        self.db.execute("BEGIN")
        self.last_commit = time.time()

    def prune(self):
        self.last_prune = time.time()
        old = day_of(time.time() - KEEP_DAYS * 86400)
        old_h = day_of(time.time() - KEEP_HOURLY_DAYS * 86400)
        db = self.db
        db.execute("DELETE FROM seen_day WHERE day < ?", (old,))
        db.execute("DELETE FROM flights WHERE day < ?", (old,))
        db.execute("DELETE FROM alt_hist WHERE day < ?", (old,))
        db.execute("DELETE FROM sectors WHERE day <> 'all' AND day < ?", (old,))
        db.execute("DELETE FROM hourly WHERE day < ?", (old_h,))
        # forget the cache now and then so it cannot grow forever
        if len(self.cache) > 20000:
            self.cache.clear()

    # ---------------------------------------------------------- statistics

    def stats(self):
        db = self.db
        now = time.time()
        today = day_of(now)
        windows = {
            "today": (today, int(time.mktime(time.strptime(today, "%Y-%m-%d")))),
            "7d": (day_of(now - 6 * 86400), int(now - 7 * 86400)),
            "30d": (day_of(now - 29 * 86400), int(now - 30 * 86400)),
            "all": ("0000-00-00", 0),
        }
        out = {"generated": int(now), "source": self.json_dir, "receiver": bool(self.receiver), "windows": {}}

        def q(sql, args=()):
            return db.execute(sql, args).fetchall()

        def ac_row(r):
            return {"hex": r[0], "reg": r[1], "type": r[2], "desc": r[3], "flight": r[4]}

        for name, (cut_day, cut_t) in windows.items():
            w = {}
            if name == "all":
                w["unique"] = q("SELECT COUNT(*) FROM aircraft")[0][0]
                w["new"] = w["unique"]
            else:
                w["unique"] = q("SELECT COUNT(DISTINCT hex) FROM seen_day WHERE day >= ?", (cut_day,))[0][0]
                w["new"] = q("SELECT COUNT(*) FROM aircraft WHERE first_seen >= ?", (cut_t,))[0][0]
            w["types_count"] = q("SELECT COUNT(DISTINCT a.type) FROM seen_day s JOIN aircraft a USING(hex) WHERE s.day >= ? AND a.type IS NOT NULL AND a.type <> ''", (cut_day,))[0][0]
            w["visits"] = q("SELECT COALESCE(SUM(visits),0) FROM seen_day WHERE day >= ?", (cut_day,))[0][0]
            w["flights"] = q("SELECT COUNT(DISTINCT flight) FROM flights WHERE day >= ?", (cut_day,))[0][0]
            w["military"] = q("SELECT COUNT(DISTINCT s.hex) FROM seen_day s JOIN aircraft a USING(hex) WHERE s.day >= ? AND (a.flags & 1)", (cut_day,))[0][0]
            w["types"] = [{"type": r[0], "desc": r[1], "n": r[2]} for r in q(
                "SELECT a.type, MAX(a.descr), COUNT(DISTINCT s.hex) n FROM seen_day s JOIN aircraft a USING(hex)"
                " WHERE s.day >= ? AND a.type IS NOT NULL AND a.type <> '' GROUP BY a.type ORDER BY n DESC LIMIT 15", (cut_day,))]
            w["operators"] = [{"op": r[0], "n": r[1], "flights": r[2]} for r in q(
                "SELECT substr(flight,1,3) op, COUNT(DISTINCT hex) n, COUNT(DISTINCT flight) f FROM flights"
                " WHERE day >= ? AND flight GLOB '[A-Z][A-Z][A-Z][0-9]*' GROUP BY op ORDER BY n DESC LIMIT 15", (cut_day,))]
            w["regulars"] = [dict(ac_row(r), days=r[5], visits=r[6]) for r in q(
                "SELECT s.hex, a.reg, a.type, a.descr, a.last_flight, COUNT(*) d, SUM(s.visits) v FROM seen_day s JOIN aircraft a USING(hex)"
                " WHERE s.day >= ? GROUP BY s.hex ORDER BY v DESC, d DESC LIMIT 15", (cut_day,))]
            for key, col in (("furthest", "max_dist"), ("highest", "max_alt"), ("fastest", "max_gs")):
                w[key] = [dict(ac_row(r), value=r[5]) for r in q(
                    "SELECT s.hex, a.reg, a.type, a.descr, a.last_flight, MAX(s.%s) m FROM seen_day s JOIN aircraft a USING(hex)"
                    " WHERE s.day >= ? AND s.%s > 0 GROUP BY s.hex ORDER BY m DESC LIMIT 10" % (col, col), (cut_day,))]
            w["newest"] = [dict(ac_row(r), first=r[5]) for r in q(
                "SELECT hex, reg, type, descr, last_flight, first_seen FROM aircraft WHERE first_seen >= ? ORDER BY first_seen DESC LIMIT 10", (cut_t,))]
            w["rare"] = [dict(ac_row(r), last=r[5]) for r in q(
                "SELECT hex, reg, type, descr, last_flight, last_seen FROM aircraft WHERE last_seen >= ? AND type IN"
                " (SELECT type FROM aircraft WHERE type IS NOT NULL AND type <> '' GROUP BY type HAVING COUNT(*) = 1)"
                " ORDER BY last_seen DESC LIMIT 10", (cut_t,))]
            w["military_list"] = [dict(ac_row(r), last=r[5]) for r in q(
                "SELECT hex, reg, type, descr, last_flight, last_seen FROM aircraft WHERE last_seen >= ? AND (flags & 1)"
                " ORDER BY last_seen DESC LIMIT 10", (cut_t,))]
            sec_day = "all" if name == "all" else None
            if sec_day:
                rows = q("SELECT sector, max_dist FROM sectors WHERE day = 'all'")
            else:
                rows = q("SELECT sector, MAX(max_dist) FROM sectors WHERE day <> 'all' AND day >= ? GROUP BY sector", (cut_day,))
            w["sectors"] = {str(r[0]): round(r[1], 1) for r in rows}
            w["altitudes"] = {str(r[0]): r[1] for r in q(
                "SELECT bucket, SUM(n) FROM alt_hist WHERE day >= ? GROUP BY bucket", (cut_day,))}
            out["windows"][name] = w

        out["daily"] = [{"day": r[0], "unique": r[1]} for r in q(
            "SELECT day, COUNT(*) FROM seen_day WHERE day >= ? GROUP BY day ORDER BY day", (day_of(now - 89 * 86400),))]
        new_by_day = dict(q("SELECT date(first_seen, 'unixepoch', 'localtime') d, COUNT(*) FROM aircraft WHERE first_seen >= ? GROUP BY d",
                            (int(now - 90 * 86400),)))
        for d in out["daily"]:
            d["new"] = new_by_day.get(d["day"], 0)
        out["hourly_today"] = {str(r[0]): r[1] for r in q("SELECT hour, COUNT(*) FROM hourly WHERE day = ? GROUP BY hour", (today,))}
        out["hourly_typical"] = {str(r[0]): round(r[1], 1) for r in q(
            "SELECT hour, COUNT(*) * 1.0 / COUNT(DISTINCT day) FROM hourly WHERE day < ? AND day >= ? GROUP BY hour",
            (today, day_of(now - 28 * 86400)))}
        first = q("SELECT MIN(first_seen) FROM aircraft")[0][0]
        out["since"] = first

        # right now, from the latest aircraft.json
        cur = []
        if self.snapshot:
            for ac in self.snapshot["aircraft"]:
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
        out["now"] = {"count": len(cur), "with_pos": sum(1 for a in cur if a["dist"] is not None),
                      "military": sum(1 for a in cur if a["mil"]), "list": cur[:25]}
        return out
