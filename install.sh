#!/bin/bash

echo "Installing VolFav (All Favorites) plugin..."

PLUGIN_DIR="/data/plugins/music_service/volfav"
DATA_DIR="/data/configuration/music_service/volfav"

mkdir -p "$DATA_DIR"
chown -R volumio:volumio "$DATA_DIR"

if [ -d "$PLUGIN_DIR" ] && [ ! -d "$PLUGIN_DIR/node_modules" ]; then
    cd "$PLUGIN_DIR" && npm install --omit=dev --no-audit --no-fund
fi

echo "plugininstallend"
