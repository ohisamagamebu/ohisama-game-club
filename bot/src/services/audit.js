import { query } from '../db.js';
export async function audit(data){
  const d=data || {};
  await query(
    'INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,before_state,after_state,success,detail) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8)',
    [d.actorId || null,d.action,d.targetType || null,d.targetId || null,
      d.beforeState == null ? null : JSON.stringify(d.beforeState),
      d.afterState == null ? null : JSON.stringify(d.afterState),
      d.success !== false,d.detail || null]
  );
}
