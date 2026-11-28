# graphs1090-ui

An interactive page for your graphs1090 data. It runs **next to** graphs1090 as
its own service, and the classic graphs1090 page keeps working as before.

- Any time range from the last hour to all time, plus custom dates
- Drag across a chart to zoom in; finer detail loads automatically
- Hover for exact values; summary cards with trends
- An ⓘ panel on every chart explains what it shows, what each line means and
  which RRD file the data comes from
- Optional smoothing, light / dark theme, CSV download, full-screen charts

## Install

graphs1090 must already be installed (it collects the data). Then:

```
sudo bash -c "$(curl -L -o - https://github.com/prixmzz/graphs1090/raw/master/ui/install.sh)"
```

Open `http://<your-pi>:8542/`. If lighttpd is installed (most ADS-B images),
it is also at `http://<your-pi>/graphs1090-ui/`. For nginx, the installer prints
the one `include` line to add.

Run the same command again to update.

## How it works

The `graphs1090-ui` service (`graphs1090-ui.py daemon`) reads the collectd RRD
files graphs1090 maintains, using `rrdtool xport`. It only reads them, and
writes compact JSON to `/run/graphs1090-ui/`. It refreshes the recent data every
2 minutes and the long-term data less often:

| resolution | covers | refreshed |
|---|---|---|
| 1 min | 48 hours | every 2 min |
| 3 min | 8 days | every 6 min |
| 15 min | 32 days | every 30 min |
| ~1.5 h | 6 months | every 3 h |
| ~9 h | 3 years | every 12 h |
| ~2 days | 18 years | daily |

The same service runs a small built-in web server on port 8542, so no web
server setup is needed. Set `HTTP_PORT=0` to turn it off.

## Settings

`/etc/default/graphs1090-ui` (restart with `sudo systemctl restart graphs1090-ui`):

- `HTTP_PORT`, `HTTP_BIND`: the built-in web server
- `CLASSIC_URL`: where the header's "Classic" link points
- `RRD_DIR`: the collectd data folder (autodetected by default)

Units, page title and colour scheme come from graphs1090's own
`/etc/default/graphs1090` (`range=`, `fahrenheit=`, `WWW_HEADER=`, …).

## Uninstall

```
sudo /usr/share/graphs1090-ui/uninstall.sh
```
