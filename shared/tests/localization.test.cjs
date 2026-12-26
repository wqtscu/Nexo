const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),table=require('../locales/ui.json');
test('five UI languages cover identical keys and all literal localized labels',()=>{assert.deepEqual(Object.keys(table),['zh-Hans','zh-Hant','en','ja','ko']);const keys=Object.keys(table['zh-Hans']).sort();assert(keys.length>=260);for(const locale of Object.values(table)){assert.deepEqual(Object.keys(locale).sort(),keys);assert(Object.values(locale).every(x=>typeof x==='string'&&x.length));}const folder='macOS/Sources';for(const name of fs.readdirSync(path.join(root,folder),{recursive:true}).filter(x=>x.endsWith('.swift'))){const source=fs.readFileSync(path.join(root,folder,name),'utf8');for(const [,value] of source.matchAll(/L\("([^"\\]*(?:\\.[^"\\]*)*)"\)/g)){const key=value.replace(/\\n/g,'\n');if(/[\u4e00-\u9fff]/.test(key))assert(key in table.en,name+': '+key);}}});
test('all curated gallery titles and descriptions have five UI translations',()=>{for(const file of ['resources/research/presets.json','resources/materials/presets.json'])for(const item of JSON.parse(fs.readFileSync(path.join(root,file))))for(const key of [item.title,item.description])assert(key in table.en,key);});

test('workflow chat output counts agree with the archived result strings for zero, one and multiple items', () => {
    const {description} = require('../../app/workflows/chat-capabilities.cjs');
    const expected = {
        'zh-Hans': ['0 条', '1 条', '2 条'], 'zh-Hant': ['0 筆', '1 筆', '2 筆'],
        en: ['0 items', '1 item', '2 items'], ja: ['0 件', '1 件', '2 件'], ko: ['0개', '1개', '2개']
    };
    for (const [language, counts] of Object.entries(expected)) {
        for (const [count, label] of counts.entries()) {
            const result = {summary: {measurements: {count}}, receipt: {id: 'run'}, milliseconds: 1};
            const message = description({title: 'Analysis', version: '1'}, result, language);
            assert.equal(message.text.split('\n\n').at(-1), 'measurements · ' + label);
            const pattern = table[language][count === 1 ? '1 条' : '%ld 条'];
            assert.equal(pattern.replace('%ld', count), label);
        }
    }
});
test('bundled privacy information has a translation for each displayed paragraph in every UI language', () => {
  const notice = fs.readFileSync(path.join(root, 'macOS/store/StorePrivacy.txt'), 'utf8');
  const paragraphs = notice.split(/\r?\n/).filter(Boolean);
  assert(paragraphs.length > 0);
  for (const [language, labels] of Object.entries(table)) {
    for (const paragraph of paragraphs) assert(labels[paragraph]?.trim(), language + ': ' + paragraph);
  }
});
