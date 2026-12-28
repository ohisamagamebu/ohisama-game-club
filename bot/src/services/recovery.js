import { pool } from '../db.js';

const SEVERITY_DAYS = { urgent: 1, important: 3, normal: 7, minor: 30 };
const VALID_SEVERITIES = new Set(Object.keys(SEVERITY_DAYS));

export async function createRecoveryTask({ title, description, severity = 'normal', assigneeId, actorId, incidentId }) {
  const cleanTitle = String(title || '').trim();
  const cleanDescription = String(description || '').trim().slice(0,2000);
  if (!cleanTitle || cleanTitle.length > 120) throw new Error('タスク名は1〜120文字で入力してください。');
  if (!VALID_SEVERITIES.has(severity)) throw new Error('重要度が不正です。');
  if (!actorId) throw new Error('作成者を確認できません。');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    if (incidentId) {
      const incident = await db.query('SELECT id,status FROM incidents WHERE id=$1 FOR SHARE', [incidentId]);
      if (!incident.rows[0]) throw new Error('関連する障害記録が見つかりません。');
      if (incident.rows[0].status === 'resolved') throw new Error('解決済みの障害には新しい復旧タスクを追加できません。');
    }
    const result = await db.query(
      `INSERT INTO development_tasks(title,description,status,severity,assignees,due_at,created_by_discord_id,incident_id)
       VALUES($1,$2,'not_started',$3,$4::jsonb,NOW()+($5::int * INTERVAL '1 day'),$6,$7)
       RETURNING *`,
      [cleanTitle, cleanDescription, severity, JSON.stringify(assigneeId ? [assigneeId] : []), SEVERITY_DAYS[severity], actorId, incidentId || null]
    );
    const task = result.rows[0];
    if (assigneeId) {
      await db.query(
        "INSERT INTO recovery_task_assignment_history(task_id,previous_assignees,new_assignees,actor_discord_id,event_type) VALUES($1,'[]'::jsonb,$2::jsonb,$3,'created')",
        [task.id, JSON.stringify([assigneeId]), actorId]
      );
    }
    await db.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES($1,'recovery.task_create','development_task',$2,$3::jsonb,true)",
      [actorId, task.id, JSON.stringify({ title: task.title, severity, assigneeId: assigneeId || null, incidentId: incidentId || null, dueAt: task.due_at })]
    );
    await db.query('COMMIT');
    return task;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { db.release(); }
}

export async function assignRecoveryTask({ taskId, assigneeId, actorId }) {
  if (!assigneeId) throw new Error('担当者を指定してください。');
  if (!actorId) throw new Error('操作担当者を確認できません。');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const found = await db.query('SELECT id,status,assignees FROM development_tasks WHERE id=$1 FOR UPDATE', [taskId]);
    const task = found.rows[0];
    if (!task || ['awaiting_test','verified','approved'].includes(task.status)) throw new Error('担当変更可能な復旧タスクが見つかりません。');
    const beforeAssignees = Array.isArray(task.assignees) ? task.assignees : [];
    const nextAssignees = [assigneeId];
    if (beforeAssignees.length === 1 && beforeAssignees[0] === assigneeId) {
      await db.query('COMMIT');
      return task;
    }
    const result = await db.query(
      'UPDATE development_tasks SET assignees=jsonb_build_array($2::text),updated_at=NOW() WHERE id=$1 RETURNING *',
      [taskId, assigneeId]
    );
    await db.query(
      "INSERT INTO recovery_task_assignment_history(task_id,previous_assignees,new_assignees,actor_discord_id,event_type) VALUES($1,$2::jsonb,$3::jsonb,$4,'assignment')",
      [taskId, JSON.stringify(beforeAssignees), JSON.stringify(nextAssignees), actorId]
    );
    await db.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success) VALUES($1,'recovery.task_assign','development_task',$2,$3::jsonb,$4::jsonb,true)",
      [actorId, taskId, JSON.stringify({ assignees: beforeAssignees }), JSON.stringify({ assignees: [assigneeId] })]
    );
    await db.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { db.release(); }
}

