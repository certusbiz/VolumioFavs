'use strict';

const path = require('path');

function requireVolumioDep(name) {
  try {
    return require(name);
  } catch (_) {
    return require(path.join('/volumio/node_modules', name));
  }
}

const libQ = requireVolumioDep('kew');
const VConf = requireVolumioDep('v-conf');

const { FavoritesStore, isValidAlbumOrFolderUri } = require('./lib/favoritesStore');
const { ROOT_URI, buildNavigation, decodePlayUri } = require('./lib/browseBuilder');
const { WebManagerServer } = require('./lib/webManager');
const { LibraryHook } = require('./lib/libraryHook');

const LAYOUT_LABELS = {
  sections: 'Grouped Sections (One Page)',
  flat: 'Flat Combined List',
  folders: 'Sub-folders (Albums / Webradio / Songs)'
};

const TAP_LABELS = {
  play: 'Play Entire Album Immediately',
  browse: 'Open Album Tracklist'
};

const SORT_LABELS = {
  alpha: 'Alphabetical (Title / Artist)',
  recent: 'Recently Added First',
  native: 'Native Volumio Order'
};

function unwrapSelectValue(val, fallback) {
  if (val && typeof val === 'object' && val.value !== undefined) {
    return val.value;
  }
  return val !== undefined && val !== null ? val : fallback;
}

class ControllerVolumioFavs {
  constructor(context) {
    this.context = context;
    this.commandRouter = this.context.coreCommand;
    this.logger = this.context.logger;
    this.configManager = this.context.configManager;
    this.currentBrowseTitle = null;
    this.webManager = null;
  }

  onVolumioStart() {
    const configFile = this.commandRouter.pluginManager.getConfigurationFile(
      this.context,
      'config.json'
    );
    this.config = new VConf();
    this.config.loadFile(configFile);

    const dataDir = path.dirname(configFile);
    this.store = new FavoritesStore({
      starredAlbumsFile: path.join(dataDir, 'starred-albums.json')
    });
    this.libraryHook = new LibraryHook({
      commandRouter: this.commandRouter,
      store: this.store,
      logger: this.logger,
      libQ
    });

    return libQ.resolve();
  }

  onStart() {
    this.addToBrowseSources();
    this.syncLibraryHook();
    return this.syncWebManager();
  }

  onStop() {
    this.removeFromBrowseSources();
    if (this.libraryHook) {
      this.libraryHook.uninstall();
    }
    return this.stopWebManager();
  }

  onRestart() {
    return this.onStop().then(() => this.onStart());
  }

  getConfigurationFiles() {
    return ['config.json'];
  }

  getSettings() {
    const rawPort = this.config.get('webManagerPort');
    return {
      browseTitle: this.config.get('browseTitle') || 'Volumio Favs',
      layoutMode: this.config.get('layoutMode') || 'sections',
      albumTapAction: this.config.get('albumTapAction') || 'play',
      sortOrder: this.config.get('sortOrder') || 'alpha',
      includeStarredAlbums: this.config.get('includeStarredAlbums') !== false,
      includeFavoriteRadios: this.config.get('includeFavoriteRadios') !== false,
      includeMyWebRadios: this.config.get('includeMyWebRadios') !== false,
      includeFavoriteSongs: this.config.get('includeFavoriteSongs') !== false,
      syncPlaylistEnabled: this.config.get('syncPlaylistEnabled') !== false,
      syncPlaylistName: this.config.get('syncPlaylistName') || 'Favorite Albums',
      hookNativeLibraryMenus: this.config.get('hookNativeLibraryMenus') !== false,
      webManagerEnabled: this.config.get('webManagerEnabled') !== false,
      webManagerPort: rawPort === undefined || rawPort === null ? 3099 : Number(rawPort)
    };
  }

  addToBrowseSources() {
    const title = this.config.get('browseTitle') || 'Volumio Favs';
    this.currentBrowseTitle = title;
    this.commandRouter.volumioAddToBrowseSources({
      name: title,
      uri: ROOT_URI,
      plugin_type: 'music_service',
      plugin_name: 'volumio_favs',
      albumart: '/albumart?sourceicon=music_service/volumio_favs/assets/icon.svg'
    });
  }

  removeFromBrowseSources() {
    if (this.currentBrowseTitle) {
      this.commandRouter.volumioRemoveToBrowseSources(this.currentBrowseTitle);
      this.currentBrowseTitle = null;
    }
  }

