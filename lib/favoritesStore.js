'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_PATHS = {
  favouritesDir: '/data/favourites',
  playlistDir: '/data/playlist',
  starredAlbumsFile: '/data/configuration/music_service/volumio_favs/starred-albums.json'
};

const ALLOWED_ALBUM_PREFIXES = ['albums://', 'artists://', 'genres://', 'music-library/'];
const ALLOWED_BROWSE_ROOTS = new Set(['albums://', 'artists://', 'genres://', 'music-library']);

/**
 * Validate that a URI belongs to Volumio's library namespace and contains no control chars.
 */
function isValidAlbumOrFolderUri(uri, { allowRoots = false } = {}) {
  if (typeof uri !== 'string') {
    return false;
  }
  const clean = uri.trim();
  if (!clean || clean.length > 1024 || /[\x00-\x1f\x7f]/.test(clean)) {
    return false;
  }
  if (allowRoots && ALLOWED_BROWSE_ROOTS.has(clean)) {
    return true;
  }
  return ALLOWED_ALBUM_PREFIXES.some((prefix) => clean.startsWith(prefix));
}

/**
 * Safely read and parse a Volumio JSON list file.
 * Handles missing files, empty files, standard JSON arrays, and newline-delimited JSON.
 */
function readJsonListSafe(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      return [];
    }
    throw err;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }

  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed;
    }
    if (parsed && Array.isArray(parsed.items)) {
      return parsed.items;
    }
    return [];
  } catch (_) {
    // Some Volumio versions/tools write newline-delimited JSON objects or trailing commas.
    const normalized = trimmed.replace(/,\s*\]$/, ']');
    try {
      const parsed = JSON.parse(normalized);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      const lines = trimmed.split(/\r?\n/);
      const results = [];
      for (const line of lines) {
        const clean = line.trim().replace(/,$/, '');
        if (!clean || clean === '[' || clean === ']') {
          continue;
        }
        try {
          const obj = JSON.parse(clean);
          if (obj && typeof obj === 'object') {
            results.push(obj);
          }
        } catch (_) {
          // Skip unparseable lines rather than breaking the whole list.
        }
      }
      return results;
    }
  }
}

/**
 * Write JSON atomically using a temporary file and rename.
 */
function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Derive a readable album/folder title when Volumio provides an empty title (e.g. compilation albums).
 */
function resolveItemTitle(item) {
  if (item && item.title && String(item.title).trim()) {
    return String(item.title).trim();
  }
  if (item && item.name && String(item.name).trim()) {
    return String(item.name).trim();
  }
  if (item && item.album && String(item.album).trim()) {
    return String(item.album).trim();
  }
  if (item && item.albumart) {
    const match = /[?&]path=([^&]+)/.exec(String(item.albumart));
    if (match) {
      try {
        const decodedPath = decodeURIComponent(match[1]);
        const seg = decodedPath.split('/').filter(Boolean).pop();
        if (seg) return seg;
      } catch (_) {
        // Ignore malformed albumart query strings.
      }
    }
  }
  const uri = (item && item.uri) || '';
  const tail = uri.split('/').filter(Boolean).pop() || uri;
  try {
    return decodeURIComponent(tail) || uri;
  } catch (_) {
    return tail || uri;
  }
}

/**
 * Normalize an item loaded from Volumio favourites or starred-albums.json.
 */
function normalizeEntry(raw, kind, sourceTag) {
  if (!raw || typeof raw !== 'object' || !raw.uri) {
    return null;
  }

  const uri = String(raw.uri).trim();
  if (!uri) {
    return null;
  }

  const title = resolveItemTitle(raw);
  return {
    kind,
    service: raw.service || (kind === 'radio' ? 'webradio' : 'mpd'),
    uri,
    title: String(title),
    artist: raw.artist ? String(raw.artist) : '',
    album: raw.album ? String(raw.album) : '',
    albumart: raw.albumart ? String(raw.albumart) : '',
    icon: raw.icon ? String(raw.icon) : '',
    itemType:
      raw.itemType ||
      (kind === 'radio'
        ? sourceTag === 'my-web-radio'
          ? 'mywebradio'
          : 'webradio'
        : uri.startsWith('music-library/')
          ? 'folder'
          : kind),
    addedAt: raw.addedAt || null,
    source: sourceTag || kind
  };
}

