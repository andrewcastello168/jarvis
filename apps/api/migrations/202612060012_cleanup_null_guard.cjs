exports.up = async function (db) {
  // A NULL dry-run flag must never bypass the cleanup function's write locks.
  await db.raw('alter function jarvis_cleanup(boolean, integer) returns null on null input');
};

exports.down = async function () {
  throw new Error('The cleanup NULL guard is forward-only.');
};
