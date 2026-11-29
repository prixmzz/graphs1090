#!/usr/bin/env python3
"""
graphs1090-ui: interactive web view for graphs1090 data.

Runs next to graphs1090 without changing it. It reads the collectd RRD files
graphs1090 already maintains (read only, through `rrdtool xport`), writes
them as compact JSON into DATA_DIR, and optionally serves the web page and the
data itself on HTTP_PORT, so no web server setup is required.

usage:
    graphs1090-ui.py daemon        run forever (what the systemd service does)
    graphs1090-ui.py export all    export every tier once and exit
    graphs1090-ui.py export 2d 8d  export the named tiers once and exit
"""

import glob
import gzip
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
import xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

APP_DIR = os.path.dirname(os.path.abspath(__file__))
UI_CONFIG = os.environ.get("GRAPHS1090_UI_CONFIG", "/etc/default/graphs1090-ui")
G1090_CONFIG = os.environ.get("GRAPHS1090_CONFIG", "/etc/default/graphs1090")

# Resolution tiers, matching the RRAs collectd creates from graphs1090's
# collectd.conf (RRARows 3000, Interval 60):
#   60s x 50h, 180s x 8d, 900s x 32d, 5280s x 185d, 31980s x 3y, 192060s x 18y
# Each tier asks for slightly less than its RRA holds so rrdtool picks it.
TIERS = [
    # name, span seconds, step hint, refresh every N seconds
    ("2d", 2 * 86400, 60, 30),
    ("8d", 8 * 86400, 180, 120),
    ("32d", 32 * 86400, 900, 600),
    ("185d", 185 * 86400, 5280, 1800),
    ("1110d", 1110 * 86400, 31980, 3 * 3600),
    ("6660d", 6660 * 86400, 192060, 6 * 3600),
]
TIER_BY_NAME = {t[0]: t for t in TIERS}

DF_TYPES = (0, 4, 5, 11, 16, 17, 18, 19, 20, 21)


# ---------------------------------------------------------------- config

def read_shell_config(path):
    cfg = {}
    try:
        with open(path) as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                m = re.match(r"^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$", line)
                if not m:
                    continue
                key, val = m.group(1), m.group(2).strip()
                if val[:1] in ("'", '"'):
                    q = val[0]
                    end = val.find(q, 1)
                    val = val[1:end] if end > 0 else val[1:]
                else:
                    val = val.split("#", 1)[0].strip()
                cfg[key] = val
    except OSError:
        pass
    return cfg


# settings that can also be given as environment variables (Docker)
ENV_KEYS = {k: k for k in (
    "HTTP_PORT", "HTTP_BIND", "CLASSIC_URL", "DATA_DIR", "STATE_DIR", "RRD_DIR", "AIRCRAFT_DIR", "AIRCRAFT_LOG",
    "WWW_TITLE", "WWW_HEADER", "TEMP_MULTIPLIER", "HIDE_SYSTEM", "LAT", "LON")}
ENV_KEYS.update({"RANGE": "range", "FAHRENHEIT": "fahrenheit", "DISK": "disk"})


def load_config():
    """graphs1090's settings (units, title, ...), then our own file, then the environment."""
    cfg = read_shell_config(G1090_CONFIG)
    cfg.update({k: v for k, v in read_shell_config(UI_CONFIG).items() if v != ""})
    for env, key in ENV_KEYS.items():
        if os.environ.get(env):
            cfg[key] = os.environ[env]
    return cfg


def truthy(v):
    return str(v).strip().lower() in ("1", "true", "on", "enabled", "enable", "yes", "y", "ok", "always", "set")


def data_dir(cfg):
    return cfg.get("DATA_DIR") or "/run/graphs1090-ui"


# where collectd keeps the RRDs: a normal graphs1090 install first, then the
# host folders the ultrafeeder / adsb.im containers map their data to.
# Live copies in /run are preferred over the periodically saved ones on disk.
RRD_CANDIDATES = [
    "/run/collectd",
    "/var/lib/collectd/rrd",
    "/run/adsb-feeder-ultrafeeder/collectd",
    "/opt/adsb/config/ultrafeeder/graphs1090/rrd",
    "/opt/adsb/ultrafeeder/graphs1090/rrd",
    "/opt/adsb/ultrafeeder/collectd/rrd",
]


