import type { Knex } from 'knex';

// V3 may be rolled out while the database is at migration 18, or before the restricted
// runtime role has its grants. Recheck on the next request so rollout needs no restart.
export async function monitorStorage(db: Knex): Promise<'ready' | 'migration' | 'permissions'> {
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
