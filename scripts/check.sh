#!/bin/sh
set -eu
node --check index.js
node --check bot/bot.js
node --check bot/export.js
node --check bot/service.js
node --check storage/s3.js
node --check db/seed.js
node --test tests/*.test.js