def db_dir(cfg):
    if cfg.get("RRD_DIR"):
        return cfg["RRD_DIR"]
    candidates = list(RRD_CANDIDATES)
    if cfg.get("DB"):
        candidates.insert(1, cfg["DB"])
    for d in candidates:
        if os.path.isdir(os.path.join(d, "localhost", "dump1090-localhost")):
            return d
    for d in candidates:
        if os.path.isdir(os.path.join(d, "localhost")):
            return d
    return cfg.get("DB") or "/var/lib/collectd/rrd"


def pick_disk(cfg, host):
    if cfg.get("disk"):
        return "disk-" + cfg["disk"]
    try:
        with open("/proc/diskstats") as f:
            stats = f.read()
        for name in ("mmcblk0", "mmcblk1", "sda", "hda", "nvme0n1"):
            if re.search(r"\s" + name + r"\s", stats):
                return "disk-" + name
    except OSError:
        pass
    found = sorted(glob.glob(os.path.join(host, "disk-*")))
    return os.path.basename(found[0]) if found else None


# ---------------------------------------------------------------- series

def series_spec(cfg, db):
    """Return {group: [(id, rrd path, ds, cf), ...]} for files that exist."""
    host = os.path.join(db, "localhost")
    d = os.path.join(host, "dump1090-localhost")

    def p(name):
        return os.path.join(d, name)

    adsb = [
        ("ac_total", p("dump1090_aircraft-recent.rrd"), "total", "AVERAGE"),
        ("ac_total_max", p("dump1090_aircraft-recent.rrd"), "total", "MAX"),
        ("ac_pos", p("dump1090_aircraft-recent.rrd"), "positions", "AVERAGE"),
        ("ac_mlat", p("dump1090_mlat-recent.rrd"), "value", "AVERAGE"),
        ("ac_tisb", p("dump1090_tisb-recent.rrd"), "value", "AVERAGE"),
        ("ac_gps", p("dump1090_gps-recent.rrd"), "value", "AVERAGE"),
        ("msg_local", p("dump1090_messages-local_accepted.rrd"), "value", "AVERAGE"),
        ("msg_remote", p("dump1090_messages-remote_accepted.rrd"), "value", "AVERAGE"),
        ("msg_local_max", p("dump1090_messages-local_accepted.rrd"), "value", "MAX"),
        ("msg_remote_max", p("dump1090_messages-remote_accepted.rrd"), "value", "MAX"),
        ("msg_strong", p("dump1090_messages-strong_signals.rrd"), "value", "AVERAGE"),
        ("msg_pos", p("dump1090_messages-positions.rrd"), "value", "AVERAGE"),
        ("msg_pos_max", p("dump1090_messages-positions.rrd"), "value", "MAX"),
        ("range_max", p("dump1090_range-max_range.rrd"), "value", "MAX"),
        ("range_max_avg", p("dump1090_range-max_range.rrd"), "value", "AVERAGE"),
        ("range_min", p("dump1090_range-minimum.rrd"), "value", "MIN"),
        ("range_q1", p("dump1090_range-quart1.rrd"), "value", "AVERAGE"),
        ("range_q3", p("dump1090_range-quart3.rrd"), "value", "AVERAGE"),
        ("range_median", p("dump1090_range-median.rrd"), "value", "AVERAGE"),
        ("sig_signal", p("dump1090_dbfs-signal.rrd"), "value", "AVERAGE"),
        ("sig_min", p("dump1090_dbfs-min_signal.rrd"), "value", "MIN"),
        ("sig_q1", p("dump1090_dbfs-quart1.rrd"), "value", "AVERAGE"),
        ("sig_q3", p("dump1090_dbfs-quart3.rrd"), "value", "AVERAGE"),
        ("sig_median", p("dump1090_dbfs-median.rrd"), "value", "AVERAGE"),
        ("sig_peak", p("dump1090_dbfs-peak_signal.rrd"), "value", "MAX"),
        ("sig_noise", p("dump1090_dbfs-noise.rrd"), "value", "AVERAGE"),
        ("cpu_demod", p("dump1090_cpu-demod.rrd"), "value", "AVERAGE"),
        ("cpu_reader", p("dump1090_cpu-reader.rrd"), "value", "AVERAGE"),
        ("cpu_background", p("dump1090_cpu-background.rrd"), "value", "AVERAGE"),
        ("cpu_airspy", p("dump1090_cpu-airspy.rrd"), "value", "AVERAGE"),
        ("tracks_all", p("dump1090_tracks-all.rrd"), "value", "AVERAGE"),
        ("tracks_single", p("dump1090_tracks-single_message.rrd"), "value", "AVERAGE"),
        ("gain", p("dump1090_misc-gain_db.rrd"), "value", "AVERAGE"),
    ]
    for df in DF_TYPES:
        adsb.append(("df_%d" % df, p("df_count_minute-%d.rrd" % df), "value", "AVERAGE"))

    uat = [
        ("ac_total", p("dump1090_aircraft-recent_978.rrd"), "total", "AVERAGE"),
        ("ac_total_max", p("dump1090_aircraft-recent_978.rrd"), "total", "MAX"),
        ("ac_pos", p("dump1090_aircraft-recent_978.rrd"), "positions", "AVERAGE"),
        ("ac_tisb", p("dump1090_tisb-recent_978.rrd"), "value", "AVERAGE"),
        ("ac_gps", p("dump1090_gps-recent_978.rrd"), "value", "AVERAGE"),
        ("msg", p("dump1090_messages-messages_978.rrd"), "value", "AVERAGE"),
        ("range_max", p("dump1090_range-max_range_978.rrd"), "value", "MAX"),
        ("range_max_avg", p("dump1090_range-max_range_978.rrd"), "value", "AVERAGE"),
        ("range_min", p("dump1090_range-minimum_978.rrd"), "value", "MIN"),
        ("range_q1", p("dump1090_range-quart1_978.rrd"), "value", "AVERAGE"),
        ("range_q3", p("dump1090_range-quart3_978.rrd"), "value", "AVERAGE"),
        ("range_median", p("dump1090_range-median_978.rrd"), "value", "AVERAGE"),
        ("sig_min", p("dump1090_dbfs-min_signal_978.rrd"), "value", "MIN"),
        ("sig_q1", p("dump1090_dbfs-quart1_978.rrd"), "value", "AVERAGE"),
        ("sig_q3", p("dump1090_dbfs-quart3_978.rrd"), "value", "AVERAGE"),
        ("sig_median", p("dump1090_dbfs-median_978.rrd"), "value", "AVERAGE"),
        ("sig_peak", p("dump1090_dbfs-peak_signal_978.rrd"), "value", "MAX"),
        ("gain", p("dump978_misc-gain_db.rrd"), "value", "AVERAGE"),
    ]

    airspy = []
    for m in ("rssi", "snr", "noise"):
        airspy += [
            (m + "_min", p("airspy_%s-min.rrd" % m), "value", "MIN"),
            (m + "_p5", p("airspy_%s-p5.rrd" % m), "value", "AVERAGE"),
            (m + "_q1", p("airspy_%s-q1.rrd" % m), "value", "AVERAGE"),
            (m + "_median", p("airspy_%s-median.rrd" % m), "value", "AVERAGE"),
            (m + "_q3", p("airspy_%s-q3.rrd" % m), "value", "AVERAGE"),
            (m + "_p95", p("airspy_%s-p95.rrd" % m), "value", "AVERAGE"),
            (m + "_max", p("airspy_%s-max.rrd" % m), "value", "MAX"),
        ]
    airspy += [
        ("lost_buffers", p("airspy_lost-lost_buffers.rrd"), "value", "AVERAGE"),
        ("aircraft_count", p("airspy_aircraft-max_aircraft_count.rrd"), "value", "AVERAGE"),
        ("gain", p("airspy_misc-gain.rrd"), "value", "AVERAGE"),
        ("preamble_filter", p("airspy_misc-preamble_filter.rrd"), "value", "AVERAGE"),
        ("samplerate", p("airspy_misc-samplerate.rrd"), "value", "AVERAGE"),
    ]

    system = []
    cpu = os.path.join(host, "aggregation-cpu-average")
    for s in ("idle", "interrupt", "nice", "softirq", "steal", "system", "user", "wait"):
        system.append(("cpu_" + s, os.path.join(cpu, "cpu-%s.rrd" % s), "value", "AVERAGE"))
    dfr = os.path.join(host, "df-root")
    for s in ("used", "reserved", "free"):
        system.append(("df_" + s, os.path.join(dfr, "df_complex-%s.rrd" % s), "value", "AVERAGE"))
    disk = pick_disk(cfg, host)
    if disk:
        dd = os.path.join(host, disk)
        system += [
            ("disk_ops_read", os.path.join(dd, "disk_ops.rrd"), "read", "AVERAGE"),
            ("disk_ops_write", os.path.join(dd, "disk_ops.rrd"), "write", "AVERAGE"),
            ("disk_bytes_read", os.path.join(dd, "disk_octets.rrd"), "read", "AVERAGE"),
            ("disk_bytes_write", os.path.join(dd, "disk_octets.rrd"), "write", "AVERAGE"),
        ]
    mem = os.path.join(host, "system_stats")
    for s in ("used", "buffers", "cached", "free"):
        system.append(("mem_" + s, os.path.join(mem, "memory-%s.rrd" % s), "value", "AVERAGE"))
    for iface_dir in sorted(glob.glob(os.path.join(host, "interface-*"))):
        iface = os.path.basename(iface_dir)[len("interface-"):]
        if iface == "lo" or not re.match(r"^[A-Za-z0-9_.-]+$", iface):
            continue
        f = os.path.join(iface_dir, "if_octets.rrd")
        system += [
            ("net_%s_rx" % iface, f, "rx", "AVERAGE"),
            ("net_%s_tx" % iface, f, "tx", "AVERAGE"),
        ]
    temp = os.path.join(host, "table-localhost")
    for name, base in (("temp_cpu", "gauge-cpu_temp.rrd"), ("temp_other", "gauge-other_temp1.rrd")):
        f = os.path.join(temp, base)
        system += [
            (name, f, "value", "AVERAGE"),
            (name + "_max", f, "value", "MAX"),
            (name + "_min", f, "value", "MIN"),
        ]

    groups = {"adsb": adsb, "uat": uat, "airspy": airspy, "system": system}
    if truthy(cfg.get("HIDE_SYSTEM", "no")):
        groups.pop("system")
    out = {}
    for g, items in groups.items():
        items = [it for it in items if os.path.isfile(it[1])]
        if g == "uat" and not any(it[0] == "msg" for it in items):
            continue
        if g == "airspy" and not any(it[0] == "samplerate" for it in items):
            continue
        if items:
            out[g] = items
    return out


