#!/bin/bash
# graphs1090-ui installer
#
#   sudo bash -c "$(curl -L -o - https://github.com/prixmzz/graphs1090/raw/master/ui/install.sh)"
#
# Installs the interactive graphs page next to graphs1090. graphs1090 itself is
# not touched: this only reads the collectd RRD files it maintains.

set -e
trap 'echo "[ERROR] line $LINENO: $BASH_COMMAND"' ERR

REPO="${REPO:-https://github.com/prixmzz/graphs1090}"
BRANCH="${BRANCH:-master}"
IPATH=/usr/share/graphs1090-ui
SERVICE=graphs1090-ui

if [[ $EUID -ne 0 ]]; then
    echo "Please run as root, for example: sudo bash install.sh"
    exit 1
fi

echo "------------------"
echo "Installing graphs1090-ui"

# ---- dependencies
missing=""
command -v python3 &>/dev/null || missing+=" python3"
command -v rrdtool &>/dev/null || missing+=" rrdtool"
if [[ -n "$missing" ]]; then
    echo "Installing:$missing"
    apt-get update -qq || true
    apt-get install -y --no-install-recommends --no-install-suggests $missing
fi
if ! command -v git &>/dev/null && ! command -v unzip &>/dev/null; then
    apt-get install -y --no-install-recommends --no-install-suggests git || true
fi

# ---- get the files: use this checkout if the script runs from one, else download
SRC=""
here="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || true)"
if [[ -n "$here" && -f "$here/graphs1090-ui.py" && -d "$here/html" ]]; then
    SRC="$here"
else
    tmp="$(mktemp -d /tmp/graphs1090-ui.XXXXXX)"
    trap 'rm -rf "$tmp"' EXIT
    if command -v git &>/dev/null && git clone -q --depth 1 --branch "$BRANCH" "$REPO" "$tmp/repo"; then
        SRC="$tmp/repo/ui"
    elif wget -q -O "$tmp/src.zip" "$REPO/archive/$BRANCH.zip" && unzip -q "$tmp/src.zip" -d "$tmp"; then
        SRC="$(ls -d "$tmp"/*/ui | head -1)"
    fi
    if [[ -z "$SRC" || ! -f "$SRC/graphs1090-ui.py" ]]; then
        echo "Could not download graphs1090-ui from $REPO ($BRANCH). Check the network and try again."
        exit 1
    fi
fi

# ---- install files
mkdir -p "$IPATH"
rm -rf "$IPATH/html"
cp -r "$SRC/html" "$IPATH/html"
cp "$SRC/graphs1090-ui.py" "$SRC/aircraft_log.py" "$SRC/api.py" "$SRC/version" "$SRC/nginx-graphs1090-ui.conf" "$SRC/uninstall.sh" "$IPATH/"
cp "$SRC/default" "$IPATH/default-config"
chmod 644 "$IPATH/aircraft_log.py" "$IPATH/api.py"
chmod 755 "$IPATH/graphs1090-ui.py" "$IPATH/uninstall.sh"
if [[ ! -f /etc/default/graphs1090-ui ]]; then
    cp "$SRC/default" /etc/default/graphs1090-ui
fi

cp "$SRC/graphs1090-ui.service" /lib/systemd/system/$SERVICE.service
systemctl daemon-reload
systemctl enable $SERVICE &>/dev/null
systemctl restart $SERVICE

# ---- lighttpd (the web server most ADS-B images ship with)
lighttpd=no
if command -v lighttpd &>/dev/null; then
    if [[ -d /etc/lighttpd/conf.d && ! -d /etc/lighttpd/conf-enabled && ! -d /etc/lighttpd/conf-available ]]; then
        ln -snf /etc/lighttpd/conf.d /etc/lighttpd/conf-enabled
        mkdir -p /etc/lighttpd/conf-available
    fi
    if [[ -d /etc/lighttpd/conf-enabled && -d /etc/lighttpd/conf-available ]]; then
        cp "$SRC/89-graphs1090-ui.conf" /etc/lighttpd/conf-available/
        ln -snf /etc/lighttpd/conf-available/89-graphs1090-ui.conf /etc/lighttpd/conf-enabled/89-graphs1090-ui.conf
        if ! grep -qs -E '^[^#]*"mod_alias"' /etc/lighttpd/lighttpd.conf /etc/lighttpd/conf-enabled/* /etc/lighttpd/external.conf; then
            echo 'server.modules += ( "mod_alias" )' > /etc/lighttpd/conf-available/07-mod_alias.conf
            ln -snf /etc/lighttpd/conf-available/07-mod_alias.conf /etc/lighttpd/conf-enabled/07-mod_alias.conf
        fi
        if lighttpd -tt -f /etc/lighttpd/lighttpd.conf &>/dev/null; then
            systemctl restart lighttpd && lighttpd=yes || true
        else
            echo "lighttpd config test failed, removing the graphs1090-ui lighttpd config again"
            rm -f /etc/lighttpd/conf-enabled/89-graphs1090-ui.conf
        fi
    fi
fi

# ---- checks and summary
DB=""
for d in /run/collectd /var/lib/collectd/rrd /run/adsb-feeder-ultrafeeder/collectd \
         /opt/adsb/config/ultrafeeder/graphs1090/rrd /opt/adsb/ultrafeeder/graphs1090/rrd /opt/adsb/ultrafeeder/collectd/rrd; do
    if [[ -d "$d/localhost" ]]; then DB="$d"; break; fi
done
ip="$(ip route get 1.2.3.4 2>/dev/null | grep -m1 -o -P 'src \K[0-9.]*' || hostname -I | awk '{print $1}')"
port="$(grep -E '^HTTP_PORT=' /etc/default/graphs1090-ui | tail -1 | cut -d= -f2 | tr -d '"'"'"' ')"

echo "------------------"
if [[ -z "$DB" ]]; then
    echo "WARNING: no collectd data found (looked in /run/collectd, /var/lib/collectd/rrd and the ultrafeeder / adsb.im folders)."
    echo "If graphs1090 runs in Docker, set RRD_DIR in /etc/default/graphs1090-ui to the host folder of its /var/lib/collectd/rrd."
    echo "graphs1090-ui shows the data graphs1090 collects, install graphs1090 first:"
    echo '  sudo bash -c "$(curl -L -o - https://github.com/wiedehopf/graphs1090/raw/master/install.sh)"'
    echo "------------------"
fi
if ! systemctl is-active --quiet $SERVICE; then
    echo "The $SERVICE service did not start. Log:"
    journalctl -u $SERVICE --no-pager -n 20 || true
    exit 1
fi

echo "graphs1090-ui $(head -1 "$IPATH/version") installed. The first data appears within a minute."
if [[ -n "$port" && "$port" != "0" ]]; then
    echo "  http://$ip:$port/"
fi
if [[ $lighttpd == yes ]]; then
    echo "  http://$ip/graphs1090-ui/"
fi
if command -v nginx &>/dev/null; then
    echo "nginx: to serve it at /graphs1090-ui/, add this to your server { } block:"
    echo "  include $IPATH/nginx-graphs1090-ui.conf;"
fi
echo "The classic graphs1090 page keeps working as before."
echo "Settings: /etc/default/graphs1090-ui   Uninstall: sudo $IPATH/uninstall.sh"
echo "------------------"
