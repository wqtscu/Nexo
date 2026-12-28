'use strict';
const fs = require('node:fs');
const path = require('node:path');
const storage = require('../../app/runtime/windows-accounts.cjs');

// Source checkouts have no pinned executable. Only substitute the binary transform
// in these synthetic tests. Packaged Windows runs exercise the real DPAPI helper.
module.exports = function windowsAccountFixture(t) {
    if (!fs.existsSync(path.resolve(__dirname, '../../Nexo.Account.exe'))) {
        const {create} = storage;
        t.mock.method(storage, 'create', file => create(file, (_, bytes) => Buffer.from(bytes).reverse()));
    }
    return storage;
};
