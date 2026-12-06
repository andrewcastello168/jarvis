const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');

const envFile = path.resolve(__dirname, '../../.env');
const fileEnv = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
const env = { ...fileEnv, ...process.env };
const migrations = {
  tableName: 'jarvis_knex_migrations',
  directory: path.join(__dirname, 'migrations'),
};

function verifyHostedSchema(connection, done) {
  connection.query('select current_schema() as schema', (error, result) => {
    const failure = error ?? (result.rows[0]?.schema === 'jarvis' ? null :
      new Error('The hosted database role must default to the jarvis schema.'));
    if (failure) {
      connection.end(() => done(failure));
      return;
    }
    done(null, connection);
  });
}

function hostedDatabase() {
  try {
    const url = new URL(env.JARVIS_DATABASE_URL);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.hostname || !url.username || !url.password || url.pathname.length < 2 ||
      url.search || url.hash) throw new Error();
    return {
      client: 'pg',
      connection: {
        connectionString: url.href,
        ssl: { rejectUnauthorized: true, ...(env.JARVIS_DATABASE_CA_BASE64 ?
          { ca: Buffer.from(env.JARVIS_DATABASE_CA_BASE64, 'base64').toString('utf8') } : {}) },
        connectionTimeoutMillis: 3000,
      },
      pool: { min: 0, max: 3, idleTimeoutMillis: 10000, afterCreate: verifyHostedSchema },
      acquireConnectionTimeout: 4000,
      migrations: { ...migrations, schemaName: 'jarvis' },
    };
  } catch {
    throw new Error('Configure JARVIS_DATABASE_URL as a PostgreSQL URL with credentials and no query parameters.');
  }
}

function localDatabase() {
  if (!env.JARVIS_DB_PASSWORD) throw new Error('Set JARVIS_DB_PASSWORD in the repository root .env using .env.example.');
  return {
    client: 'pg',
    connection: { host: '127.0.0.1', port: 55432, database: 'jarvis_dev', user: 'jarvis_dev',
      password: env.JARVIS_DB_PASSWORD, ssl: false, connectionTimeoutMillis: 3000 },
    migrations,
  };
}

module.exports = env.VERCEL === '1' || env.NODE_ENV === 'production' || env.JARVIS_DATABASE_URL
  ? hostedDatabase() : localDatabase();
