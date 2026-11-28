const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');

const envFile = path.resolve(__dirname, '../../.env');
const fileEnv = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
const password = process.env.JARVIS_DB_PASSWORD ?? fileEnv.JARVIS_DB_PASSWORD;

if (!password) {
  throw new Error('Set JARVIS_DB_PASSWORD in the repository root .env using .env.example.');
}

module.exports = {
  client: 'pg',
  connection: {
    host: '127.0.0.1',
    port: 55432,
    database: 'jarvis_dev',
    user: 'jarvis_dev',
    password,
    ssl: false,
    connectionTimeoutMillis: 3000,
  },
  migrations: {
    tableName: 'jarvis_knex_migrations',
    directory: path.join(__dirname, 'migrations'),
  },
};
