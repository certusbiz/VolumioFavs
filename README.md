# VolumioFavs (`volumio_favs`) for Volumio 4

A Volumio 4 (Bookworm) `music_service` plugin that combines **favorite local/NAS albums, library folders, webradio stations, and songs** into a single top-level **Volumio Favs** entry in Volumio's Browse menu.

## Features
- **One-stop Browse Folder:** Shows favorite albums/library folders, webradio stations (`radio-favourites` + `my-web-radio`), and starred songs (`favourites`) together.
- **Native 3-Dot Menu Integration:** Adds **Add to Favorites** / **Remove from Favorites** (and the heart icon) directly to local/NAS albums and folders in Volumio's Music Library (via an in-memory runtime hook cleanly restored on stop/uninstall).
- **Tap-to-Play Albums:** Tapping an album plays the entire album immediately by default (or opens its tracklist if configured in Settings).
- **Configurable Layout & Sorting:**
  - Layout: **Grouped Sections**, **Flat Combined List**, or **Sub-folders**
  - Sort Order: **Alphabetical**, **Recently Added**, or **Native**
  - Individual toggles for every source + optional **Playlist Sync** (e.g., `Favorite Albums`)
- **Cover-Art Web Manager (`http://<volumio-ip>:3099`):** Browse your local/NAS albums (`albums://`) and library folders (`music-library`) with cover art, preview/play them, and star/unstar them in one click.

## Scope
Targeted at Volumio 4 (Bookworm) with local/NAS MPD music libraries and Web Radio. Tracks from streaming plugins appear if those plugins write to Volumio's local `/data/favourites/favourites` list.

## Installation on Volumio 4
Enable SSH on your Volumio device (`http://<volumio-ip>/dev`), copy `volumio_favs.zip`, and run:

```bash
mkdir -p /tmp/volumio_favs && python3 -m zipfile -e volumio_favs.zip /tmp/volumio_favs && cd /tmp/volumio_favs && volumio plugin install
```

## Development & Tests
```bash
npm test
```
