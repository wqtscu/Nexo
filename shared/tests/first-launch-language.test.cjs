const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createStudio} = require('../studio-core.cjs');

const projectRoot = path.resolve(__dirname, '../..');

test('the first launch adopts the native language and later launches respect the saved choice', async t => {
  const build = path.join(projectRoot, 'build');
  await fs.mkdir(build, {recursive: true});
  const base = await fs.mkdtemp(path.join(build, 'first-language-'));
  t.after(() => fs.rm(base, {recursive: true, force: true}));

  async function launch(name, initialLanguage, changeLanguage) {
    const studio = createStudio({projectRoot, dataRoot: path.join(base, name), initialLanguage, storeBuild: true, emit() {}});
    try {
      await studio.initialize();
      const settings = await studio.handlers.settingsGet();
      if (changeLanguage) await studio.handlers.preferencesSave({patch: {language: changeLanguage}});
      return settings.preferences;
    } finally {
      await studio.close();
    }
  }

  assert.equal((await launch('fresh', 'en', 'ja')).language, 'en');
  assert.equal((await launch('fresh', 'zh-Hans')).language, 'ja');
  assert.equal((await launch('cli')).language, 'zh-Hans');
  assert.equal((await launch('invalid', 'unknown')).language, 'zh-Hans');

  for (const [name, prefs] of [['legacy', {language: 'zh-Hans'}], ['missing', {}]]) {
    const folder = path.join(base, name);
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, 'settings.json'), JSON.stringify({interfaceRevision: 19, preferences: {theme: 'dark', ...prefs}}));
    const updated = await launch(name, 'ko');
    assert.equal(updated.language, prefs.language ?? 'ko');
    assert.equal(updated.theme, 'dark');
  }
});