# ---------------------------------------------------------------- export

def fmt(v):
    if v != v or v in (float("inf"), float("-inf")):  # NaN / inf
        return "null"
    if v == int(v) and abs(v) < 1e15:
        return str(int(v))
    return "%.5g" % v


def xport(items, span, step):
    args = ["rrdtool", "xport", "--start", "now-%d" % span, "--end", "now",
            "--step", str(step), "--maxrows", "10000"]
    for i, (sid, path, ds, cf) in enumerate(items):
        args.append("DEF:v%d=%s:%s:%s" % (i, path, ds, cf))
        args.append("XPORT:v%d:%s" % (i, sid))
    res = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
    if res.returncode != 0:
        raise RuntimeError(res.stderr.decode(errors="replace").strip())
    return parse_xport(res.stdout)


def parse_xport(xml_bytes):
    root = ET.fromstring(xml_bytes)
    meta = root.find("meta")
    step = int(meta.findtext("step"))
    start = int(meta.findtext("start"))
    legend = [e.text or "" for e in meta.find("legend")]
    cols = [[] for _ in legend]
    first_t = None
    for row in root.find("data"):
        t = row.findtext("t")
        if first_t is None and t is not None:
            first_t = int(t)
        for i, v in enumerate(row.findall("v")):
            try:
                cols[i].append(float(v.text))
            except (TypeError, ValueError):
                cols[i].append(float("nan"))
    if first_t is None:
        first_t = start + step
    return first_t, step, legend, cols


