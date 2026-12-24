const { checkLapseIssuer } = require('../dist/plugins/oauth');

async function check() {
  const origin = process.argv[2];
  if (!origin || !/^https:\/\/[a-z0-9.-]+$/i.test(origin) || new URL(origin).origin !== origin) {
    console.error('Provide only the public HTTPS issuer origin, without a path or trailing slash.');
    process.exitCode = 1;
    return;
  }
  const { status, ok } = await checkLapseIssuer(origin);
  if (ok) {
    console.log('Lapse OAuth metadata verified. Client registration, callback and account access remain untested.');
  } else {
    console.error('HTTP ' + status + (status === 200
      ? ' · Incompatible issuer metadata. Check the issuer, OAuth endpoints, S256 and items:read scope.'
      : ' · Check the Lapse deployment, integration settings and public access to OAuth discovery.'));
    process.exitCode = 1;
  }
}

check().catch(() => {
  console.error('Could not read public OAuth metadata. Check HTTPS, DNS, network access and the issuer origin.');
  process.exitCode = 1;
});