/**
 * Deduplicate normalized items by URI, keeping the first occurrence.
 */
function deduplicateByUri(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item || !item.uri) {
      continue;
    }
    const key = item.uri.trim();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * Derive unique album entries from tracks inside a Volumio playlist.
 */
function deriveAlbumsFromPlaylist(entries) {
  const albums = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || !entry.uri) {
      continue;
    }
    const uri = String(entry.uri).trim();
    if (uri.startsWith('albums://') || entry.type === 'folder') {
      albums.push(
        normalizeEntry(
          {
            ...entry,
            service: entry.service || 'mpd',
            itemType: uri.startsWith('albums://') ? 'album' : 'folder'
          },
          'album',
          'playlist-sync'
        )
      );
      continue;
    }

    if (entry.album) {
      const artist = entry.artist ? String(entry.artist).trim() : '';
      const album = String(entry.album).trim();
      const albumUri = artist
        ? `albums://${encodeURIComponent(artist)}/${encodeURIComponent(album)}`
        : `albums:///${encodeURIComponent(album)}`;

      albums.push(
        normalizeEntry(
          {
            service: entry.service || 'mpd',
            uri: albumUri,
            title: album,
            artist,
            album,
            albumart: entry.albumart || '',
            itemType: 'album'
          },
          'album',
          'playlist-sync'
        )
      );
      continue;
    }

    if (uri.startsWith('music-library/')) {
      const folderUri = path.posix.dirname(uri);
      if (folderUri && folderUri !== '.' && folderUri !== 'music-library') {
        albums.push(
          normalizeEntry(
            {
              service: 'mpd',
              uri: folderUri,
              title: path.posix.basename(folderUri),
              albumart: entry.albumart || '',
              itemType: 'folder'
            },
            'album',
            'playlist-sync'
          )
        );
      }
    }
  }
  return deduplicateByUri(albums);
}

/**
 * Sort items according to configured sortOrder ('alpha' | 'recent' | 'native').
 */
function sortItems(items, sortOrder) {
  const list = items.slice();
  if (sortOrder === 'native') {
    return list;
  }

  if (sortOrder === 'recent') {
    // Entries with explicit addedAt timestamps sort newest-first; undated entries reverse native order.
    return list
      .map((item, idx) => ({ item, idx }))
      .sort((a, b) => {
        const ta = a.item.addedAt ? Date.parse(a.item.addedAt) : NaN;
        const tb = b.item.addedAt ? Date.parse(b.item.addedAt) : NaN;
        if (!Number.isNaN(ta) && !Number.isNaN(tb)) {
          return tb - ta;
        }
        if (!Number.isNaN(tb)) return 1;
        if (!Number.isNaN(ta)) return -1;
        return b.idx - a.idx;
      })
      .map((x) => x.item);
  }

  return list.sort((a, b) => {
    const titleCmp = a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
    if (titleCmp !== 0) {
      return titleCmp;
    }
    return (a.artist || '').localeCompare(b.artist || '', undefined, { sensitivity: 'base' });
  });
}

/**
 * Manages reading Volumio favorites/playlists and persisting starred albums/folders.
 */
class FavoritesStore {
  constructor(paths = {}) {
    this.favouritesDir = paths.favouritesDir || DEFAULT_PATHS.favouritesDir;
    this.playlistDir = paths.playlistDir || DEFAULT_PATHS.playlistDir;
    this.starredAlbumsFile = paths.starredAlbumsFile || DEFAULT_PATHS.starredAlbumsFile;
  }

  listStarredAlbums() {
    const raw = readJsonListSafe(this.starredAlbumsFile);
    return deduplicateByUri(
      raw.map((item) => normalizeEntry(item, 'album', 'starred-albums')).filter(Boolean)
    );
  }