def write_atomic(path, data):
    tmp = path + ".tmp"
    mode = "wb" if isinstance(data, bytes) else "w"
    with open(tmp, mode) as f:
        f.write(data)
    os.replace(tmp, path)


def export_tier(out_dir, name, spec):
    _, span, step, _ = TIER_BY_NAME[name]
    done = []
    for group, items in spec.items():
        try:
            t0, rstep, legend, cols = xport(items, span, step)
        except Exception as e:  # keep going with the other groups
            log("export %s/%s failed: %s" % (group, name, e))
            continue
        n = len(cols[0]) if cols else 0
        parts = ['"%s":[%s]' % (sid, ",".join(fmt(v) for v in col)) for sid, col in zip(legend, cols)]
        text = '{"tier":"%s","group":"%s","start":%d,"step":%d,"n":%d,"generated":%d,"cols":{%s}}' % (
            name, group, t0, rstep, n, int(time.time()), ",".join(parts))
        write_atomic(os.path.join(out_dir, "%s-%s.json" % (group, name)), text)
        done.append(group)
    return done


def write_manifest(out_dir, cfg, db, spec, updated):
    path = os.path.join(out_dir, "manifest.json")
    try:
        with open(path) as f:
            old = json.load(f)
    except (OSError, ValueError):
        old = {}
    tiers_old = {t["name"]: t for t in old.get("tiers", [])}
    tiers = []
    for name, span, step, every in TIERS:
        t = tiers_old.get(name, {"name": name, "updated": 0})
        t.update({"span": span, "step": step, "every": every})
        if name in updated:
            t["updated"] = int(time.time())
        tiers.append(t)
    version = ""
    try:
        with open(os.path.join(APP_DIR, "version")) as f:
            version = f.readline().strip()
    except OSError:
        pass
    host = os.path.join(db, "localhost")
    manifest = {
        "version": version,
        "generated": int(time.time()),
        "db": host,
        "groups": {g: [it[0] for it in items] for g, items in spec.items()},
        # where every series comes from, shown in the page's info panels
        "sources": {
            g: {it[0]: {"file": os.path.relpath(it[1], host).replace(os.sep, "/"), "ds": it[2], "cf": it[3]}
                for it in items}
            for g, items in spec.items()
        },
        "tiers": tiers,
        "config": {
            "title": cfg.get("WWW_TITLE") or "graphs1090",
            "header": cfg.get("WWW_HEADER") or "Performance Graphs",
            "colorscheme": cfg.get("colorscheme", "default"),
            "range": cfg.get("range", "nautical"),
            "fahrenheit": truthy(cfg.get("fahrenheit", "0")) or truthy(cfg.get("farenheit", "0")),
            "temp_multiplier": float(cfg.get("TEMP_MULTIPLIER") or 1000),
            "classic_url": cfg.get("CLASSIC_URL", "/graphs1090/"),
        },
    }
    write_atomic(path, json.dumps(manifest, separators=(",", ":")))