  refreshBrowseSourceTitle() {
    const nextTitle = this.config.get('browseTitle') || 'Volumio Favs';
    if (this.currentBrowseTitle && this.currentBrowseTitle !== nextTitle) {
      this.commandRouter.volumioUpdateToBrowseSources(this.currentBrowseTitle, {
        name: nextTitle,
        uri: ROOT_URI,
        plugin_type: 'music_service',
        plugin_name: 'volumio_favs',
        albumart: '/albumart?sourceicon=music_service/volumio_favs/assets/icon.svg'
      });
      this.currentBrowseTitle = nextTitle;
    }
  }

  browseLibraryUri(uri) {
    const targetUri = String(uri || 'albums://');
    const pluginName = targetUri.startsWith('webradio') ? 'webradio' : 'mpd';
    try {
      const result = this.commandRouter.executeOnPlugin('music_service', pluginName, 'handleBrowseUri', targetUri);
      if (result && typeof result.then === 'function') {
        return Promise.resolve(result);
      }
    } catch (_) {
      // Fallback to Volumio's local REST browse endpoint below.
    }

    if (typeof fetch === 'function') {
      return fetch(`http://127.0.0.1:3000/api/v1/browse?uri=${encodeURIComponent(targetUri)}`).then((res) =>
        res.ok ? res.json() : { navigation: { lists: [] } }
      );
    }
    return Promise.resolve({ navigation: { lists: [] } });
  }

  playLibraryItem(item) {
    if (!item || !item.uri) {
      return Promise.reject(new Error('Missing item uri'));
    }
    if (typeof this.commandRouter.replaceAndPlay !== 'function') {
      return Promise.reject(new Error('Volumio replaceAndPlay unavailable'));
    }
    return Promise.resolve(
      this.commandRouter.replaceAndPlay({
        service: item.service || 'mpd',
        uri: item.uri,
        title: item.title || ''
      })
    );
  }

  syncLibraryHook() {
    if (!this.libraryHook) {
      return;
    }
    if (this.getSettings().hookNativeLibraryMenus) {
      this.libraryHook.install();
    } else {
      this.libraryHook.uninstall();
    }
  }

  syncWebManager() {
    const settings = this.getSettings();
    if (!settings.webManagerEnabled) {
      return this.stopWebManager();
    }

    if (this.webManager && this.webManager.port === settings.webManagerPort) {
      return libQ.resolve();
    }

    return this.stopWebManager().then(() => {
      const defer = libQ.defer();
      this.webManager = new WebManagerServer({
        port: settings.webManagerPort,
        store: this.store,
        getSettings: () => this.getSettings(),
        browseUri: (uri) => this.browseLibraryUri(uri),
        playUri: (item) => this.playLibraryItem(item),
        logger: this.logger
      });
      this.webManager.start().then(
        () => defer.resolve(),
        (err) => {
          this.logger.error(`[volumio_favs] Failed to start Web Manager: ${err.message}`);
          defer.resolve();
        }
      );
      return defer.promise;
    });
  }

  stopWebManager() {
    if (!this.webManager) {
      return libQ.resolve();
    }
    const server = this.webManager;
    this.webManager = null;
    const defer = libQ.defer();
    server.stop().then(() => defer.resolve(), (err) => {
      this.logger.error(`[volumio_favs] Error stopping Web Manager: ${err.message}`);
      defer.resolve();
    });
    return defer.promise;
  }

  handleBrowseUri(curUri) {
    const defer = libQ.defer();
    try {
      const settings = this.getSettings();
      const favorites = this.store.getAllFavorites(settings);
      const nav = buildNavigation(curUri, favorites, settings);
      defer.resolve(nav);
    } catch (err) {
      this.logger.error(`[volumio_favs] handleBrowseUri error for ${curUri}: ${err.message}`);
      defer.reject(err);
    }
    return defer.promise;
  }

