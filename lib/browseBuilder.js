'use strict';

const { sortItems } = require('./favoritesStore');

const ROOT_URI = 'music_service/volumio_favs';
const SUB_ALBUMS = `${ROOT_URI}/albums`;
const SUB_RADIOS = `${ROOT_URI}/radios`;
const SUB_SONGS = `${ROOT_URI}/songs`;
const PLAY_PREFIX = `${ROOT_URI}/play`;

/**
 * Encode an album/folder URI into a volumio_favs play URI so Volumio triggers explodeUri on tap.
 */
function encodePlayUri(targetUri, service = 'mpd') {
  return `${PLAY_PREFIX}?target=${encodeURIComponent(targetUri)}&svc=${encodeURIComponent(service || 'mpd')}`;
}

/**
 * Decode a volumio_favs play URI back into { targetUri, service }.
 */
function decodePlayUri(uri) {
  if (!uri || !String(uri).startsWith(PLAY_PREFIX)) {
    return null;
  }
  const queryIdx = uri.indexOf('?');
  if (queryIdx < 0) {
    return null;
  }
  const params = new URLSearchParams(uri.slice(queryIdx + 1));
  const targetUri = params.get('target');
  if (!targetUri) {
    return null;
  }
  return {
    targetUri,
    service: params.get('svc') || 'mpd'
  };
}

/**
 * Convert an internal normalized favorite entry into a Volumio Browse UI item.
 */
function toBrowseItem(entry, settings = {}) {
  if (entry.kind === 'album') {
    const tapAction = settings.albumTapAction || 'play';
    if (tapAction === 'browse') {
      return {
        service: entry.service || 'mpd',
        type: 'folder-with-favourites',
        title: entry.title,
        artist: entry.artist || '',
        album: entry.album || entry.title,
        albumart: entry.albumart || '',
        icon: entry.icon || (entry.itemType === 'folder' ? 'fa fa-folder-open' : 'fa fa-music'),
        uri: entry.uri,
        favourite: true,
        favorite: true
      };
    }

    return {
      service: 'volumio_favs',
      type: 'song',
      title: entry.title,
      artist: entry.artist || '',
      album: entry.album || entry.title,
      albumart: entry.albumart || '',
      icon: entry.icon || 'fa fa-music',
      uri: encodePlayUri(entry.uri, entry.service || 'mpd'),
      favourite: true,
      favorite: true
    };
  }

  if (entry.kind === 'radio') {
    return {
      service: entry.service || 'webradio',
      type: entry.itemType === 'mywebradio' ? 'mywebradio' : 'webradio',
      title: entry.title,
      albumart: entry.albumart || '',
      icon: 'fa fa-microphone',
      uri: entry.uri,
      favourite: true,
      favorite: true
    };
  }

  return {
    service: entry.service || 'mpd',
    type: 'song',
    title: entry.title,
    artist: entry.artist || '',
    album: entry.album || '',
    albumart: entry.albumart || '',
    icon: 'fa fa-music',
    uri: entry.uri,
    favourite: true,
    favorite: true
  };
}

function makeList(title, icon, items) {
  return {
    title,
    icon,
    availableListViews: ['list', 'grid'],
    items
  };
}

function emptyNoticeItem(port) {
  return {
    service: 'volumio_favs',
    type: 'item-no-menu',
    title: `No favorites yet — star songs/radios in Volumio or albums at :${port || 3099}`,
    icon: 'fa fa-info-circle',
    uri: ROOT_URI
  };
}

/**
 * Build a Volumio Browse navigation response for a volumio_favs URI.
 */
