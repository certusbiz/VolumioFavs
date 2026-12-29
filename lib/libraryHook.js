'use strict';

const path = require('path');
const { resolveItemTitle } = require('./favoritesStore');
const { decodePlayUri } = require('./browseBuilder');

const ROOT_LIBRARY_URIS = new Set([
  'albums://',
  'artists://',
  'genres://',
  'music-library',
  'music-library/USB',
  'music-library/NAS',
  'music-library/INTERNAL'
]);

/**
 * Wraps Volumio's in-memory mpd browse handler and playlistManager favourite handlers
 * so local/NAS albums and folders display "Add to Favorites" in their 3-dot menu
 * and star/unstar directly into VolumioFavs without modifying core files on disk.
 */
class LibraryHook {
  constructor({ commandRouter, store, logger, libQ }) {
    this.commandRouter = commandRouter;
    this.store = store;
    this.logger = logger || console;
    this.libQ = libQ;
    this.knownFolderUris = new Set();
    this.installed = false;
    this._originals = null;
    this._retryTimer = null;
  }

  isTargetFolderItem(item) {
    if (!item || typeof item !== 'object' || !item.uri) {
      return false;
    }
    if (item.service && item.service !== 'mpd') {
      return false;
    }
    if (
      item.type !== 'folder' &&
      item.type !== 'remdisk' &&
      item.type !== 'cifs' &&
      item.type !== 'nfs' &&
      item.type !== 'internal-folder' &&
      item.type !== 'folder-with-favourites'
    ) {
      return false;
    }

    const uri = String(item.uri).trim();
    if (!uri || ROOT_LIBRARY_URIS.has(uri)) {
      return false;
    }

    return (
      uri.startsWith('albums://') ||
      uri.startsWith('music-library/') ||
      (uri.startsWith('artists://') && uri.split('/').filter(Boolean).length >= 3)
    );
  }

  decorateBrowseResponse(navResponse) {
    const lists =
      navResponse && navResponse.navigation && Array.isArray(navResponse.navigation.lists)
        ? navResponse.navigation.lists
        : null;
    if (!lists) {
      return navResponse;
    }

    for (const list of lists) {
      if (!list || !Array.isArray(list.items)) {
        continue;
      }
      for (const item of list.items) {
        if (!this.isTargetFolderItem(item)) {
          continue;
        }
        const uri = String(item.uri).trim();
        this.knownFolderUris.add(uri);
        item.type = 'folder-with-favourites';
        const starred = this.store.isStarred(uri);
        item.favourite = starred;
        item.favorite = starred;
      }
    }

    return navResponse;
  }

  extractTargetUri(dataOrUri, service) {
    const rawUri =
      typeof dataOrUri === 'string'
        ? dataOrUri.trim()
        : dataOrUri && dataOrUri.uri
          ? String(dataOrUri.uri).trim()
          : '';
    if (!rawUri) {
      return null;
    }

    if (service === 'volumio_favs' || rawUri.startsWith('music_service/volumio_favs/play')) {
      const decoded = decodePlayUri(rawUri);
      if (decoded && decoded.targetUri) {
        return {
          targetUri: decoded.targetUri,
          rawUri,
          service: decoded.service || 'mpd',
          fromVolfav: true
        };
      }
      return null;
    }

    if (service && service !== 'mpd') {
      return null;
    }

    if (
      (rawUri.startsWith('albums://') && !ROOT_LIBRARY_URIS.has(rawUri)) ||
      (dataOrUri && typeof dataOrUri === 'object' && dataOrUri.type === 'folder-with-favourites') ||
      this.knownFolderUris.has(rawUri) ||
      this.store.isStarred(rawUri)
    ) {
      return {
        targetUri: rawUri,
        rawUri,
        service: 'mpd',
        fromVolfav: false
      };
    }

    return null;
  }

