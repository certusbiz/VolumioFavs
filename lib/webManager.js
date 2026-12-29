'use strict';

const http = require('http');
const { isValidAlbumOrFolderUri } = require('./favoritesStore');

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'same-origin',
  'Cache-Control': 'no-store'
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...BASE_SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8'
  });
  res.end(body);
}

function isSameOriginPost(req) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    return { ok: false, status: 415, error: 'Content-Type must be application/json' };
  }

  const origin = req.headers.origin;
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      if (!req.headers.host || originHost !== req.headers.host) {
        return { ok: false, status: 403, error: 'Cross-origin POST rejected' };
      }
    } catch (_) {
      return { ok: false, status: 403, error: 'Invalid Origin header' };
    }
  }
  return { ok: true };
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function extractBrowseItems(navResponse) {
  const lists = navResponse && navResponse.navigation && Array.isArray(navResponse.navigation.lists)
    ? navResponse.navigation.lists
    : [];
  const items = [];
  for (const list of lists) {
    if (Array.isArray(list.items)) {
      for (const item of list.items) {
        if (item && item.uri) {
          items.push(item);
        }
      }
    }
  }
  return items;
}

function renderHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>VolumioFavs — Album Star Manager</title>
  <style>
    :root {
      --bg: #12161c;
      --card: #1b222c;
      --border: #2a3442;
      --text: #eef2f7;
      --muted: #98a6b8;
      --accent: #54c688;
      --gold: #f5b942;
      --danger: #e26b6b;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
    }
    header {
      position: sticky;
      top: 0;
      z-index: 10;
      background: rgba(18, 22, 28, 0.95);
      backdrop-filter: blur(8px);
      border-bottom: 1px solid var(--border);
      padding: 14px 20px;
    }
    .header-top {
      max-width: 1120px;
      margin: 0 auto;
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      align-items: center;
      justify-content: space-between;
    }
    h1 {
      margin: 0;
      font-size: 1.2rem;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .back-link {
      color: var(--accent);
      text-decoration: none;
      font-size: 0.9rem;
    }
    .controls {
      max-width: 1120px;
      margin: 12px auto 0;
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
    }
    .tabs {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }
    button.tab {
      background: var(--card);
      color: var(--muted);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 14px;
      cursor: pointer;
      font-size: 0.9rem;
    }
    button.tab.active {
      background: var(--accent);
      color: #0b1610;
      border-color: var(--accent);
      font-weight: 600;
    }
    input.search {
      flex: 1;
      min-width: 200px;
      background: var(--card);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 12px;
      font-size: 0.95rem;
    }
    main {
      max-width: 1120px;
      margin: 20px auto;
      padding: 0 20px 40px;
    }
    .breadcrumbs {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
      margin-bottom: 14px;
      color: var(--muted);
      font-size: 0.9rem;
    }
    .breadcrumbs button {
      background: var(--card);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 4px 10px;
      cursor: pointer;
    }
    .status {
      color: var(--muted);
      margin-bottom: 14px;
      font-size: 0.9rem;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
      gap: 16px;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    .art-wrap {
      position: relative;
      width: 100%;
      aspect-ratio: 1 / 1;
      background: #0d1015;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      cursor: pointer;
    }
    .art-wrap img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .placeholder {
      color: var(--muted);
      font-size: 2.2rem;
      user-select: none;
    }
    .meta {
      padding: 10px 12px 12px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      flex: 1;
    }
    .title {
      font-weight: 600;
      font-size: 0.95rem;
      line-height: 1.25;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .sub {
      color: var(--muted);
      font-size: 0.82rem;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .actions {
      margin-top: auto;
      padding-top: 8px;
      display: flex;
      gap: 6px;
    }
    .btn {
      flex: 1;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: #232c39;
      color: var(--text);
      padding: 7px 10px;
      font-size: 0.85rem;
      cursor: pointer;
    }
    .btn.starred {
      background: rgba(245, 185, 66, 0.16);
      border-color: var(--gold);
      color: var(--gold);
      font-weight: 600;
    }
    .btn.open {
      flex: 0 0 auto;
    }
    .toast {
      position: fixed;
      bottom: 20px;
      right: 20px;
      background: #222b36;
      border: 1px solid var(--accent);
      color: var(--text);
      padding: 10px 16px;
      border-radius: 8px;
      display: none;
      z-index: 20;
    }
  </style>
</head>
<body>
  <header>
    <div class="header-top">
      <h1>&#9733; VolumioFavs — Album &amp; Folder Star Manager</h1>
      <a class="back-link" id="volumioLink" href="#">Open Volumio Player &rarr;</a>
    </div>
    <div class="controls">
      <div class="tabs">
        <button class="tab active" data-tab="albums">Local / NAS Albums</button>
        <button class="tab" data-tab="folders">Library Folders</button>
        <button class="tab" data-tab="starred">Starred (<span id="starredCount">0</span>)</button>
      </div>
      <input class="search" id="searchInput" type="search" placeholder="Filter by album, artist, or folder..." />
    </div>
  </header>
  <main>
    <div id="breadcrumbs" class="breadcrumbs" style="display:none"></div>
    <div id="status" class="status">Loading...</div>
    <div id="grid" class="grid"></div>
  </main>
  <div id="toast" class="toast"></div>
  <script>
    const ROOT_LIBRARY_URIS = new Set([
      'albums://',
      'artists://',
      'genres://',
      'music-library',
      'music-library/USB',
      'music-library/NAS',
      'music-library/INTERNAL'
    ]);

    const state = {
      tab: 'albums',
      folderUri: 'music-library',
      folderHistory: ['music-library'],
      items: [],
      starredUris: new Set(),
      favorites: { albums: [], radios: [], songs: [] },
      query: ''
    };

    const volumioOrigin = window.location.protocol + '//' + window.location.hostname;
    document.getElementById('volumioLink').href = volumioOrigin;

    function resolveArt(art) {
      if (!art) return '';
      if (/^https?:\\/\\//i.test(art)) return art;
      if (art.startsWith('/')) return volumioOrigin + art;
      return volumioOrigin + '/' + art;
    }

    function showToast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.style.display = 'block';
      clearTimeout(showToast._t);
      showToast._t = setTimeout(() => { el.style.display = 'none'; }, 2200);
    }

    async function fetchFavorites() {
      const res = await fetch('/api/favorites');
      const data = await res.json();
      state.favorites = data;
      state.starredUris = new Set((data.starredAlbums || []).map((a) => a.uri));
      document.getElementById('starredCount').textContent = String(state.starredUris.size);
    }

    async function loadTab() {
      const status = document.getElementById('status');
      const breadcrumbs = document.getElementById('breadcrumbs');
      status.textContent = 'Loading...';
      await fetchFavorites();

      if (state.tab === 'starred') {
        breadcrumbs.style.display = 'none';
        state.items = (state.favorites.starredAlbums || []).map((a) => ({
          ...a,
          type: a.itemType === 'folder' ? 'folder' : 'album'
        }));
        render();
        return;
      }

      const uri = state.tab === 'albums' ? 'albums://' : state.folderUri;
      if (state.tab === 'folders') {
        breadcrumbs.style.display = 'flex';
        renderBreadcrumbs();
      } else {
        breadcrumbs.style.display = 'none';
      }

      try {
        const res = await fetch('/api/browse?uri=' + encodeURIComponent(uri));
        const data = await res.json();
        state.items = (data.items || []).filter((it) => it.uri && it.type !== 'item-no-menu');
      } catch (err) {
        status.textContent = 'Failed to browse Volumio library: ' + err.message;
        state.items = [];
      }
      render();
    }

    function renderBreadcrumbs() {
      const el = document.getElementById('breadcrumbs');
      el.innerHTML = '';
      state.folderHistory.forEach((uri, idx) => {
        const btn = document.createElement('button');
        btn.textContent = idx === 0 ? 'Root' : decodeURIComponent(uri.split('/').pop() || uri);
        btn.onclick = () => {
          state.folderHistory = state.folderHistory.slice(0, idx + 1);
          state.folderUri = uri;
          loadTab();
        };
        el.appendChild(btn);
      });
      if (!ROOT_LIBRARY_URIS.has(state.folderUri)) {
        const curUri = state.folderUri;
        const starred = state.starredUris.has(curUri);
        const curBtn = document.createElement('button');
        curBtn.textContent = starred ? '★ Current Folder Starred' : '☆ Star Current Folder';
        curBtn.style.marginLeft = 'auto';
        if (starred) {
          curBtn.style.borderColor = '#f5b942';
          curBtn.style.color = '#f5b942';
        }
        curBtn.onclick = () => toggleStar({
          uri: curUri,
          title: decodeURIComponent(curUri.split('/').pop() || curUri),
          service: 'mpd',
          type: 'folder'
        });
        el.appendChild(curBtn);
      }
    }

    async function toggleStar(item) {
      const isStarred = state.starredUris.has(item.uri);
      const endpoint = isStarred ? '/api/unstar' : '/api/star';
      const payload = isStarred
        ? { uri: item.uri }
        : {
            uri: item.uri,
            title: item.title || item.album || item.uri,
            artist: item.artist || '',
            album: item.album || item.title || '',
            albumart: item.albumart || '',
            service: item.service || 'mpd',
            itemType: item.uri.startsWith('albums://') ? 'album' : 'folder'
          };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        showToast('Error updating favorite');
        return;
      }
      showToast(isStarred ? 'Removed from Volumio Favs' : 'Starred in Volumio Favs');
      await fetchFavorites();
      if (state.tab === 'starred') {
        state.items = state.favorites.starredAlbums || [];
      }
      render();
    }

    async function playItem(item) {
      const res = await fetch('/api/play', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uri: item.uri,
          title: displayTitle(item),
          service: item.service || 'mpd'
        })
      });
      showToast(res.ok ? 'Playing: ' + displayTitle(item) : 'Playback failed');
    }

    function displayTitle(item) {
      if (item.title && item.title.trim()) return item.title.trim();
      if (item.album && item.album.trim()) return item.album.trim();
      if (item.albumart) {
        const m = /[?&]path=([^&]+)/.exec(item.albumart);
        if (m) {
          try {
            const p = decodeURIComponent(m[1]);
            const seg = p.split('/').filter(Boolean).pop();
            if (seg) return seg;
          } catch (_) {}
        }
      }
      return decodeURIComponent((item.uri || '').split('/').filter(Boolean).pop() || item.uri || 'Untitled');
    }

    function render() {
      const grid = document.getElementById('grid');
      const status = document.getElementById('status');
      const q = state.query.trim().toLowerCase();

      const filtered = state.items.filter((item) => {
        if (!q) return true;
        return (
          displayTitle(item).toLowerCase().includes(q) ||
          (item.artist || '').toLowerCase().includes(q) ||
          (item.album || '').toLowerCase().includes(q) ||
          (item.uri || '').toLowerCase().includes(q)
        );
      });

      status.textContent = filtered.length + ' item(s) shown • ' +
        (state.favorites.radios || []).length + ' radio(s), ' +
        (state.favorites.songs || []).length + ' song(s) in Volumio favorites';

      grid.innerHTML = '';
      for (const item of filtered) {
        const card = document.createElement('div');
        card.className = 'card';

        const artWrap = document.createElement('div');
        artWrap.className = 'art-wrap';
        const artUrl = resolveArt(item.albumart);
        if (artUrl) {
          const img = document.createElement('img');
          img.src = artUrl;
          img.alt = item.title || '';
          img.loading = 'lazy';
          img.onerror = () => {
            img.remove();
            artWrap.innerHTML = '<div class="placeholder">&#9835;</div>';
          };
          artWrap.appendChild(img);
        } else {
          artWrap.innerHTML = '<div class="placeholder">&#128193;</div>';
        }

        const isFolderBrowse =
          state.tab === 'folders' &&
          ['folder', 'remdisk', 'cifs', 'nfs', 'internal-folder', 'folder-with-favourites'].includes(
            item.type
          );
        if (isFolderBrowse) {
          artWrap.onclick = () => {
            state.folderUri = item.uri;
            state.folderHistory.push(item.uri);
            loadTab();
          };
        }

        const meta = document.createElement('div');
        meta.className = 'meta';
        const itemTitle = displayTitle(item);
        const title = document.createElement('div');
        title.className = 'title';
        title.textContent = itemTitle;
        const sub = document.createElement('div');
        sub.className = 'sub';
        sub.textContent = item.artist || (item.uri.startsWith('music-library/') ? 'USB Folder' : 'Album');

        const actions = document.createElement('div');
        actions.className = 'actions';

        if (!ROOT_LIBRARY_URIS.has(item.uri)) {
          const starBtn = document.createElement('button');
          const starred = state.starredUris.has(item.uri);
          starBtn.className = 'btn' + (starred ? ' starred' : '');
          starBtn.textContent = starred ? '★ Starred' : '☆ Star';
          starBtn.onclick = () => toggleStar({ ...item, title: itemTitle });
          actions.appendChild(starBtn);

          const playBtn = document.createElement('button');
          playBtn.className = 'btn open';
          playBtn.title = 'Play now';
          playBtn.textContent = '▶';
          playBtn.onclick = () => playItem(item);
          actions.appendChild(playBtn);
        }

        if (isFolderBrowse) {
          const openBtn = document.createElement('button');
          openBtn.className = 'btn open';
          openBtn.textContent = 'Open';
          openBtn.onclick = () => {
            state.folderUri = item.uri;
            state.folderHistory.push(item.uri);
            loadTab();
          };
          actions.appendChild(openBtn);
        }

        meta.appendChild(title);
        meta.appendChild(sub);
        meta.appendChild(actions);
        card.appendChild(artWrap);
        card.appendChild(meta);
        grid.appendChild(card);
      }
    }

    document.querySelectorAll('button.tab').forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll('button.tab').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.tab = btn.dataset.tab;
        loadTab();
      };
    });

    document.getElementById('searchInput').addEventListener('input', (e) => {
      state.query = e.target.value;
      render();
    });

    loadTab();
  </script>
