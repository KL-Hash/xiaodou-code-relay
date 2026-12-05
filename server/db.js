const config = require('./config');

if (config.usePostgres) {
  module.exports = require('./db-postgres');
} else {
  module.exports = require('./db-sqlite');
}
