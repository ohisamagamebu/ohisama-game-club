import { randomUUID } from 'node:crypto';
import { pool, query } from '../db.js';

const cleanText = (value, max, field, required = false) => {
  const text = String(value ?? '').trim();
  if (required && !text) throw new Error(field + 'を入力してください。');
  if (text.length > max) throw new Error(field + 'は' + max + '文字以内で入力してください。');
  return text;
};

const cleanHttpsUrl = (value, field, allowedHosts) => {
  const text = cleanText(value, 300, field);
  if (!text) return '';
  let parsed;
  try { parsed = new URL(text); } catch { throw new Error(field + 'はHTTPSのURLで入力してください。'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || (allowedHosts && !allowedHosts.has(parsed.hostname.toLowerCase()))) {
    throw new Error(field + 'はHTTPSのURLで入力してください。');
  }
  return parsed.toString();
};

async function assertMemberWritesEnabled(db) {
  const stop = await db.query("SELECT value FROM system_settings WHERE key='emergency_stop' FOR SHARE");
  const setting = stop.rows[0]?.value;
  // Fail closed when the emergency-stop control is missing or malformed.
  if (!setting || typeof setting !== 'object' || typeof setting.enabled !== 'boolean') {
    throw new Error('緊急停止設定を確認できないため、安全のためメンバー管理を停止しました。');
  }
  if (setting.enabled) {
    throw new Error('緊急停止中はメンバー管理を実行できません。');
  }
}

function normalizeFields(fields = {}) {
  return {
    name: cleanText(fields.name, 80, '名前', true),
    nickname: cleanText(fields.nickname, 80, 'ニックネーム'),
    icon: cleanText(fields.icon || '☀️', 32, 'アイコン'),
    games: cleanText(fields.games, 200, '好きなゲーム'),
    hobbies: cleanText(fields.hobbies, 200, '趣味'),
    skills: cleanText(fields.skills, 200, '得意なこと'),
    bio: cleanText(fields.bio, 1000, '自己紹介'),
    x_url: cleanHttpsUrl(fields.xUrl, 'X URL', new Set(['x.com','www.x.com','twitter.com','www.twitter.com'])),
    youtube_url: cleanHttpsUrl(fields.youtubeUrl, 'YouTube URL', new Set(['youtube.com','www.youtube.com','m.youtube.com','youtu.be','www.youtu.be','youtube-nocookie.com','www.youtube-nocookie.com']))
  };
}

export async function listWebsiteMembers({ includeInactive = false } = {}) {
  const result = await query(
    'SELECT id,name,nickname,icon,games,hobbies,skills,bio,x_url AS x,youtube_url AS youtube,links,display_order,is_active AS active,created_at,updated_at FROM website_members WHERE ($1::boolean OR is_active=true) ORDER BY display_order ASC,name ASC',
    [Boolean(includeInactive)]
  );
  return result.rows;
}

export async function createWebsiteMember({ fields, actorId }) {
  if (!actorId) throw new Error('操作担当者を確認できません。');
  const clean = normalizeFields(fields);
  const id = 'member-' + randomUUID().replaceAll('-', '').slice(0, 12);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await assertMemberWritesEnabled(db);
    const result = await db.query(
      `INSERT INTO website_members(id,name,nickname,icon,games,hobbies,skills,bio,x_url,youtube_url,created_by_discord_id,updated_by_discord_id,display_order)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,(SELECT COALESCE(MAX(display_order),-1)+1 FROM website_members)) RETURNING *`,
      [id,clean.name,clean.nickname,clean.icon,clean.games,clean.hobbies,clean.skills,clean.bio,clean.x_url,clean.youtube_url,actorId]
    );
    await db.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES($1,'member.create','website_member',$2,$3::jsonb,true)",
      [actorId,id,JSON.stringify(clean)]
    );
    await db.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { db.release(); }
}

export async function updateWebsiteMember({ memberId, fields, actorId }) {
  if (!memberId || !actorId) throw new Error('メンバーIDまたは操作担当者を確認できません。');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await assertMemberWritesEnabled(db);
    const found = await db.query('SELECT * FROM website_members WHERE id=$1 FOR UPDATE', [memberId]);
    const before = found.rows[0];
    if (!before) throw new Error('メンバーが見つかりません。');
    const clean = normalizeFields({
      name: fields.name ?? before.name,
      nickname: fields.nickname ?? before.nickname,
      icon: fields.icon ?? before.icon,
      games: fields.games ?? before.games,
      hobbies: fields.hobbies ?? before.hobbies,
      skills: fields.skills ?? before.skills,
      bio: fields.bio ?? before.bio,
      xUrl: fields.xUrl ?? before.x_url,
      youtubeUrl: fields.youtubeUrl ?? before.youtube_url
    });
    const result = await db.query(
      `UPDATE website_members SET name=$2,nickname=$3,icon=$4,games=$5,hobbies=$6,skills=$7,bio=$8,x_url=$9,youtube_url=$10,
       updated_by_discord_id=$11,updated_at=NOW() WHERE id=$1 RETURNING *`,
      [memberId,clean.name,clean.nickname,clean.icon,clean.games,clean.hobbies,clean.skills,clean.bio,clean.x_url,clean.youtube_url,actorId]
    );
    await db.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success) VALUES($1,'member.update','website_member',$2,$3::jsonb,$4::jsonb,true)",
      [actorId,memberId,JSON.stringify(before),JSON.stringify(clean)]
    );
    await db.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { db.release(); }
}

export async function setWebsiteMemberActive({ memberId, active, actorId }) {
  if (!memberId || typeof active !== 'boolean' || !actorId) throw new Error('メンバーID・公開状態・操作担当者を確認できません。');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await assertMemberWritesEnabled(db);
    const found = await db.query('SELECT id,name,is_active FROM website_members WHERE id=$1 FOR UPDATE', [memberId]);
    const before = found.rows[0];
    if (!before) throw new Error('メンバーが見つかりません。');
    const result = await db.query(
      'UPDATE website_members SET is_active=$2,updated_by_discord_id=$3,updated_at=NOW() WHERE id=$1 RETURNING id,name,is_active AS active',
      [memberId,active,actorId]
    );
    await db.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success) VALUES($1,'member.status','website_member',$2,$3::jsonb,$4::jsonb,true)",
      [actorId,memberId,JSON.stringify({active:before.is_active}),JSON.stringify({active})]
    );
    await db.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { db.release(); }
}
