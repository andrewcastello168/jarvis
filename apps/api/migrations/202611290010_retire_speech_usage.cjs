const initial = require('./202611290009_phase_7_voice.cjs');

exports.up = async function (db) {
  // Serialized with the existence check so a legacy writer cannot race the drop.
  await db.raw('lock table ?? in access exclusive mode', ['jarvis_speech_usage']);
  if (await db('jarvis_speech_usage').first('request_id')) {
    await db.schema.renameTable('jarvis_speech_usage', 'jarvis_legacy_speech_usage');
  } else {
    await db.schema.dropTable('jarvis_speech_usage');
  }
};

exports.down = async function (db) {
  if (await db.schema.hasTable('jarvis_legacy_speech_usage')) {
    await db.schema.renameTable('jarvis_legacy_speech_usage', 'jarvis_speech_usage');
  } else {
    await initial.up(db);
  }
};
