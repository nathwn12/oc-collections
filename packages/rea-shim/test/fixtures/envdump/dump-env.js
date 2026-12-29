'use strict';

const fs = require('node:fs');

if (process.env.STUB_ARGV_FILE) {
  fs.writeFileSync(process.env.STUB_ARGV_FILE, JSON.stringify(process.argv.slice(2)));
}
fs.writeFileSync(process.env.STUB_ENV_PATH, JSON.stringify({
  offline: process.env.npm_config_offline === undefined ? null : process.env.npm_config_offline,
  args: process.argv.slice(2),
}));
require(process.env.STUB_SCRIPT);
