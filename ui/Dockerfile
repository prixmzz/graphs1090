FROM python:3.13-slim

# rrdtool reads graphs1090's data, tzdata makes "per day" follow your time zone
RUN apt-get update \
    && apt-get install -y --no-install-recommends rrdtool tzdata \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY graphs1090-ui.py aircraft_log.py api.py version ./
COPY html ./html

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1

# the aircraft log database
VOLUME /var/lib/graphs1090-ui
EXPOSE 8542

HEALTHCHECK --interval=60s --timeout=5s --start-period=30s \
    CMD ["python3", "-c", "import os, urllib.request as u; u.urlopen('http://127.0.0.1:%s/api/status' % (os.environ.get('HTTP_PORT') or 8542), timeout=4)"]

CMD ["python3", "/app/graphs1090-ui.py", "daemon"]