  explodeUri(uri) {
    const defer = libQ.defer();
    const decoded = decodePlayUri(uri);
    if (!decoded) {
      defer.reject(new Error(`Invalid VolumioFavs explode URI: ${uri}`));
      return defer.promise;
    }

    try {
      const result = this.commandRouter.executeOnPlugin(
        'music_service',
        decoded.service || 'mpd',
        'explodeUri',
        decoded.targetUri
      );
      Promise.resolve(result).then(
        (tracks) => defer.resolve(Array.isArray(tracks) ? tracks : [tracks].filter(Boolean)),
        (err) => {
          this.logger.error(`[volumio_favs] explodeUri failed for ${decoded.targetUri}: ${err.message}`);
          defer.reject(err);
        }
      );
    } catch (err) {
      this.logger.error(`[volumio_favs] explodeUri exception: ${err.message}`);
      defer.reject(err);
    }
    return defer.promise;
  }

  search(query) {
    const defer = libQ.defer();
    const q = query && query.value ? String(query.value).trim().toLowerCase() : '';
    if (!q) {
      defer.resolve([]);
      return defer.promise;
    }

    const settings = this.getSettings();
    const favorites = this.store.getAllFavorites(settings);
    const { toBrowseItem } = require('./lib/browseBuilder');
    const matches = [...favorites.albums, ...favorites.radios, ...favorites.songs]
      .filter(
        (item) =>
          item.title.toLowerCase().includes(q) ||
          (item.artist && item.artist.toLowerCase().includes(q)) ||
          (item.album && item.album.toLowerCase().includes(q))
      )
      .map((item) => toBrowseItem(item, settings));

    if (matches.length === 0) {
      defer.resolve([]);
      return defer.promise;
    }

    defer.resolve([
      {
        title: `${settings.browseTitle} Matches`,
        icon: 'fa fa-star',
        availableListViews: ['list', 'grid'],
        items: matches
      }
    ]);
    return defer.promise;
  }

  getUIConfig() {
    const defer = libQ.defer();
    const langCode = this.commandRouter.sharedVars.get('language_code');

    Promise.resolve(
      this.commandRouter.i18nJson(
        path.join(__dirname, 'i18n', `strings_${langCode}.json`),
        path.join(__dirname, 'i18n', 'strings_en.json'),
        path.join(__dirname, 'UIConfig.json')
      )
    )
      .then((uiconf) => {
        const s = this.getSettings();

        // Section 0: General & Display
        uiconf.sections[0].content[0].value = s.browseTitle;
        uiconf.sections[0].content[1].value = {
          value: s.layoutMode,
          label: LAYOUT_LABELS[s.layoutMode] || LAYOUT_LABELS.sections
        };
        uiconf.sections[0].content[2].value = {
          value: s.albumTapAction,
          label: TAP_LABELS[s.albumTapAction] || TAP_LABELS.play
        };
        uiconf.sections[0].content[3].value = {
          value: s.sortOrder,
          label: SORT_LABELS[s.sortOrder] || SORT_LABELS.alpha
        };

        // Section 1: Sources & Playlist Sync
        uiconf.sections[1].content[0].value = s.includeStarredAlbums;
        uiconf.sections[1].content[1].value = s.includeFavoriteRadios;
        uiconf.sections[1].content[2].value = s.includeMyWebRadios;
        uiconf.sections[1].content[3].value = s.includeFavoriteSongs;
        uiconf.sections[1].content[4].value = s.syncPlaylistEnabled;
        uiconf.sections[1].content[5].value = s.syncPlaylistName;
        uiconf.sections[1].content[6].value = s.hookNativeLibraryMenus;

        // Section 2: Cover-Art Web Manager
        uiconf.sections[2].content[0].value = s.webManagerEnabled;
        uiconf.sections[2].content[1].value = s.webManagerPort;
        const hostIp = this.getDeviceHostForUi();
        uiconf.sections[2].content[2].onClick.url = `http://${hostIp}:${s.webManagerPort}`;

        // Section 3: Manual Star / Unstar Albums
        const starred = this.store.listStarredAlbums();
        const albumOptions = [{ value: '', label: '-- Select an album --' }].concat(
          starred.map((a) => ({
            value: a.uri,
            label: a.artist ? `${a.title} — ${a.artist}` : a.title
          }))
        );
        uiconf.sections[3].content[1].options = albumOptions;
        uiconf.sections[3].content[1].value = albumOptions[0];

        defer.resolve(uiconf);
      })
      .catch((err) => {
        this.logger.error(`[volumio_favs] getUIConfig failed: ${err}`);
        defer.reject(new Error('Failed to load VolumioFavs UI config'));
      });

    return defer.promise;
  }