</body>
</html>`;
}

class WebManagerServer {
  constructor({ port = 3099, host = '0.0.0.0', store, getSettings, browseUri, playUri, logger }) {
    this.port = port === undefined || port === null ? 3099 : Number(port);
    this.host = host;
    this.store = store;
    this.getSettings = getSettings || (() => ({}));
    this.browseUri = browseUri;
    this.playUri = playUri;
    this.logger = logger || console;
    this.server = null;
  }

  start() {
    if (this.server) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this.handleRequest(req, res).catch((err) => {
          this.logger.error(`[volumio_favs] WebManager error: ${err.message}`);
          sendJson(res, 500, { error: err.message });
        });
      });

      this.server = server;
      server.once('error', (err) => {
        if (this.server === server) {
          this.server = null;
        }
        reject(err);
      });
      server.listen(this.port, this.host, () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
        }
        resolve();
      });
    });
  }

  stop() {
    if (!this.server) {
      return Promise.resolve();
    }
    const srv = this.server;
    this.server = null;
    return new Promise((resolve) => {
      if (typeof srv.closeAllConnections === 'function') {
        srv.closeAllConnections();
      }
      srv.close(() => resolve());
    });
  }

  async handleRequest(req, res) {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = parsedUrl.pathname;

    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(200, {
        ...BASE_SECURITY_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src * data:"
      });
      res.end(renderHtml());
      return;
    }

    if (req.method === 'GET' && pathname === '/api/favorites') {
      const settings = this.getSettings();
      const all = this.store.getAllFavorites(settings);
      const starredAlbums = this.store.listStarredAlbums();
      sendJson(res, 200, { ...all, starredAlbums });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/browse') {
      const uri = parsedUrl.searchParams.get('uri') || 'albums://';
      if (!isValidAlbumOrFolderUri(uri, { allowRoots: true })) {
        sendJson(res, 400, { error: 'Invalid Volumio browse uri' });
        return;
      }
      try {
        const nav = await this.browseUri(uri);
        sendJson(res, 200, { uri, items: extractBrowseItems(nav) });
      } catch (err) {
        sendJson(res, 503, { error: `Volumio library unavailable: ${err.message}` });
      }
      return;
    }

    if (req.method === 'POST') {
      const originCheck = isSameOriginPost(req);
      if (!originCheck.ok) {
        sendJson(res, originCheck.status, { error: originCheck.error });
        return;
      }
    }

    if (req.method === 'POST' && pathname === '/api/star') {
      const body = await readJsonBody(req);
      if (!body || !isValidAlbumOrFolderUri(body.uri)) {
        sendJson(res, 400, { error: 'Missing or invalid Volumio library uri' });
        return;
      }
      const saved = this.store.starAlbum(body);
      sendJson(res, 200, { ok: true, item: saved });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/unstar') {
      const body = await readJsonBody(req);
      if (!body || !body.uri || typeof body.uri !== 'string') {
        sendJson(res, 400, { error: 'Missing required uri' });
        return;
      }
      const removed = this.store.unstarAlbum(body.uri);
      sendJson(res, 200, { ok: true, removed });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/play') {
      const body = await readJsonBody(req);
      if (!body || !isValidAlbumOrFolderUri(body.uri)) {
        sendJson(res, 400, { error: 'Missing or invalid Volumio library uri' });
        return;
      }
      if (typeof this.playUri !== 'function') {
        sendJson(res, 501, { error: 'Playback handler not configured' });
        return;
      }
      await this.playUri(body);
      sendJson(res, 200, { ok: true });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  }
}

module.exports = {
  WebManagerServer,
  extractBrowseItems
};
