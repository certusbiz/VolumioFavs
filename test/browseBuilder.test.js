'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ROOT_URI,
  SUB_ALBUMS,
  SUB_RADIOS,
  SUB_SONGS,
  buildNavigation,
  decodePlayUri,
  encodePlayUri
} = require('../lib/browseBuilder');

const SAMPLE_FAVORITES = {
  albums: [
    {
      kind: 'album',
      service: 'mpd',
      uri: 'albums://Artist/Album%20One',
      title: 'Album One',
      artist: 'Artist',
      album: 'Album One',
      albumart: '/albumart?a1'
    }
  ],
  radios: [
    {
      kind: 'radio',
      service: 'webradio',
      itemType: 'webradio',
      uri: 'http://radio.example/stream',
      title: 'Cool Radio',
      albumart: ''
    },
    {
      kind: 'radio',
      service: 'webradio',
      itemType: 'mywebradio',
      uri: 'https://radio.example/custom.mp3',
      title: 'My Custom Radio',
      albumart: ''
    }
  ],
  songs: [
    {
      kind: 'song',
      service: 'mpd',
      uri: 'music-library/USB/song.flac',
      title: 'Great Song',
      artist: 'Singer',
      album: 'Single',
      albumart: ''
    }
  ]
};

test('encodePlayUri and decodePlayUri round-trip album URIs', () => {
  const encoded = encodePlayUri('albums://Miles%20Davis/Kind%20of%20Blue', 'mpd');
  const decoded = decodePlayUri(encoded);
  assert.deepEqual(decoded, {
    targetUri: 'albums://Miles%20Davis/Kind%20of%20Blue',
    service: 'mpd'
  });
  assert.equal(decodePlayUri('music_service/volumio_favs/other'), null);
});

test('buildNavigation renders sections layout with play-on-tap albums and grid support', () => {
  const nav = buildNavigation(ROOT_URI, SAMPLE_FAVORITES, {
    layoutMode: 'sections',
    albumTapAction: 'play'
  });

  assert.equal(nav.navigation.lists.length, 3);
  assert.deepEqual(nav.navigation.lists[0].availableListViews, ['list', 'grid']);

  const albumItem = nav.navigation.lists[0].items[0];
  assert.equal(albumItem.type, 'song');
  assert.equal(albumItem.service, 'volumio_favs');
  assert.deepEqual(decodePlayUri(albumItem.uri), {
    targetUri: 'albums://Artist/Album%20One',
    service: 'mpd'
  });

  assert.equal(nav.navigation.lists[1].items[0].type, 'webradio');
  assert.equal(nav.navigation.lists[1].items[1].type, 'mywebradio');
  assert.equal(nav.navigation.lists[2].items[0].type, 'song');
});

test('buildNavigation supports browse-on-tap albums, flat layout, and folder layout', () => {
  const browseMode = buildNavigation(ROOT_URI, SAMPLE_FAVORITES, {
    layoutMode: 'sections',
    albumTapAction: 'browse'
  });
  const albumFolder = browseMode.navigation.lists[0].items[0];
  assert.equal(albumFolder.type, 'folder-with-favourites');
  assert.equal(albumFolder.favourite, true);
  assert.equal(albumFolder.service, 'mpd');
  assert.equal(albumFolder.uri, 'albums://Artist/Album%20One');

  const flat = buildNavigation(ROOT_URI, SAMPLE_FAVORITES, {
    layoutMode: 'flat',
    sortOrder: 'alpha'
  });
  assert.equal(flat.navigation.lists.length, 1);
  assert.equal(flat.navigation.lists[0].items.length, 4);

  const folders = buildNavigation(ROOT_URI, SAMPLE_FAVORITES, {
    layoutMode: 'folders'
  });
  assert.equal(folders.navigation.lists[0].items.length, 3);
  assert.deepEqual(
    folders.navigation.lists[0].items.map((i) => i.uri),
    [SUB_ALBUMS, SUB_RADIOS, SUB_SONGS]
  );

  const subAlbums = buildNavigation(SUB_ALBUMS, SAMPLE_FAVORITES, { albumTapAction: 'play' });
  assert.equal(subAlbums.navigation.prev.uri, ROOT_URI);
  assert.equal(subAlbums.navigation.lists[0].items.length, 1);
});

test('buildNavigation returns helpful notice when empty', () => {
  const empty = buildNavigation(
    ROOT_URI,
    { albums: [], radios: [], songs: [] },
    { layoutMode: 'sections', webManagerPort: 3099 }
  );
  assert.equal(empty.navigation.lists.length, 1);
  assert.equal(empty.navigation.lists[0].items[0].type, 'item-no-menu');
});
