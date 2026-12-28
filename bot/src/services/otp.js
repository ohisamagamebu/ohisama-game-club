import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { pool } from '../db.js';
import { config } from '../config.js';

function hashCode(salt, code) {
  return createHmac('sha256', config.otpPepper).update(salt + ':' + code).digest('hex');
}

export async function issueOtpChallenge({ userId, action, payload }) {
  const code = String(randomInt(0, 1000000)).padStart(6, '0');
  const salt = randomBytes(16).toString('hex');
  const codeHash = hashCode(salt, code);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [userId]);
    const count = await db.query(
      'SELECT COUNT(*)::int AS count FROM otp_challenges WHERE discord_user_id=$1 AND created_at>NOW()-interval \'1 hour\'',
      [userId]
    );
    if (count.rows[0].count >= 4) {
      throw new Error('確認コードの発行は1時間に最大4回（初回＋再発行3回）です。時間をおいて再試行してください。');
    }
    await db.query(
      'UPDATE otp_challenges SET invalidated_at=NOW() WHERE discord_user_id=$1 AND action=$2 AND completed_at IS NULL AND invalidated_at IS NULL',
      [userId, action]
    );
    const result = await db.query(
      'INSERT INTO otp_challenges (discord_user_id,action,payload,code_salt,code_hash,expires_at) VALUES ($1,$2,$3::jsonb,$4,$5,NOW()+interval \'5 minutes\') RETURNING id',
      [userId, action, JSON.stringify(payload || {}), salt, codeHash]
    );
    await db.query(
      "INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,after_state,success) VALUES ($1,'auth.otp_issued','otp_challenge',$2,'{\"expiresInSeconds\":300}'::jsonb,true)",
      [userId, result.rows[0].id]
    );
    await db.query('COMMIT');
    return { id: result.rows[0].id, code };
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}

export async function invalidateOtpChallenge(challengeId, userId) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await db.query(
      'UPDATE otp_challenges SET invalidated_at=NOW() WHERE id=$1 AND discord_user_id=$2 AND completed_at IS NULL AND invalidated_at IS NULL RETURNING id',
      [challengeId, userId]
    );
    if (result.rows[0]) {
      await db.query(
        "INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,success,detail) VALUES ($1,'auth.otp_invalidated','otp_challenge',$2,true,'DM送信失敗または再発行により無効化')",
        [userId, challengeId]
      );
    }
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}

export async function verifyOtpChallenge({ challengeId, userId, code }) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await db.query(
      'SELECT *, (expires_at<=NOW()) AS expired FROM otp_challenges WHERE id=$1 AND discord_user_id=$2 FOR UPDATE',
      [challengeId, userId]
    );
    const challenge = result.rows[0];
    if (!challenge || challenge.completed_at || challenge.invalidated_at) {
      await db.query('COMMIT');
      return { ok: false, reason: 'この確認コードは無効、または使用済みです。' };
    }
    if (challenge.expired) {
      await db.query('UPDATE otp_challenges SET invalidated_at=NOW() WHERE id=$1', [challengeId]);
      await db.query(
        "INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,success,detail) VALUES ($1,'auth.otp_expired','otp_challenge',$2,true,'5分の有効期限切れ')",
        [userId, challengeId]
      );
      await db.query('COMMIT');
      return { ok: false, reason: '確認コードの有効期限（5分）が切れています。承認ボタンから再発行してください。' };
    }
    if (challenge.attempts >= 3) {
      await db.query('COMMIT');
      return { ok: false, reason: '入力失敗が3回に達したため、この確認コードは無効です。' };
    }
    const normalized = /^\d{6}$/.test(String(code || '')) ? String(code) : 'invalid';
    const expected = Buffer.from(challenge.code_hash, 'hex');
    const actual = Buffer.from(hashCode(challenge.code_salt, normalized), 'hex');
    const matches = expected.length === actual.length && timingSafeEqual(expected, actual);
    if (!matches) {
      const attempts = challenge.attempts + 1;
      await db.query(
        'UPDATE otp_challenges SET attempts=$2,invalidated_at=CASE WHEN $2>=3 THEN NOW() ELSE invalidated_at END WHERE id=$1',
        [challengeId, attempts]
      );
      await db.query(
        "INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,after_state,success,detail) VALUES ($1,'auth.otp_failed','otp_challenge',$2,$3::jsonb,false,'確認コード不一致。コード値は記録しない')",
        [userId, challengeId, JSON.stringify({ attempts })]
      );
      await db.query('COMMIT');
      return {
        ok: false,
        reason: attempts >= 3
          ? '入力失敗が3回に達しました。承認ボタンから新しい確認コードを発行してください。'
          : '確認コードが違います。残り ' + (3 - attempts) + ' 回です。'
      };
    }
    await db.query('UPDATE otp_challenges SET completed_at=NOW() WHERE id=$1', [challengeId]);
    await db.query(
      "INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,after_state,success) VALUES ($1,'auth.otp_verified','otp_challenge',$2,'{\"verified\":true}'::jsonb,true)",
      [userId, challengeId]
    );
    await db.query('COMMIT');
    return { ok: true, action: challenge.action, payload: challenge.payload };
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}