def export(names):
    cfg = load_config()
    out_dir = data_dir(cfg)
    os.makedirs(out_dir, exist_ok=True)
    db = db_dir(cfg)
    spec = series_spec(cfg, db)
    if not spec:
        log("no RRD files found under %s/localhost - is graphs1090 (collectd) installed and running?" % db)
    updated = set()
    for name in names:
        if spec and export_tier(out_dir, name, spec):
            updated.add(name)
    write_manifest(out_dir, cfg, db, spec, updated)
    return updated


# ---------------------------------------------------------------- web server

class Handler(BaseHTTPRequestHandler):
    server_version = "graphs1090-ui"
    html_dir = os.path.join(APP_DIR, "html")
    data_dir = "/run/graphs1090-ui"
    cfg = {}
    types = {".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
             ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".txt": "text/plain"}

    def log_message(self, *args):
        pass

    def do_HEAD(self):
        self.do_GET(head=True)

    alog = None

    def api(self, path, query, head):
        try:
            import api
            code, ctype, body = api.handle(path, query, {"data_dir": self.data_dir, "cfg": self.cfg, "alog": self.alog})
        except Exception as e:
            log("api %s failed: %s" % (path, e))
            code, ctype, body = 500, "application/json", b'{"error":"internal error"}'
        if ctype.startswith("application/json") and "gzip" in self.headers.get("Accept-Encoding", "") and len(body) > 2048:
            body, enc = gzip.compress(body, 5), "gzip"
        else:
            enc = None
        self.send_response(code)
        self.send_header("Content-Type", ctype.split("; name=")[0])
        if "; name=" in ctype:
            self.send_header("Content-Disposition", 'attachment; filename="%s"' % ctype.split("; name=")[1])
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        if enc:
            self.send_header("Content-Encoding", enc)
        self.end_headers()
        if not head:
            self.wfile.write(body)

    def do_GET(self, head=False):
        path, _, query = self.path.partition("?")
        if path == "/api" or path.startswith("/api/"):
            self.api(path, query, head)
            return
        if path == "/" or path == "":
            path = "/index.html"
        if path.startswith("/data/"):
            base, rel = self.data_dir, path[len("/data/"):]
        else:
            base, rel = self.html_dir, path.lstrip("/")
        full = os.path.realpath(os.path.join(base, rel))
        if not full.startswith(os.path.realpath(base) + os.sep) or not os.path.isfile(full):
            self.send_error(404)
            return
        try:
            with open(full, "rb") as f:
                body = f.read()
        except OSError:
            self.send_error(404)
            return
        ctype = self.types.get(os.path.splitext(full)[1], "application/octet-stream")
        gz = "gzip" in self.headers.get("Accept-Encoding", "") and ctype.split(";")[0] in (
            "application/json", "text/javascript", "text/css", "text/html")
        if gz:
            body = gzip.compress(body, 5)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        if gz:
            self.send_header("Content-Encoding", "gzip")
        self.end_headers()
        if not head:
            self.wfile.write(body)


