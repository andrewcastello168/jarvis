const knex = require('knex');
const { provisionOwner } = require('../dist/admin/security');
const { loadApiEnv } = require('../dist/config');
loadApiEnv();
const db = knex(require('../knexfile.cjs'));
async function run() {
  const { JARVIS_OWNER_ID: id, JARVIS_OWNER_EMAIL: email, JARVIS_OWNER_PASSWORD: password } = process.env;
  if (!id || !email || !password) throw Error();
  await provisionOwner(db, id, email, password);
  console.log('Owner provisioned. Remove the bootstrap variables and sign in again.');
}
run()
  .catch(() => {
    console.error('Owner provisioning refused. Check credentials, database permissions and prior provisioning.');
    process.exitCode = 1;
  })
  .finally(() => db.destroy());
