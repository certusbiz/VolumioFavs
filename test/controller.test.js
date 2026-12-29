'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');

// Minimal mock for kew and v-conf so ControllerVolfav can be tested without Volumio runtime.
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
      p.fail = (fn) => p.catch(fn);
      return {
        promise: p,
        resolve: res,
        reject: rej
      };
    }
  };
}

class MockVConf {
  constructor() {
    this.data = {};
  }
  loadFile(filePath) {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    for (const [k, v] of Object.entries(raw)) {
      this.data[k] = v && typeof v === 'object' && 'value' in v ? v.value : v;
    }
  }
  get(key) {
    return this.data[key];
  }
  set(key, val) {
    this.data[key] = val;
  }
}

function loadControllerWithMocks() {
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'kew') return makeKewMock();
    if (request === 'v-conf') return MockVConf;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[require.resolve('../index.js')];
    return require('../index.js');
  } finally {
    Module._load = originalLoad;
  }
}

test('ControllerVolfav lifecycle, browse, explodeUri, and settings work end-to-end', async () => {
  const ControllerVolumioFavs = loadControllerWithMocks();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'volumio-favs-ctrl-'));
  const configFile = path.join(root, 'config.json');
  fs.copyFileSync(path.join(__dirname, '..', 'config.json'), configFile);

  const browseSources = [];
  const toasts = [];
  const executed = [];

  const mockContext = {
    logger: { info() {}, error() {} },
    configManager: {},
    coreCommand: {
      sharedVars: { get: () => 'en' },
      pluginManager: { getConfigurationFile: () => configFile },
      volumioAddToBrowseSources: (src) => browseSources.push(src),
      volumioRemoveToBrowseSources: (name) => {
        const idx = browseSources.findIndex((s) => s.name === name);
        if (idx >= 0) browseSources.splice(idx, 1);
      },
      volumioUpdateToBrowseSources: (oldName, next) => {
        const idx = browseSources.findIndex((s) => s.name === oldName);
        if (idx >= 0) browseSources[idx] = next;
      },
      pushToastMessage: (type, title, msg) => toasts.push({ type, title, msg }),
      executeOnPlugin: (type, name, method, arg) => {
        executed.push({ type, name, method, arg });
        if (method === 'explodeUri') {
          return Promise.resolve([{ service: 'mpd', uri: 'music-library/USB/track1.flac', title: 'Track 1' }]);
        }
        return Promise.resolve({ navigation: { lists: [] } });
      },
      i18nJson: (_dictPath, _defaultDictPath, uiPath) =>
        Promise.resolve(JSON.parse(fs.readFileSync(uiPath, 'utf8')))
    }
  };

  const ctrl = new ControllerVolumioFavs(mockContext);
  await ctrl.onVolumioStart();
  // Use ephemeral port so test never collides with local processes
  ctrl.config.set('webManagerPort', 0);
  await ctrl.onStart();

  try {
    assert.equal(browseSources.length, 1);
    assert.equal(browseSources[0].name, 'Volumio Favs');

    await ctrl.manageAlbumsFromSettings({
      addAlbumUri: 'albums://Coltrane/Blue%20Train',
      removeAlbumUri: { value: '' }
    });

    const nav = await ctrl.handleBrowseUri('music_service/volumio_favs');
    const albumItem = nav.navigation.lists[0].items[0];
    assert.equal(albumItem.title, 'Blue Train');

    const tracks = await ctrl.explodeUri(albumItem.uri);
    assert.equal(tracks.length, 1);
    assert.equal(executed[0].name, 'mpd');
    assert.equal(executed[0].arg, 'albums://Coltrane/Blue%20Train');

    await ctrl.saveGeneralSettings({
      browseTitle: 'My Favs',
      layoutMode: { value: 'folders' },
      albumTapAction: { value: 'browse' },
      sortOrder: { value: 'recent' }
    });
    assert.equal(browseSources[0].name, 'My Favs');

    const uiConf = await ctrl.getUIConfig();
    assert.equal(uiConf.sections[0].content[0].value, 'My Favs');
    assert.equal(uiConf.sections[3].content[1].options.length, 2);

    // Invalid port and invalid URI are rejected with error toasts without mutating state
    await ctrl.saveWebManagerSettings({ webManagerEnabled: true, webManagerPort: 80 });
    assert.equal(ctrl.config.get('webManagerPort'), 0);
    await ctrl.manageAlbumsFromSettings({ addAlbumUri: 'file:///etc/passwd', removeAlbumUri: '' });
    assert.equal(ctrl.store.listStarredAlbums().length, 1);
    assert.ok(toasts.some((t) => t.type === 'error'));

    assert.ok(toasts.length >= 2);
  } finally {
    await ctrl.onStop();
    assert.equal(browseSources.length, 0);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
