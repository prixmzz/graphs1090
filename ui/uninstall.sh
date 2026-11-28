#!/bin/bash
# removes graphs1090-ui. graphs1090 and its data are not touched.
if [[ $EUID -ne 0 ]]; then
    echo "Please run as root: sudo $0"
    exit 1
fi
systemctl disable --now graphs1090-ui &>/dev/null || true
rm -f /lib/systemd/system/graphs1090-ui.service
systemctl daemon-reload
if [[ -L /etc/lighttpd/conf-enabled/89-graphs1090-ui.conf || -f /etc/lighttpd/conf-available/89-graphs1090-ui.conf ]]; then
    rm -f /etc/lighttpd/conf-enabled/89-graphs1090-ui.conf /etc/lighttpd/conf-available/89-graphs1090-ui.conf
    systemctl restart lighttpd &>/dev/null || true
fi
rm -rf /usr/share/graphs1090-ui /run/graphs1090-ui
echo "graphs1090-ui removed. /etc/default/graphs1090-ui was kept; delete it by hand if you like."
echo "If you added the nginx include line, remove it from your nginx config."
