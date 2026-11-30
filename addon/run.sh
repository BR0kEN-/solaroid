#!/usr/bin/with-contenv bashio

set -e

export SOLAROID_DASHBOARD_PORT="$(bashio::app.ingress_port)"

exec python3 -m solaroid.main