  isStarred(uri) {
    if (!uri) return false;
    const clean = String(uri).trim();
    return this.listStarredAlbums().some((a) => a.uri === clean);
  }

  starAlbum(entry) {
    if (!entry || !isValidAlbumOrFolderUri(entry.uri)) {
      throw new Error('Album entry requires a valid Volumio library uri');
    }
    const normalized = normalizeEntry(
      {
        ...entry,
        service: entry.service || 'mpd',
        addedAt: entry.addedAt || new Date().toISOString()
      },
      'album',
      'starred-albums'
    );
    if (!normalized) {
      throw new Error('Album entry requires a valid uri');
    }

    const current = this.listStarredAlbums();
    const existingIdx = current.findIndex((a) => a.uri === normalized.uri);
    if (existingIdx >= 0) {
      current[existingIdx] = { ...current[existingIdx], ...normalized };
    } else {
      current.push(normalized);
    }

    writeJsonAtomic(this.starredAlbumsFile, current);
    return normalized;
  }

  unstarAlbum(uri) {
    const clean = String(uri || '').trim();
    if (!clean) {
      return false;
    }
    const current = this.listStarredAlbums();
    const next = current.filter((a) => a.uri !== clean);
    if (next.length === current.length) {
      return false;
    }
    writeJsonAtomic(this.starredAlbumsFile, next);
    return true;
  }

  getPlaylistAlbums(playlistName) {
    const name = String(playlistName || '').trim();
    if (!name) {
      return [];
    }
    // Prevent path traversal if a user enters slashes in settings.
    const safeName = path.basename(name);
    const playlistPath = path.join(this.playlistDir, safeName);
    const entries = readJsonListSafe(playlistPath);
    return deriveAlbumsFromPlaylist(entries);
  }

  getFavoriteRadios(options = {}) {
    const includeFavoriteRadios = options.includeFavoriteRadios !== false;
    const includeMyWebRadios = options.includeMyWebRadios !== false;
    const collected = [];

    if (includeFavoriteRadios) {
      const favRadios = readJsonListSafe(path.join(this.favouritesDir, 'radio-favourites'));
      for (const r of favRadios) {
        const item = normalizeEntry(r, 'radio', 'radio-favourites');
        if (item) collected.push(item);
      }
    }

    if (includeMyWebRadios) {
      const myRadios = readJsonListSafe(path.join(this.favouritesDir, 'my-web-radio'));
      for (const r of myRadios) {
        const item = normalizeEntry(r, 'radio', 'my-web-radio');
        if (item) collected.push(item);
      }
    }

    return deduplicateByUri(collected);
  }

  getFavoriteSongs() {
    const songs = readJsonListSafe(path.join(this.favouritesDir, 'favourites'));
    return deduplicateByUri(
      songs.map((s) => normalizeEntry(s, 'song', 'favourites')).filter(Boolean)
    );
  }

  getAllFavorites(settings = {}) {
    const sortOrder = settings.sortOrder || 'alpha';

    let albums = [];
    if (settings.includeStarredAlbums !== false) {
      albums = albums.concat(this.listStarredAlbums());
    }
    if (settings.syncPlaylistEnabled !== false && settings.syncPlaylistName) {
      albums = albums.concat(this.getPlaylistAlbums(settings.syncPlaylistName));
    }
    albums = sortItems(deduplicateByUri(albums), sortOrder);

    const radios = sortItems(
      this.getFavoriteRadios({
        includeFavoriteRadios: settings.includeFavoriteRadios !== false,
        includeMyWebRadios: settings.includeMyWebRadios !== false
      }),
      sortOrder
    );

    const songs =
      settings.includeFavoriteSongs !== false
        ? sortItems(this.getFavoriteSongs(), sortOrder)
        : [];

    return { albums, radios, songs };
  }
}

module.exports = {
  DEFAULT_PATHS,
  FavoritesStore,
  isValidAlbumOrFolderUri,
  readJsonListSafe,
  writeJsonAtomic,
  resolveItemTitle,
  normalizeEntry,
  deduplicateByUri,
  deriveAlbumsFromPlaylist,
  sortItems
};
