'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { FavoritesStore } = require('../lib/favoritesStore');
const { WebManagerServer } = require('../lib/webManager');

async function invokeRoute(server, method, url, bodyObj, extraHeaders = {}) {
  const payload = bodyObj !== undefined ? JSON.stringify(bodyObj) : '';
  const req = Readable.from(payload ? [Buffer.from(payload)] : []);
  req.method = method;
  req.url = url;
  req.headers = {
    host: '192.168.0.109:3099',
    ...(bodyObj !== undefined ? { 'content-type': 'application/json' } : {}),
    ...extraHeaders
  };

  let statusCode = 0;
  let headers = {};
  const chunks = [];

  const res = {
    writeHead(code, hdrs) {
      statusCode = code;
      headers = hdrs || {};
    },
    end(chunk) {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
    }
  };

  await server.handleRequest(req, res);
  const text = Buffer.concat(chunks).toString('utf8');
  return {
    status: statusCode,
    headers,
    text,
    json: () => JSON.parse(text)
  };
}

test('WebManagerServer serves UI, browses library, and stars/unstars albums', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'volumio-favs-web-'));
  const store = new FavoritesStore({
    favouritesDir: path.join(root, 'fav'),
    playlistDir: path.join(root, 'pl'),
    starredAlbumsFile: path.join(root, 'starred.json')
  });

  const played = [];
  const server = new WebManagerServer({
    port: 0,
    host: '127.0.0.1',
    store,
    getSettings: () => ({ sortOrder: 'alpha' }),
    playUri: async (item) => {
      played.push(item);
    },
    browseUri: async (uri) => ({
      navigation: {
        lists: [
          {
            items: [
              {
                service: 'mpd',
                type: 'folder',
                title: `Mock item for ${uri}`,
                uri: 'albums://Artist/MockAlbum',
                albumart: '/albumart?mock'
              }
            ]
          }
        ]
      }
    })
  });

  assert.equal(server.port, 0);

  try {
    const htmlRes = await invokeRoute(server, 'GET', '/');
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(htmlRes.headers['X-Frame-Options'], 'SAMEORIGIN');
    assert.match(htmlRes.text, /VolumioFavs/);

    const browseRes = await invokeRoute(server, 'GET', '/api/browse?uri=albums%3A%2F%2F');
    assert.equal(browseRes.status, 200);
    const browseData = browseRes.json();
    assert.equal(browseData.items.length, 1);
    assert.equal(browseData.items[0].uri, 'albums://Artist/MockAlbum');

    const starRes = await invokeRoute(server, 'POST', '/api/star', {
      uri: 'albums://Artist/MockAlbum',
      title: 'MockAlbum',
      artist: 'Artist'
    });
    assert.equal(starRes.status, 200);
    assert.equal(starRes.json().ok, true);

    const favRes = await invokeRoute(server, 'GET', '/api/favorites');
    assert.equal(favRes.status, 200);
    assert.equal(favRes.json().starredAlbums.length, 1);

    const unstarRes = await invokeRoute(server, 'POST', '/api/unstar', {
      uri: 'albums://Artist/MockAlbum'
    });
    assert.equal(unstarRes.status, 200);
    assert.equal(unstarRes.json().removed, true);

    const playRes = await invokeRoute(server, 'POST', '/api/play', {
      uri: 'albums://Artist/MockAlbum',
      title: 'MockAlbum',
      service: 'mpd'
    });
    assert.equal(playRes.status, 200);
    assert.equal(played.length, 1);
    assert.equal(played[0].uri, 'albums://Artist/MockAlbum');

    const missingRes = await invokeRoute(server, 'GET', '/unknown');
    assert.equal(missingRes.status, 404);

    // Security & validation checks: CSRF Origin mismatch, non-JSON POST, invalid URI, upstream 503
    const csrfRes = await invokeRoute(
      server,
      'POST',
      '/api/star',
      { uri: 'albums://Artist/MockAlbum' },
      { origin: 'https://evil.example' }
    );
    assert.equal(csrfRes.status, 403);

    const nonJsonRes = await invokeRoute(
      server,
      'POST',
      '/api/star',
      { uri: 'albums://Artist/MockAlbum' },
      { 'content-type': 'application/x-www-form-urlencoded' }
    );
    assert.equal(nonJsonRes.status, 415);

    const badUriRes = await invokeRoute(server, 'POST', '/api/star', {
      uri: 'javascript:alert(1)'
    });
    assert.equal(badUriRes.status, 400);

    const badBrowseRes = await invokeRoute(server, 'GET', '/api/browse?uri=file%3A%2F%2F%2Fetc%2Fpasswd');
    assert.equal(badBrowseRes.status, 400);

    const failingServer = new WebManagerServer({
      store,
      browseUri: async () => {
        throw new Error('MPD starting');
      }
    });
    const unavailableRes = await invokeRoute(failingServer, 'GET', '/api/browse?uri=albums%3A%2F%2F');
    assert.equal(unavailableRes.status, 503);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
