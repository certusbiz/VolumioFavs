#!/bin/bash

echo "Installing VolumioFavs (volumio_favs) plugin..."

PLUGIN_DIR="/data/plugins/music_service/volumio_favs"
DATA_DIR="/data/configuration/music_service/volumio_favs"

mkdir -p "$DATA_DIR"
chown -R volumio:volumio "$DATA_DIR"

if [ -d "$PLUGIN_DIR" ] && [ ! -d "$PLUGIN_DIR/node_modules" ]; then
    cd "$PLUGIN_DIR" && npm install --omit=dev --no-audit --no-fund
fi

echo "plugininstallend"
