// @ts-check

// V3 may be rolled out while the database is at migration 18, or before the restricted
// runtime role has its grants. Recheck on the next request so rollout needs no restart.
/**
 * Shared by Nest and the pre-build database check, including on Node without TS support.
 * @param {import('knex').Knex} db
 * @returns {Promise<'ready' | 'migration' | 'permissions'>}
 */
async function monitorStorage(db) {
  const {
    rows: [result],
  } = await db.raw(`
    with relations as (
      select to_regclass('jarvis_automations') as tasks, to_regclass('jarvis_automation_runs') as runs
    )
    select case
      when tasks is null or runs is null then 'migration'
      when not exists (
        select 1 from unnest(array['SELECT','INSERT','UPDATE','DELETE']) as needed(priv)
        where not has_table_privilege(tasks, priv) or not has_table_privilege(runs, priv)
      ) then 'ready'
      else 'permissions'
    end as state from relations
  `);
  return result.state;
}

module.exports = { monitorStorage };
