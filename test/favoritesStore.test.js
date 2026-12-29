'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  FavoritesStore,
  deriveAlbumsFromPlaylist,
  isValidAlbumOrFolderUri,
  readJsonListSafe,
  sortItems
} = require('../lib/favoritesStore');

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'volumio-favs-store-'));
  const favouritesDir = path.join(root, 'favourites');
  const playlistDir = path.join(root, 'playlist');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(favouritesDir, { recursive: true });
  fs.mkdirSync(playlistDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  return {
    root,
    favouritesDir,
    playlistDir,
    starredAlbumsFile: path.join(configDir, 'starred-albums.json')
  };
}

test('FavoritesStore aggregates songs, deduplicates radios, and persists starred albums', () => {
  const env = makeTempEnv();

  fs.writeFileSync(
    path.join(env.favouritesDir, 'favourites'),
    JSON.stringify([
      { service: 'mpd', uri: 'music-library/USB/TrackB.flac', title: 'Beta Song', artist: 'Artist B' },
      { service: 'mpd', uri: 'music-library/USB/TrackA.flac', title: 'Alpha Song', artist: 'Artist A' }
    ])
  );
  fs.writeFileSync(
    path.join(env.favouritesDir, 'radio-favourites'),
    JSON.stringify([
      { service: 'webradio', uri: 'http://stream.example/jazz', title: 'Jazz FM' }
    ])
  );
  fs.writeFileSync(
    path.join(env.favouritesDir, 'my-web-radio'),
    JSON.stringify([
      { service: 'webradio', uri: 'http://stream.example/jazz', title: 'Jazz FM Duplicate' },
      { service: 'webradio', uri: 'http://stream.example/ambient', title: 'Ambient Radio' }
    ])
  );

  const store = new FavoritesStore(env);
  store.starAlbum({
    uri: 'albums://Miles%20Davis/Kind%20of%20Blue',
    title: 'Kind of Blue',
    artist: 'Miles Davis',
    album: 'Kind of Blue',
    albumart: '/albumart?path=kind'
  });
  store.starAlbum({
    uri: 'music-library/USB/LiveSet',
    title: 'LiveSet',
    itemType: 'folder'
  });

  const all = store.getAllFavorites({ sortOrder: 'alpha' });
  assert.equal(all.albums.length, 2);
  assert.equal(all.albums[0].title, 'Kind of Blue');
  assert.equal(all.albums[1].title, 'LiveSet');

  assert.equal(all.radios.length, 2);
  assert.deepEqual(
    all.radios.map((r) => r.title),
    ['Ambient Radio', 'Jazz FM']
  );

  assert.equal(all.songs.length, 2);
  assert.deepEqual(
    all.songs.map((s) => s.title),
    ['Alpha Song', 'Beta Song']
  );

  assert.equal(store.unstarAlbum('music-library/USB/LiveSet'), true);
  assert.equal(store.listStarredAlbums().length, 1);
  assert.equal(store.unstarAlbum('music-library/USB/NonExistent'), false);

  fs.rmSync(env.root, { recursive: true, force: true });
});

test('FavoritesStore derives distinct albums from designated Volumio playlist', () => {
  const env = makeTempEnv();

  fs.writeFileSync(
    path.join(env.playlistDir, 'Favorite Albums'),
    JSON.stringify([
      {
        service: 'mpd',
        uri: 'music-library/USB/Portishead/Dummy/01.flac',
        title: 'Mysterons',
        artist: 'Portishead',
        album: 'Dummy',
        albumart: '/albumart?dummy'
      },
      {
        service: 'mpd',
        uri: 'music-library/USB/Portishead/Dummy/02.flac',
        title: 'Sour Times',
        artist: 'Portishead',
        album: 'Dummy',
        albumart: '/albumart?dummy'
      },
      {
        service: 'mpd',
        uri: 'music-library/USB/UntaggedMix/01.flac',
        title: 'Track 1'
      }
    ])
  );

  const store = new FavoritesStore(env);
  const all = store.getAllFavorites({
    syncPlaylistEnabled: true,
    syncPlaylistName: 'Favorite Albums',
    sortOrder: 'native'
  });

  assert.equal(all.albums.length, 2);
  assert.equal(all.albums[0].uri, 'albums://Portishead/Dummy');
  assert.equal(all.albums[1].uri, 'music-library/USB/UntaggedMix');

  // Prevents path traversal in playlistName
  assert.deepEqual(store.getPlaylistAlbums('../../etc/passwd'), []);

  fs.rmSync(env.root, { recursive: true, force: true });
});

test('readJsonListSafe handles newline-delimited JSON and missing files', () => {
  const env = makeTempEnv();
  const ndjsonPath = path.join(env.favouritesDir, 'ndjson');
  fs.writeFileSync(ndjsonPath, '{"uri":"a","title":"A"}\n{"uri":"b","title":"B"}\n');

  assert.equal(readJsonListSafe(ndjsonPath).length, 2);
  assert.deepEqual(readJsonListSafe(path.join(env.favouritesDir, 'missing')), []);
  assert.deepEqual(deriveAlbumsFromPlaylist([]), []);

  const sortedRecent = sortItems(
    [
      { title: 'Older', addedAt: '2026-01-01T00:00:00Z' },
      { title: 'Newer', addedAt: '2026-02-01T00:00:00Z' }
    ],
    'recent'
  );
  assert.deepEqual(
    sortedRecent.map((x) => x.title),
    ['Newer', 'Older']
  );

  fs.rmSync(env.root, { recursive: true, force: true });
});

test('isValidAlbumOrFolderUri and starAlbum reject unsafe or non-library URIs', () => {
  const env = makeTempEnv();
  const store = new FavoritesStore(env);

  assert.equal(isValidAlbumOrFolderUri('albums://Artist/Album'), true);
  assert.equal(isValidAlbumOrFolderUri('music-library/NAS/Jazz'), true);
  assert.equal(isValidAlbumOrFolderUri('javascript:alert(1)'), false);
  assert.equal(isValidAlbumOrFolderUri('file:///etc/passwd'), false);
  assert.equal(isValidAlbumOrFolderUri('albums://bad\nuri'), false);

  assert.throws(() => store.starAlbum({ uri: 'file:///etc/passwd', title: 'Bad' }), /valid Volumio library uri/);

  fs.rmSync(env.root, { recursive: true, force: true });
});
