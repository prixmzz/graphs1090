# graphs1090-ui

An interactive page for your graphs1090 data. It runs **next to** graphs1090 as
its own service, and the classic graphs1090 page keeps working as before.

> **Warning: not optimised for SD cards or hard disk drives.** graphs1090-ui
> refreshes its data every few seconds and commits the aircraft log every 15
> seconds. That is fine on an SSD or NVMe drive, but it causes a lot of small
> writes that wear out SD cards and keep hard drives busy. If you run it on a
> Raspberry Pi with an SD card, expect a shorter card life.

- Tabs: Overview, Graphs, Aircraft and System
- A timeline strip for the time range: drag the window, pull its edges, or use the 1h to All buttons
- Drag across a chart to zoom in; finer detail loads automatically
- Aircraft statistics: total aircraft per day, most common types and airlines, most seen
  aircraft, furthest, highest and fastest, new and military aircraft, busiest hours
- Optional smoothing
- An ⓘ panel on every chart explains what it shows, what each line means and
  which RRD file the data comes from
- Light / dark theme, full-screen charts, Flightradar24 links on aircraft
- Export everything as CSV or JSON, and a public read-only [API](API.md)

## Install

graphs1090 must already be installed (it collects the data). Then:

```
sudo bash -c "$(curl -L -o - https://github.com/prixmzz/graphs1090/raw/master/ui/install.sh)"
```

Open `http://<your-pi>:8542/`. If lighttpd is installed (most ADS-B images),
it is also at `http://<your-pi>/graphs1090-ui/`. For nginx, the installer prints
the one `include` line to add.

Run the same command again to update.

## Run it in Docker instead

Use either this or the installer above, not both at once: they share port 8542
and the aircraft history.

If the installer version is running, stop it first:

```
sudo systemctl disable --now graphs1090-ui
```

Then:

```
mkdir -p ~/graphs1090-ui && cd ~/graphs1090-ui
curl -fsSLO https://github.com/prixmzz/graphs1090/raw/master/ui/docker-compose.yml
sudo docker compose up -d --build
```

The compose file is set up for the adsb.im image. For another setup, change the
folders under `volumes`, and set `TZ` to your time zone so days start at your
midnight. Settings go under `environment`. The aircraft history stays in
`/var/lib/graphs1090-ui`, so it carries over from the installer version.

Update:

```
sudo docker compose build --pull --no-cache && sudo docker compose up -d
```

Logs: `sudo docker compose logs -f`. Remove: `sudo docker compose down`.

## How it works

The `graphs1090-ui` service (`graphs1090-ui.py daemon`) reads the collectd RRD
files graphs1090 maintains, using `rrdtool xport`. It only reads them, and
writes compact JSON to `/run/graphs1090-ui/`. It refreshes the recent data every
30 seconds and the long-term data less often:

| resolution | covers | refreshed |
|---|---|---|
| 1 min | 48 hours | every 30 s |
| 3 min | 8 days | every 2 min |
| 15 min | 32 days | every 10 min |
| ~1.5 h | 6 months | every 30 min |
| ~9 h | 3 years | every 3 h |
| ~2 days | 18 years | every 6 h |

collectd itself only stores a new point once a minute, so the newest point is
at most about a minute and a half old.

For the Aircraft tab it also reads the decoder's `aircraft.json` every 5 seconds
and keeps a log in `/var/lib/graphs1090-ui/aircraft.db` (committed every 15 seconds).
Aircraft types and registrations need readsb with an aircraft database
(`--db-file`), which ultrafeeder and adsb.im images use.
Aircraft statistics follow the time range menu. Preset ranges are worked out every
15 seconds to 15 minutes depending on their length; custom ranges are calculated on request by the built-in web server
(port 8542). Ten-minute detail is kept for 90 days, daily detail for about two years.

The same service runs a small built-in web server on port 8542, so no web
server setup is needed. Set `HTTP_PORT=0` to turn it off.

## API

The built-in server has a read-only JSON / CSV API: status, time series,
aircraft statistics, aircraft right now and the full aircraft log. See
[API.md](API.md).

## Settings

`/etc/default/graphs1090-ui` (restart with `sudo systemctl restart graphs1090-ui`):

- `HTTP_PORT`, `HTTP_BIND`: the built-in web server
- `CLASSIC_URL`: where the header's "Classic" link points
- `RRD_DIR`: the collectd data folder (autodetected by default)
- `AIRCRAFT_LOG`: `no` turns the aircraft log off
- `AIRCRAFT_DIR`: the folder with `aircraft.json` (autodetected by default)

Units, page title and colour scheme come from graphs1090's own
`/etc/default/graphs1090` (`range=`, `fahrenheit=`, `WWW_HEADER=` and so on).

## Uninstall

```
sudo /usr/share/graphs1090-ui/uninstall.sh
```