export async function listRecoveryTaskAssignments(taskId, limit = 20) {
  if (!taskId) throw new Error('タスクIDを指定してください。');
  const safe = Math.max(1, Math.min(50, Number(limit) || 20));
  const task = await pool.query('SELECT id,title FROM development_tasks WHERE id=$1', [taskId]);
  if (!task.rows[0]) throw new Error('復旧タスクが見つかりません。');
  const result = await pool.query(
    'SELECT id,previous_assignees,new_assignees,actor_discord_id,event_type,created_at FROM recovery_task_assignment_history WHERE task_id=$1 ORDER BY created_at DESC,id DESC LIMIT $2',
    [taskId, safe]
  );
  return { task: task.rows[0], history: result.rows };
}

export async function listRecoveryTasks(limit = 10) {
  const safe = Math.max(1, Math.min(20, Number(limit) || 10));
  const result = await pool.query(
    'SELECT id,title,status,severity,assignees,due_at,incident_id,progress_note,created_by_discord_id,completed_by_discord_id,tested_by_discord_id,final_approved_by_discord_id,updated_at FROM development_tasks ORDER BY CASE status WHEN \'approved\' THEN 2 WHEN \'verified\' THEN 1 ELSE 0 END, due_at ASC NULLS LAST, created_at DESC LIMIT $1',
    [safe]
  );
  return result.rows;
}

export async function updateRecoveryTask({ taskId, actorId, status, progress }) {
  if (!['not_started','in_progress','blocked'].includes(status)) throw new Error('更新できる状態は未着手・作業中・保留です。');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const found = await db.query('SELECT * FROM development_tasks WHERE id=$1 FOR UPDATE', [taskId]);
    const task = found.rows[0];
    if (!task) throw new Error('復旧タスクが見つかりません。');
    const assigned = Array.isArray(task.assignees) && task.assignees.includes(actorId);
    if (!assigned) throw new Error('タスク担当者のみ進捗を更新できます。');
    if (['awaiting_test','verified','approved'].includes(task.status)) throw new Error('完了報告後のタスクは進捗変更できません。');
    const result = await db.query(
      'UPDATE development_tasks SET status=$2,progress_note=CASE WHEN $3::text IS NULL OR $3::text=\'\' THEN progress_note ELSE LEFT($3,2000) END,updated_at=NOW() WHERE id=$1 RETURNING *',
      [taskId, status, String(progress || '').trim()]
    );
    await db.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success) VALUES($1,'recovery.task_update','development_task',$2,$3::jsonb,$4::jsonb,true)",
      [actorId, taskId, JSON.stringify({ status: task.status }), JSON.stringify({ status, progress: String(progress || '').trim() })]
    );
    await db.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { db.release(); }
}

export async function completeRecoveryTask({ taskId, actorId, report }) {
  const clean = String(report || '').trim();
  if (!clean || clean.length > 3000) throw new Error('完了報告は1〜3,000文字で入力してください。');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const found = await db.query('SELECT * FROM development_tasks WHERE id=$1 FOR UPDATE', [taskId]);
    const task = found.rows[0];
    if (!task) throw new Error('復旧タスクが見つかりません。');
    if (!Array.isArray(task.assignees) || !task.assignees.includes(actorId)) throw new Error('タスク担当者のみ完了報告できます。');
    if (!['in_progress','blocked'].includes(task.status)) throw new Error('作業中または保留中のタスクのみ完了報告できます。');
    const result = await db.query(
      "UPDATE development_tasks SET status='awaiting_test',completed_by_discord_id=$2,completion_report=$3,completed_at=NOW(),updated_at=NOW() WHERE id=$1 RETURNING *",
      [taskId, actorId, clean]
    );
    await db.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES($1,'recovery.task_complete','development_task',$2,$3::jsonb,true)",
      [actorId, taskId, JSON.stringify({ report: clean, status: 'awaiting_test' })]
    );
    await db.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { db.release(); }
}

