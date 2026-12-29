'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { FavoritesStore } = require('../lib/favoritesStore');
const { LibraryHook, resolveItemTitle } = require('../lib/libraryHook');

function makeKewMock() {
  return {
    resolve(val) {
      return Promise.resolve(val);
    },
    defer() {
      let res;
      let rej;
      const p = new Promise((resolve, reject) => {
        res = resolve;
        rej = reject;
      });
      return { promise: p, resolve: res, reject: rej };
    }
  };
}

test('LibraryHook decorates mpd albums/USB folders and intercepts album favourites cleanly', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'volumio-favs-hook-'));
  const store = new FavoritesStore({
    favouritesDir: path.join(root, 'fav'),
    playlistDir: path.join(root, 'pl'),
    starredAlbumsFile: path.join(root, 'starred.json')
  });

  const emittedFavs = [];
  const origAddedSongs = [];
  const origRemovedSongs = [];

  const mpdPlugin = {
    async handleBrowseUri(uri) {
      if (uri === 'music-library') {
        return {
          navigation: {
            lists: [
              {
                items: [{ type: 'folder', title: 'USB', service: 'mpd', uri: 'music-library/USB' }]
              }
            ]
          }
        };
      }
      return {
        navigation: {
          lists: [
            {
              items: [
                {
                  service: 'mpd',
                  type: 'folder',
                  title: 'Kind of Blue',
                  artist: 'Miles Davis',
                  uri: 'albums://Miles%20Davis/Kind%20of%20Blue',
                  albumart: '/albumart?kob'
                },
                {
                  service: 'mpd',
                  type: 'remdisk',
                  title: 'muziekpi',
                  uri: 'music-library/USB/muziekpi'
                },
                {
                  service: 'mpd',
                  type: 'song',
                  title: 'So What',
                  uri: 'music-library/USB/muziekpi/01.flac'
                }
              ]
            }
          ]
        }
      };
    }
  };

  const playListManager = {
    async addToFavourites(data) {
      origAddedSongs.push(data);
      return { service: data.service, uri: data.uri, favourite: true };
    },
    async removeFromFavourites(name, service, uri) {
      origRemovedSongs.push({ name, service, uri });
      return { success: true };
    }
  };

  const commandRouter = {
    pluginManager: {
      getPlugin: (cat, name) => (cat === 'music_service' && name === 'mpd' ? mpdPlugin : null)
    },
    playListManager,
    pushToastMessage() {},
    emitFavourites: (evt) => emittedFavs.push(evt)
  };

  const hook = new LibraryHook({
    commandRouter,
    store,
    logger: { info() {}, error() {} },
    libQ: makeKewMock()
  });

  try {
    hook.install();

    // Top-level USB mount root stays plain folder; albums and USB subfolders become folder-with-favourites.
    const rootLib = await mpdPlugin.handleBrowseUri('music-library');
    assert.equal(rootLib.navigation.lists[0].items[0].type, 'folder');

    const albumsNav = await mpdPlugin.handleBrowseUri('albums://');
    const [albumItem, usbFolderItem, songItem] = albumsNav.navigation.lists[0].items;
    assert.equal(albumItem.type, 'folder-with-favourites');
    assert.equal(albumItem.favourite, false);
    assert.equal(usbFolderItem.type, 'folder-with-favourites');
    assert.equal(songItem.type, 'song');

    // Starring an album and a USB folder stores them in FavoritesStore instead of native favourites.
    await playListManager.addToFavourites(albumItem);
    await playListManager.addToFavourites(usbFolderItem);
    assert.equal(store.listStarredAlbums().length, 2);
    assert.equal(origAddedSongs.length, 0);

    // Individual songs still delegate to original PlaylistManager.
    await playListManager.addToFavourites(songItem);
    assert.equal(origAddedSongs.length, 1);
    assert.equal(origAddedSongs[0].uri, 'music-library/USB/muziekpi/01.flac');

    // Re-browsing reflects favourite: true on starred album.
    const albumsNavAfter = await mpdPlugin.handleBrowseUri('albums://');
    assert.equal(albumsNavAfter.navigation.lists[0].items[0].favourite, true);
    assert.equal(albumsNavAfter.navigation.lists[0].items[0].favorite, true);

    // Removing album unstars it; removing from inside volumio_favs play URI also unstars it.
    await playListManager.removeFromFavourites('', 'mpd', albumItem.uri);
    assert.equal(store.isStarred(albumItem.uri), false);
    await playListManager.removeFromFavourites(
      '',
      'volumio_favs',
      'music_service/volumio_favs/play?target=music-library%2FUSB%2Fmuziekpi&svc=mpd'
    );
    assert.equal(store.isStarred(usbFolderItem.uri), false);
    await playListManager.removeFromFavourites('', 'mpd', songItem.uri);
    assert.equal(origRemovedSongs.length, 1);
    assert.ok(emittedFavs.length >= 4);

    // NAS and INTERNAL mount roots stay plain folders while subfolders become folder-with-favourites.
    const nasNav = hook.decorateBrowseResponse({
      navigation: {
        lists: [
          {
            items: [
              { service: 'mpd', type: 'folder', title: 'NAS', uri: 'music-library/NAS' },
              { service: 'mpd', type: 'cifs', title: 'Rock', uri: 'music-library/NAS/Rock' }
            ]
          }
        ]
      }
    });
    assert.equal(nasNav.navigation.lists[0].items[0].type, 'folder');
    assert.equal(nasNav.navigation.lists[0].items[1].type, 'folder-with-favourites');

    // Uninstalling restores original handlers cleanly.
    hook.uninstall();
    const restoredNav = await mpdPlugin.handleBrowseUri('albums://');
    assert.equal(restoredNav.navigation.lists[0].items[0].type, 'folder');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('resolveItemTitle extracts folder name for compilation entries with empty title', () => {
  assert.equal(
    resolveItemTitle({
      title: '',
      uri: 'albums://*/',
      albumart: '/albumart?path=%2Fmnt%2FUSB%2Fmuziekpi%2Falbums%2F100%20Greatest%20Hits'
    }),
    '100 Greatest Hits'
  );
});
