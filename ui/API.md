# graphs1090-ui API

The built-in web server (port 8542 by default) has a read-only API for
dashboards, scripts and home automation. Every endpoint:

- answers `GET` only,
- returns JSON unless you ask for `format=csv`,
- sends `Access-Control-Allow-Origin: *`, so a page on another site can call it,
- returns errors as `{"error": "message"}` with a 4xx or 5xx status.

The API is only on the built-in server. The lighttpd and nginx paths serve the
page and its static data files, not the API.

Base URL in the examples: `http://<your-pi>:8542`

## Time ranges

Endpoints that take a range accept either:

- `range=` one of `1h`, `2h`, `6h`, `12h`, `24h`, `48h`, `7d`, `30d`, `1y`, `all`
- `from=` and `to=` as unix timestamps in seconds

With neither, the last 24 hours are used.

## `GET /api`

Lists the endpoints.

## `GET /api/status`

Service health.

```json
{
  "version": "1.0.0",
  "now": 1795872000,
  "last_update": 1795871985,
  "age_seconds": 15,
  "rrd_dir": "/run/collectd/localhost",
  "groups": {"adsb": 33, "system": 26},
  "tiers": [{"name": "2d", "step": 60, "span": 172800, "updated": 1795871985}],
  "aircraft_log": true,
  "aircraft_json": "/run/readsb"
}
```

`age_seconds` above a few minutes means graphs1090 or collectd stopped writing.

## `GET /api/series`

Time series from the graphs1090 RRD files: the same data the graphs use.

| parameter | meaning |
|---|---|
| `group` | `adsb` (default), `system`, `uat` or `airspy` |
| `range` / `from` + `to` | time range |
| `columns` | optional comma-separated list of series ids |
| `format` | `json` (default) or `csv` |

The resolution follows the range: 1 minute for up to 48 hours, then 3 min,
15 min, ~1.5 h, ~9 h and ~2 days for older data.

```
curl 'http://pi:8542/api/series?group=adsb&range=1h&columns=msg_local,ac_total'
```

```json
{
  "group": "adsb", "tier": "2d", "step": 60,
  "time": [1795868400, 1795868460],
  "series": {"msg_local": [812.4, 798.1], "ac_total": [64, 63]}
}
```

`null` means no data for that point. Useful series ids:

| id | meaning | unit |
|---|---|---|
| `msg_local` | messages decoded by the local receiver | per second |
| `msg_remote` | messages received over the network | per second |
| `msg_pos` | messages with a position | per second |
| `msg_strong` | messages louder than -3 dBFS | per second |
| `ac_total` | aircraft tracked | aircraft |
| `ac_pos` | aircraft with a position | aircraft |
| `ac_gps`, `ac_mlat`, `ac_tisb` | aircraft by position source | aircraft |
| `range_max`, `range_median` | distance to aircraft | metres |
| `sig_median`, `sig_peak`, `sig_noise` | signal levels | dBFS |
| `tracks_all`, `tracks_single` | tracks started | per second |
| `cpu_demod`, `cpu_reader`, `cpu_background` | decoder CPU | ms per second |
| `cpu_user`, `cpu_system`, `cpu_idle`, ... | system CPU (group `system`) | jiffies |
| `temp_cpu` | CPU temperature (group `system`) | raw, divide by TEMP_MULTIPLIER |
| `mem_used`, `mem_free`, ... | memory (group `system`) | bytes |
| `df_used`, `df_free` | disk space (group `system`) | bytes |

`/api/status` lists how many series each group has; `/api/series` without
`columns` returns them all.

## `GET /api/stats`

Aircraft statistics from the aircraft log for a range.

```
curl 'http://pi:8542/api/stats?range=24h'
```

Returns totals (`unique`, `new`, `types_count`, `flights`, `visits`,
`military`), leaderboards (`types`, `operators`, `regulars`, `furthest`,
`highest`, `fastest`), lists (`newest`, `rare`, `military_list`), `altitudes`
(time per 1000 ft band), `series` (aircraft per hour/day/week) and, for ranges
within the last 90 days, `by_hour` and `by_hour_typical`. Distances are nautical
miles, altitudes feet, speeds knots, times unix seconds.

## `GET /api/now`

Aircraft heard in the last minute, furthest first.

```
curl 'http://pi:8542/api/now?format=csv'
```

```json
{
  "count": 87, "with_pos": 80, "military": 1, "generated": 1795872000,
  "list": [{"hex": "406a3c", "flight": "BAW123", "reg": "G-ABCD", "type": "A320", "desc": "AIRBUS A-320",
            "alt": 36000, "gs": 448.2, "dist": 182.4, "dir": 231, "rssi": -21.4, "squawk": "4512", "mil": false}]
}
```

## `GET /api/aircraft`

Every aircraft in the log.

| parameter | meaning |
|---|---|
| `sort` | `last_seen` (default), `first_seen`, `visits`, `days`, `max_dist`, `max_alt`, `max_gs` |
| `limit` | number of rows; `0` for all (default 500, or all for CSV) |
| `format` | `json` (default) or `csv` |

Each aircraft has `hex`, `reg`, `type`, `descr`, `ownop`, `flags` (bit 1 =
military), `first_seen`, `last_seen`, `visits`, `days`, `last_flight`,
`max_dist`, `max_alt` and `max_gs`.

## `GET /api/aircraft/<hex>`

One aircraft by its ICAO address, with `days_seen` (up to 400 days, each with
visits and furthest distance) and `callsigns`.

```
curl 'http://pi:8542/api/aircraft/406a3c'
```

## Examples

Home Assistant REST sensor for aircraft tracked right now:

```yaml
sensor:
  - platform: rest
    name: Aircraft overhead
    resource: http://pi:8542/api/now
    value_template: "{{ value_json.count }}"
    scan_interval: 30
```

Messages in the last hour, with `jq`:

```
curl -s 'http://pi:8542/api/series?range=1h&columns=msg_local' | jq '[.series.msg_local[] | select(. != null)] | add / length'
```
