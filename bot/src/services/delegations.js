import { pool } from '../db.js';

const RECOVERY_PERMISSION = 'recovery:progress';
const TASK_PERMISSION = 'recovery:tasks';

async function assertRoleChangesEnabled(db) {
  const stop = await db.query("SELECT value FROM system_settings WHERE key='emergency_stop' FOR SHARE");
  const setting = stop.rows[0]?.value;
  // Fail closed: missing or malformed emergency-stop state must not allow
  // privilege grants or revocations to proceed under uncertain conditions.
  if (!setting || typeof setting !== 'object' || typeof setting.enabled !== 'boolean') {
    throw new Error('緊急停止設定を確認できないため、安全のため代理権限の変更を停止しました。');
  }
  if (setting.enabled) {
    throw new Error('緊急停止中は代理権限の変更を実行できません。');
  }
}

/**
 * Grant the only currently supported proxy scope: updating recovery progress
 * while emergency stop is active. A real server/blog administrator must call
 * this function; callers are checked again at the command boundary.
 */
export async function grantRecoveryProxy({ userId, grantedBy, hours, scope = 'progress' }) {
  const duration = Number(hours);
  if (!['progress','tasks','both'].includes(scope)) throw new Error('代理権限の範囲が不正です。');
  const permissions = scope === 'tasks' ? [TASK_PERMISSION] : scope === 'both' ? [RECOVERY_PERMISSION, TASK_PERMISSION] : [RECOVERY_PERMISSION];
  if (!Number.isInteger(duration) || duration < 1 || duration > 720) {
    throw new Error('代理権限の有効期間は1〜720時間で指定してください。');
  }
  if (!userId || !grantedBy || userId === grantedBy) {
    throw new Error('代理対象と付与者を確認してください。');
  }
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await assertRoleChangesEnabled(db);
    const result = await db.query(
      "INSERT INTO admin_delegations (discord_user_id,granted_by_discord_id,permissions,valid_from,valid_until) VALUES ($1,$2,$3::jsonb,NOW(),NOW()+($4::int * interval '1 hour')) RETURNING id,discord_user_id,granted_by_discord_id,valid_from,valid_until",
      [userId, grantedBy, JSON.stringify(permissions), duration]
    );
    const delegation = result.rows[0];
    await db.query(
      "INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,after_state,success) VALUES ($1,'admin.proxy_grant','admin_delegation',$2,$3::jsonb,true)",
      [grantedBy, delegation.id, JSON.stringify({ userId, permissions, validUntil: delegation.valid_until })]
    );
    await db.query('COMMIT');
    return delegation;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}

export async function hasProxyPermission(userId, permission) {
  if (![RECOVERY_PERMISSION, TASK_PERMISSION].includes(permission)) return false;
  const result = await pool.query(
    "SELECT 1 FROM admin_delegations WHERE discord_user_id=$1 AND revoked_at IS NULL AND valid_from<=NOW() AND valid_until>NOW() AND permissions @> $2::jsonb LIMIT 1",
    [userId, JSON.stringify([permission])]
  );
  return result.rowCount > 0;
}

export async function listProxyDelegations(limit = 20) {
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 20));
  const result = await pool.query(
    "SELECT id,discord_user_id,granted_by_discord_id,permissions,valid_from,valid_until,revoked_at FROM admin_delegations ORDER BY created_at DESC LIMIT $1",
    [safeLimit]
  );
  return result.rows;
}

export async function revokeProxyDelegation({ delegationId, actorId }) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await assertRoleChangesEnabled(db);
    const found = await db.query(
      'SELECT id,discord_user_id,permissions,revoked_at FROM admin_delegations WHERE id=$1 FOR UPDATE',
      [delegationId]
    );
    const delegation = found.rows[0];
    if (!delegation) throw new Error('代理権限が見つかりません。');
    if (delegation.revoked_at) throw new Error('この代理権限はすでに失効しています。');
    const result = await db.query(
      'UPDATE admin_delegations SET revoked_at=NOW() WHERE id=$1 RETURNING id,discord_user_id,revoked_at',
      [delegationId]
    );
    await db.query(
      "INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,before_state,after_state,success) VALUES ($1,'admin.proxy_revoke','admin_delegation',$2,$3::jsonb,$4::jsonb,true)",
      [actorId, delegationId, JSON.stringify({ userId: delegation.discord_user_id, permissions: delegation.permissions }), JSON.stringify({ revoked: true })]
    );
    await db.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}