function buildNavigation(curUri, favorites, settings = {}) {
  const { albums = [], radios = [], songs = [] } = favorites;
  const layoutMode = settings.layoutMode || 'sections';
  const port = settings.webManagerPort || 3099;

  if (curUri === SUB_ALBUMS) {
    const items = albums.map((entry) => toBrowseItem(entry, settings));
    return {
      navigation: {
        prev: { uri: ROOT_URI },
        lists: [
          makeList(
            'Favorite Albums',
            'fa fa-folder-open',
            items.length ? items : [emptyNoticeItem(port)]
          )
        ]
      }
    };
  }

  if (curUri === SUB_RADIOS) {
    const items = radios.map((entry) => toBrowseItem(entry, settings));
    return {
      navigation: {
        prev: { uri: ROOT_URI },
        lists: [
          makeList(
            'Favorite Webradios',
            'fa fa-microphone',
            items.length ? items : [emptyNoticeItem(port)]
          )
        ]
      }
    };
  }

  if (curUri === SUB_SONGS) {
    const items = songs.map((entry) => toBrowseItem(entry, settings));
    return {
      navigation: {
        prev: { uri: ROOT_URI },
        lists: [
          makeList(
            'Favorite Songs',
            'fa fa-music',
            items.length ? items : [emptyNoticeItem(port)]
          )
        ]
      }
    };
  }

  if (curUri !== ROOT_URI) {
    throw new Error(`Unsupported VolumioFavs URI: ${curUri}`);
  }

  if (layoutMode === 'folders') {
    const folderItems = [];
    if (settings.includeStarredAlbums !== false || settings.syncPlaylistEnabled !== false) {
      folderItems.push({
        service: 'volumio_favs',
        type: 'folder',
        title: `Albums (${albums.length})`,
        icon: 'fa fa-folder-open',
        uri: SUB_ALBUMS
      });
    }
    if (settings.includeFavoriteRadios !== false || settings.includeMyWebRadios !== false) {
      folderItems.push({
        service: 'volumio_favs',
        type: 'folder',
        title: `Webradio Stations (${radios.length})`,
        icon: 'fa fa-microphone',
        uri: SUB_RADIOS
      });
    }
    if (settings.includeFavoriteSongs !== false) {
      folderItems.push({
        service: 'volumio_favs',
        type: 'folder',
        title: `Songs (${songs.length})`,
        icon: 'fa fa-music',
        uri: SUB_SONGS
      });
    }
    return {
      navigation: {
        prev: { uri: '/' },
        lists: [
          makeList(
            settings.browseTitle || 'Volumio Favs',
            'fa fa-star',
            folderItems.length ? folderItems : [emptyNoticeItem(port)]
          )
        ]
      }
    };
  }

  if (layoutMode === 'flat') {
    const combined = sortItems(
      [...albums, ...radios, ...songs],
      settings.sortOrder || 'alpha'
    ).map((entry) => toBrowseItem(entry, settings));

    return {
      navigation: {
        prev: { uri: '/' },
        lists: [
          makeList(
            settings.browseTitle || 'Volumio Favs',
            'fa fa-star',
            combined.length ? combined : [emptyNoticeItem(port)]
          )
        ]
      }
    };
  }

  // Default: 'sections' — grouped sections on a single page.
  const lists = [];
  if (albums.length > 0) {
    lists.push(
      makeList(
        'Favorite Albums',
        'fa fa-folder-open',
        albums.map((entry) => toBrowseItem(entry, settings))
      )
    );
  }
  if (radios.length > 0) {
    lists.push(
      makeList(
        'Favorite Webradios',
        'fa fa-microphone',
        radios.map((entry) => toBrowseItem(entry, settings))
      )
    );
  }
  if (songs.length > 0) {
    lists.push(
      makeList(
        'Favorite Songs',
        'fa fa-music',
        songs.map((entry) => toBrowseItem(entry, settings))
      )
    );
  }

  if (lists.length === 0) {
    lists.push(
      makeList(
        settings.browseTitle || 'Volumio Favs',
        'fa fa-star',
        [emptyNoticeItem(port)]
      )
    );
  }

  return {
    navigation: {
      prev: { uri: '/' },
      lists
    }
  };
}

module.exports = {
  ROOT_URI,
  SUB_ALBUMS,
  SUB_RADIOS,
  SUB_SONGS,
  PLAY_PREFIX,
  encodePlayUri,
  decodePlayUri,
  toBrowseItem,
  buildNavigation
};