export async function testRecoveryTask({ taskId, actorId, passed, resultText }) {
  const clean = String(resultText || '').trim();
  if (!clean || clean.length > 2000) throw new Error('テスト結果は1〜2,000文字で入力してください。');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const found = await db.query('SELECT * FROM development_tasks WHERE id=$1 FOR UPDATE', [taskId]);
    const task = found.rows[0];
    if (!task || task.status !== 'awaiting_test') throw new Error('第三者テスト待ちのタスクが見つかりません。');
    if (task.completed_by_discord_id === actorId) throw new Error('完了報告者本人はテストできません。別の担当者が実施してください。');
    const status = passed ? 'verified' : 'in_progress';
    const result = await db.query(
      'UPDATE development_tasks SET status=$2,tested_by_discord_id=$3,test_result=$4,updated_at=NOW() WHERE id=$1 RETURNING *',
      [taskId, status, actorId, clean]
    );
    await db.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES($1,'recovery.task_test','development_task',$2,$3::jsonb,true)",
      [actorId, taskId, JSON.stringify({ passed, result: clean, status })]
    );
    await db.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { db.release(); }
}

export async function approveRecoveryTask({ taskId, actorId }) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const found = await db.query('SELECT t.*,i.summary AS incident_summary,i.status AS incident_status,i.root_cause,i.impact,i.stopped_at,i.recovered_at,i.prevention FROM development_tasks t LEFT JOIN incidents i ON i.id=t.incident_id WHERE t.id=$1 FOR UPDATE OF t', [taskId]);
    const task = found.rows[0];
    if (!task || task.status !== 'verified') throw new Error('第三者テスト合格済みのタスクだけ最終承認できます。');
    if (task.incident_id) {
      const incidentResult = await db.query('SELECT id,summary,status,root_cause,impact,stopped_at,recovered_at,prevention FROM incidents WHERE id=$1 FOR SHARE', [task.incident_id]);
      const incident = incidentResult.rows[0];
      if (!incident) throw new Error('関連する障害記録が見つかりません。');
      Object.assign(task, {
        incident_summary: incident.summary, incident_status: incident.status,
        root_cause: incident.root_cause, impact: incident.impact,
        stopped_at: incident.stopped_at, recovered_at: incident.recovered_at,
        prevention: incident.prevention
      });
      if (!['monitoring','resolved'].includes(task.incident_status) || !task.root_cause || !task.impact || !task.stopped_at || !task.recovered_at || !task.prevention) throw new Error('関連障害の原因・影響・停止/復旧時刻・再発防止策を記録し、障害状態を「監視中」または「解決済み」にし、復旧情報を揃えてから最終承認してください。');
    }
    if (task.created_by_discord_id === actorId || task.completed_by_discord_id === actorId || task.tested_by_discord_id === actorId) {
      throw new Error('作成者・作業完了者・テスト担当者は最終承認できません。別の管理者が承認してください。');
    }
    const approved = await db.query(
      "UPDATE development_tasks SET status='approved',final_approved_by_discord_id=$2,final_approved_at=NOW(),updated_at=NOW() WHERE id=$1 RETURNING *",
      [taskId, actorId]
    );
    const updated = approved.rows[0];
    await db.query(
      `INSERT INTO recovery_reports(task_id,incident_id,title,severity,summary,completion_report,test_result,created_by_discord_id,completed_by_discord_id,tested_by_discord_id,approved_by_discord_id,root_cause,impact,stopped_at,recovered_at,prevention,recovery_work)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [taskId, task.incident_id || null, updated.title, updated.severity, task.incident_summary || updated.description || '', updated.completion_report || '', updated.test_result || '', updated.created_by_discord_id, updated.completed_by_discord_id, updated.tested_by_discord_id, actorId, task.root_cause || null, task.impact || null, task.stopped_at || null, task.recovered_at || null, task.prevention || null, updated.completion_report || '']
    );
    await db.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES($1,'recovery.task_approve','development_task',$2,$3::jsonb,true)",
      [actorId, taskId, JSON.stringify({ status: 'approved', reportCreated: true })]
    );
    await db.query('COMMIT');
    return updated;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { db.release(); }
}


export async function processRecoveryTaskDeadlines() {
  const db = await pool.connect();
  const notices = [];
  try {
    await db.query('BEGIN');
    const soon = await db.query(
      `SELECT id,title,severity,due_at,assignees FROM development_tasks
       WHERE status NOT IN ('approved','verified') AND due_at<=NOW()+INTERVAL '24 hours'
         AND due_at>NOW() AND reminder_24h_at IS NULL
       ORDER BY due_at ASC LIMIT 30 FOR UPDATE SKIP LOCKED`
    );
    for (const task of soon.rows) {
      await db.query('UPDATE development_tasks SET reminder_24h_at=NOW() WHERE id=$1', [task.id]);
      notices.push({ type: 'due_soon', ...task });
    }
    const due = await db.query(
      `SELECT id,title,severity,due_at,assignees FROM development_tasks
       WHERE status NOT IN ('approved','verified') AND due_at<=NOW() AND due_notice_at IS NULL
       ORDER BY due_at ASC LIMIT 30 FOR UPDATE SKIP LOCKED`
    );
    for (const task of due.rows) {
      await db.query('UPDATE development_tasks SET due_notice_at=NOW() WHERE id=$1', [task.id]);
      notices.push({ type: 'overdue', ...task });
    }
    const escalated = await db.query(
      `SELECT id,title,severity,due_at,assignees FROM development_tasks
       WHERE status NOT IN ('approved','verified') AND due_at<=NOW()-INTERVAL '24 hours' AND escalated_at IS NULL
       ORDER BY due_at ASC LIMIT 30 FOR UPDATE SKIP LOCKED`
    );
    for (const task of escalated.rows) {
      await db.query('UPDATE development_tasks SET escalated_at=NOW() WHERE id=$1', [task.id]);
      notices.push({ type: 'escalated', ...task });
    }
    for (const notice of notices) {
      await db.query(
        "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES(NULL,$1,'development_task',$2,$3::jsonb,true)",
        ['recovery.task_deadline_' + notice.type, notice.id, JSON.stringify({ severity: notice.severity, dueAt: notice.due_at, assignees: notice.assignees })]
      );
    }
    await db.query('COMMIT');
    return notices;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { db.release(); }
}


export async function createIncident({ severity, summary, rootCause, impact, actorId }) {
  const cleanSummary = String(summary || '').trim();
  const cleanCause = String(rootCause || '').trim();
  const cleanImpact = String(impact || '').trim();
  if (!['critical','high','medium','low'].includes(severity)) throw new Error('障害重要度が不正です。');
  if (!cleanSummary || cleanSummary.length > 200 || !cleanCause || cleanCause.length > 2000 || !cleanImpact || cleanImpact.length > 2000) {
    throw new Error('概要（200文字以内）・原因・影響範囲（各2,000文字以内）を入力してください。');
  }
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await db.query(
      `INSERT INTO incidents(severity,status,summary,root_cause,impact,created_by_discord_id,details)
       VALUES($1,'open',$2,$3,$4,$5,$6::jsonb) RETURNING *`,
      [severity, cleanSummary, cleanCause, cleanImpact, actorId, JSON.stringify({ rootCause: cleanCause, impact: cleanImpact })]
    );
    const incident = result.rows[0];
    await db.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES($1,'incident.create','incident',$2,$3::jsonb,true)",
      [actorId, incident.id, JSON.stringify({ severity, summary: cleanSummary })]
    );
    await db.query('COMMIT');
    return incident;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { db.release(); }
}

export async function updateIncident({ incidentId, actorId, status, rootCause, impact, prevention, stoppedAt }) {
  if (!['open','monitoring','resolved'].includes(status)) throw new Error('障害状態が不正です。');
  const fields = {
    rootCause: String(rootCause || '').trim(),
    impact: String(impact || '').trim(),
    prevention: String(prevention || '').trim()
  };
  if (!fields.rootCause || fields.rootCause.length > 2000 || !fields.impact || fields.impact.length > 2000 || !fields.prevention || fields.prevention.length > 2000) {
    throw new Error('原因・影響範囲・再発防止策を各2,000文字以内で入力してください。');
  }
  let parsedStoppedAt = null;
  if (stoppedAt) {
    if (typeof stoppedAt !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,3})?)?(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(stoppedAt) || !Number.isFinite(Date.parse(stoppedAt))) {
      throw new Error('停止時刻はタイムゾーン付きISO 8601形式で入力してください。');
    }
    parsedStoppedAt = new Date(stoppedAt).toISOString();
    if (Date.parse(parsedStoppedAt) > Date.now()) throw new Error('停止時刻に未来の日時は指定できません。');
  }
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const found = await db.query('SELECT * FROM incidents WHERE id=$1 FOR UPDATE', [incidentId]);
    const before = found.rows[0];
    if (!before) throw new Error('障害記録が見つかりません。');
    if (before.monitoring_until && new Date(before.monitoring_until).getTime() > Date.now() && status !== 'monitoring') throw new Error('24時間の強化監視期間中は監視状態を変更できません。');
    if (status === 'resolved' && !(parsedStoppedAt || before.stopped_at)) throw new Error('解決済みにする前に実際の停止時刻を記録してください。');
    if (status === 'resolved' && !['monitoring','resolved'].includes(before.status)) throw new Error('障害を解決済みにする前に監視中へ移行し、24時間の強化監視を完了してください。');
    if (status === 'resolved' && before.status === 'monitoring' && (!before.monitoring_until || new Date(before.monitoring_until).getTime() > Date.now())) throw new Error('24時間の強化監視期間中、または監視期限未設定のため手動で解決済みにできません。監視完了後に自動で解決済みになります。');
    const result = await db.query(
      `UPDATE incidents SET status=$2,root_cause=$3,impact=$4,prevention=$5,stopped_at=COALESCE($7::timestamptz,stopped_at),
       recovered_at=CASE WHEN $2 IN ('monitoring','resolved') THEN COALESCE(recovered_at,NOW()) ELSE NULL END,
       monitoring_until=CASE WHEN $2='monitoring' AND status<>'monitoring' THEN NOW()+INTERVAL '24 hours' ELSE monitoring_until END,
       monitoring_last_check_at=CASE WHEN $2='monitoring' AND status<>'monitoring' THEN NOW() ELSE monitoring_last_check_at END,
       resolved_at=CASE WHEN $2='resolved' THEN COALESCE(resolved_at,NOW()) ELSE NULL END,
       updated_at=NOW(),details=COALESCE(details,'{}'::jsonb)||$6::jsonb WHERE id=$1 RETURNING *`,
      [incidentId, status, fields.rootCause, fields.impact, fields.prevention, JSON.stringify(fields), parsedStoppedAt]
    );
    await db.query(
      "INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,before_state,after_state,success) VALUES($1,'incident.update','incident',$2,$3::jsonb,$4::jsonb,true)",
      [actorId, incidentId,
        JSON.stringify({ status: before.status, rootCause: before.root_cause, impact: before.impact, prevention: before.prevention, stoppedAt: before.stopped_at, recoveredAt: before.recovered_at }),
        JSON.stringify({ status, ...fields, stoppedAt: result.rows[0].stopped_at, recoveredAt: result.rows[0].recovered_at })]
    );
    await db.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { db.release(); }
}

export async function listIncidents(limit = 10) {
  const safe = Math.max(1, Math.min(15, Number(limit) || 10));
  const result = await pool.query(
    'SELECT id,severity,status,summary,detected_at,stopped_at,recovered_at,created_by_discord_id FROM incidents ORDER BY CASE status WHEN \'open\' THEN 0 WHEN \'monitoring\' THEN 1 ELSE 2 END,detected_at DESC LIMIT $1',
    [safe]
  );
  return result.rows;
}

export async function getRecoveryReport(reportId) {
  const result = await pool.query(
    `SELECT r.*,i.summary AS incident_summary,i.status AS incident_status,t.title AS task_title
     FROM recovery_reports r LEFT JOIN incidents i ON i.id=r.incident_id
     JOIN development_tasks t ON t.id=r.task_id WHERE r.id::text=$1 OR r.task_id::text=$1 LIMIT 1`,
    [reportId]
  );
  if (!result.rows[0]) throw new Error('復旧報告書が見つかりません。');
  return result.rows[0];
}