def start_http(cfg, alog=None):
    port = str(cfg.get("HTTP_PORT", "8542")).strip()
    if not port or port == "0":
        return
    Handler.data_dir = data_dir(cfg)
    Handler.cfg = cfg
    Handler.alog = alog
    bind = cfg.get("HTTP_BIND", "0.0.0.0")
    try:
        srv = ThreadingHTTPServer((bind, int(port)), Handler)
    except OSError as e:
        log("could not open HTTP port %s: %s" % (port, e))
        return
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    log("serving on http://%s:%s/" % (bind, port))


# ---------------------------------------------------------------- main

def log(msg):
    sys.stderr.write("graphs1090-ui: %s\n" % msg)
    sys.stderr.flush()


def start_aircraft_log(cfg):
    if not truthy(cfg.get("AIRCRAFT_LOG", "yes")):
        return None
    try:
        if APP_DIR not in sys.path:
            sys.path.insert(0, APP_DIR)
        from aircraft_log import AircraftLog
        return AircraftLog(cfg, log)
    except Exception as e:
        log("aircraft log disabled: %s" % e)
        return None


# aircraft statistics for each range in the page's menu: (key, seconds, refresh every)
STAT_RANGES = [
    ("1h", 3600, 15), ("2h", 7200, 15), ("6h", 21600, 30), ("12h", 43200, 30), ("24h", 86400, 30),
    ("48h", 172800, 60), ("7d", 7 * 86400, 120), ("30d", 30 * 86400, 300), ("1y", 365 * 86400, 900), ("all", 0, 900),
]


def write_stats(cfg, alog, last):
    """Write data/acnow.json (aircraft right now) and data/acstats-<range>.json when due."""
    from aircraft_log import range_stats
    out_dir = data_dir(cfg)
    os.makedirs(out_dir, exist_ok=True)
    now = time.time()
    try:
        write_atomic(os.path.join(out_dir, "acnow.json"),
                     json.dumps(dict(alog.current(), generated=int(now), source=alog.json_dir), separators=(",", ":")))
    except Exception as e:
        log("aircraft now failed: %s" % e)
    for key, span, every in STAT_RANGES:
        if now - last.get(key, 0) < every:
            continue
        last[key] = now
        try:
            # the collector's own connection also sees rows not committed yet
            data = range_stats(alog.db, now - span if span else 0, now, now)
            data["range"] = key
            data["generated"] = int(now)
            write_atomic(os.path.join(out_dir, "acstats-%s.json" % key), json.dumps(data, separators=(",", ":")))
        except Exception as e:
            log("stats %s failed: %s" % (key, e))


def daemon():
    cfg = load_config()
    alog = start_aircraft_log(cfg)
    start_http(cfg, alog)

    def stop(signum, frame):
        raise SystemExit(0)
    signal.signal(signal.SIGTERM, stop)  # a container's first process ignores SIGTERM unless handled
    signal.signal(signal.SIGINT, stop)
    try:
        run(cfg, alog)
    finally:
        if alog:
            alog.close()


def run(cfg, alog):
    last = {}
    last_poll = last_stats = 0
    stat_last = {}
    while True:
        now = time.time()
        if alog and now - last_poll >= 5:
            last_poll = now
            try:
                alog.poll()
            except Exception as e:
                log("aircraft log poll failed: %s" % e)
        if alog and now - last_stats >= 5:
            last_stats = now
            write_stats(cfg, alog, stat_last)
        due = [t[0] for t in TIERS if now - last.get(t[0], 0) >= t[3]]
        if due:
            try:
                export(due)
            except Exception as e:  # never die, try again next round
                log("export failed: %s" % e)
            for name in due:
                last[name] = now
        time.sleep(1)


def main(argv):
    if not argv:
        print(__doc__)
        return 1
    if argv[0] == "daemon":
        daemon()
        return 0
    if argv[0] == "export":
        names = [t[0] for t in TIERS] if argv[1:2] in (["all"], []) else [a for a in argv[1:] if a in TIER_BY_NAME]
        export(names)
        return 0
    print(__doc__)
    return 1


if __name__ == "__main__":
    try:
        os.nice(19)
    except (AttributeError, OSError):
        pass
    sys.exit(main(sys.argv[1:]))