  install({ retryMs = 3000, maxRetries = 5 } = {}) {
    if (this.installed) {
      return true;
    }

    const mpdPlugin =
      this.commandRouter &&
      this.commandRouter.pluginManager &&
      typeof this.commandRouter.pluginManager.getPlugin === 'function'
        ? this.commandRouter.pluginManager.getPlugin('music_service', 'mpd')
        : null;
    const playlistManager = this.commandRouter && this.commandRouter.playListManager;

    if (!mpdPlugin || typeof mpdPlugin.handleBrowseUri !== 'function' || !playlistManager) {
      if (maxRetries > 0 && retryMs > 0 && !this._retryTimer) {
        this._retryTimer = setTimeout(() => {
          this._retryTimer = null;
          this.install({ retryMs, maxRetries: maxRetries - 1 });
        }, retryMs);
        if (typeof this._retryTimer.unref === 'function') {
          this._retryTimer.unref();
        }
      } else {
        this.logger.info('[volumio_favs] LibraryHook skipped: mpd or playlistManager not ready');
      }
      return false;
    }

    if (mpdPlugin.handleBrowseUri._volumioFavsWrapped) {
      this.installed = true;
      return true;
    }

    const origBrowse = mpdPlugin.handleBrowseUri;
    const origAddToFavourites = playlistManager.addToFavourites;
    const origRemoveFromFavourites = playlistManager.removeFromFavourites;

    this._originals = {
      mpdPlugin,
      playlistManager,
      origBrowse,
      origAddToFavourites,
      origRemoveFromFavourites
    };

    const self = this;

    const wrappedMpdBrowse = function wrappedMpdBrowse(curUri, previous) {
      const result = origBrowse.call(this, curUri, previous);
      const defer = self.libQ.defer();
      Promise.resolve(result).then(
        (nav) => {
          try {
            defer.resolve(self.decorateBrowseResponse(nav));
          } catch (err) {
            self.logger.error(`[volumio_favs] decorateBrowseResponse failed: ${err.message}`);
            defer.resolve(nav);
          }
        },
        (err) => defer.reject(err)
      );
      return defer.promise;
    };
    wrappedMpdBrowse._volumioFavsWrapped = true;
    mpdPlugin.handleBrowseUri = wrappedMpdBrowse;

    playlistManager.addToFavourites = function wrappedAddToFavourites(data) {
      const target = data && self.extractTargetUri(data, data.service);
      if (target) {
        const uri = target.targetUri;
        const title = resolveItemTitle(data) || path.posix.basename(uri) || uri;
        self.store.starAlbum({
          uri,
          title,
          artist: data.artist || '',
          album: data.album || title,
          albumart: data.albumart || '',
          service: target.service,
          itemType: uri.startsWith('albums://') ? 'album' : 'folder'
        });

        if (typeof self.commandRouter.pushToastMessage === 'function') {
          self.commandRouter.pushToastMessage('success', 'Volumio Favs', `Starred "${title}"`);
        }
        if (typeof self.commandRouter.emitFavourites === 'function') {
          self.commandRouter.emitFavourites({ service: target.service, uri, favourite: true });
        }

        return self.libQ.resolve({ service: target.service, uri, favourite: true });
      }
      return origAddToFavourites.call(this, data);
    };

    playlistManager.removeFromFavourites = function wrappedRemoveFromFavourites(name, service, uri) {
      const target = self.extractTargetUri(uri, service);
      if (target) {
        self.store.unstarAlbum(target.targetUri);

        if (typeof self.commandRouter.pushToastMessage === 'function') {
          self.commandRouter.pushToastMessage('success', 'Volumio Favs', 'Removed from Volumio Favs');
        }
        if (typeof self.commandRouter.emitFavourites === 'function') {
          self.commandRouter.emitFavourites({
            service: target.service,
            uri: target.targetUri,
            favourite: false
          });
          if (target.fromVolfav) {
            self.commandRouter.emitFavourites({
              service: 'volumio_favs',
              uri: target.rawUri,
              favourite: false
            });
          }
        }

        return self.libQ.resolve({
          success: true,
          service: target.service,
          uri: target.targetUri,
          favourite: false
        });
      }
      return origRemoveFromFavourites.call(this, name, service, uri);
    };

    this.installed = true;
    this.logger.info('[volumio_favs] LibraryHook enabled for mpd albums and library folders');
    return true;
  }

  uninstall() {
    if (this._retryTimer) {
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
    if (!this.installed || !this._originals) {
      return;
    }
    const {
      mpdPlugin,
      playlistManager,
      origBrowse,
      origAddToFavourites,
      origRemoveFromFavourites
    } = this._originals;

    mpdPlugin.handleBrowseUri = origBrowse;
    playlistManager.addToFavourites = origAddToFavourites;
    playlistManager.removeFromFavourites = origRemoveFromFavourites;

    this._originals = null;
    this.installed = false;
    this.logger.info('[volumio_favs] LibraryHook restored original handlers');
  }
}

module.exports = {
  LibraryHook,
  ROOT_LIBRARY_URIS,
  resolveItemTitle
};