  getDeviceHostForUi() {
    try {
      const net = this.commandRouter.executeOnPlugin('system_controller', 'network', 'getCachedIPAddresses');
      if (net && typeof net === 'object') {
        const candidates = [net.eth0, net.wlan0, ...Object.values(net)].filter(
          (ip) => typeof ip === 'string' && ip && ip !== '127.0.0.1'
        );
        const lanIp = candidates.find((ip) => ip !== '192.168.211.1');
        if (lanIp) return lanIp;
        if (candidates[0]) return candidates[0];
      }
    } catch (_) {
      // Fallback below
    }
    return 'volumio.local';
  }

  saveGeneralSettings(data) {
    const browseTitle =
      String(data.browseTitle || 'Volumio Favs')
        .trim()
        .slice(0, 80) || 'Volumio Favs';
    const layoutMode = unwrapSelectValue(data.layoutMode, 'sections');
    const albumTapAction = unwrapSelectValue(data.albumTapAction, 'play');
    const sortOrder = unwrapSelectValue(data.sortOrder, 'alpha');

    this.config.set('browseTitle', browseTitle);
    this.config.set('layoutMode', layoutMode);
    this.config.set('albumTapAction', albumTapAction);
    this.config.set('sortOrder', sortOrder);

    this.refreshBrowseSourceTitle();
    this.commandRouter.pushToastMessage('success', 'Volumio Favs', 'Display & playback settings saved');
    return libQ.resolve();
  }

  saveSourceSettings(data) {
    this.config.set('includeStarredAlbums', Boolean(data.includeStarredAlbums));
    this.config.set('includeFavoriteRadios', Boolean(data.includeFavoriteRadios));
    this.config.set('includeMyWebRadios', Boolean(data.includeMyWebRadios));
    this.config.set('includeFavoriteSongs', Boolean(data.includeFavoriteSongs));
    this.config.set('syncPlaylistEnabled', Boolean(data.syncPlaylistEnabled));
    this.config.set(
      'syncPlaylistName',
      String(data.syncPlaylistName || 'Favorite Albums')
        .trim()
        .slice(0, 80)
    );
    this.config.set('hookNativeLibraryMenus', Boolean(data.hookNativeLibraryMenus));

    this.syncLibraryHook();
    this.commandRouter.pushToastMessage('success', 'Volumio Favs', 'Favorite source settings saved');
    return libQ.resolve();
  }

  saveWebManagerSettings(data) {
    const enabled = Boolean(data.webManagerEnabled);
    const parsedPort = Number(data.webManagerPort);
    if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      this.commandRouter.pushToastMessage(
        'error',
        'Volumio Favs',
        'Web Manager port must be an integer between 1024 and 65535'
      );
      return libQ.resolve();
    }

    this.config.set('webManagerEnabled', enabled);
    this.config.set('webManagerPort', parsedPort);

    return this.syncWebManager().then(() => {
      this.commandRouter.pushToastMessage('success', 'Volumio Favs', 'Web Manager settings saved');
    });
  }

  manageAlbumsFromSettings(data) {
    const addUri = String(data.addAlbumUri || '').trim();
    const removeUri = String(unwrapSelectValue(data.removeAlbumUri, '') || '').trim();
    const actions = [];

    if (addUri) {
      if (!isValidAlbumOrFolderUri(addUri)) {
        this.commandRouter.pushToastMessage(
          'error',
          'Volumio Favs',
          'URI must start with albums://, artists://, genres://, or music-library/'
        );
        return libQ.resolve();
      }
      const title = decodeURIComponent(path.posix.basename(addUri) || addUri);
      this.store.starAlbum({
        uri: addUri,
        title,
        service: 'mpd',
        itemType: addUri.startsWith('albums://') ? 'album' : 'folder'
      });
      actions.push(`Starred ${title}`);
    }

    if (removeUri) {
      if (this.store.unstarAlbum(removeUri)) {
        actions.push('Removed selected album');
      }
    }

    if (actions.length === 0) {
      this.commandRouter.pushToastMessage('info', 'Volumio Favs', 'Nothing changed');
    } else {
      this.commandRouter.pushToastMessage('success', 'Volumio Favs', actions.join(' & '));
    }

    return libQ.resolve();
  }
}

module.exports = ControllerVolumioFavs;
