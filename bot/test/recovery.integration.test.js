import test from 'node:test';
import assert from 'node:assert/strict';

test('incident-linked recovery workflow enforces independent review and snapshots the incident', {
  skip: process.env.CI_DB_TESTS !== '1'
}, async () => {
  const { pool } = await import('../src/db.js');
  const {
    approveRecoveryTask, completeRecoveryTask, createIncident, createRecoveryTask,
    getRecoveryReport, testRecoveryTask, updateIncident, updateRecoveryTask
  } = await import('../src/services/recovery.js');
  let incidentId = null;
  let taskId = null;
  try {
    const incident = await createIncident({
      severity: 'high',
      summary: 'CI recovery workflow smoke test',
      rootCause: 'CI test root cause',
      impact: 'CI-only isolated database',
      actorId: 'ci-incident-creator'
    });
    incidentId = incident.id;

    await assert.rejects(
      updateIncident({
        incidentId, actorId: 'ci-incident-admin', status: 'resolved',
        rootCause: 'CI test root cause', impact: 'CI-only isolated database',
        prevention: 'CI cleanup', stoppedAt: null
      }),
      /停止時刻/
    );

    const stoppedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await assert.rejects(
      updateIncident({
        incidentId, actorId: 'ci-incident-admin', status: 'resolved',
        rootCause: 'CI test root cause', impact: 'CI-only isolated database',
        prevention: 'CI cleanup', stoppedAt
      }),
      /監視中へ移行/
    );
    const monitoring = await updateIncident({
      incidentId, actorId: 'ci-incident-admin', status: 'monitoring',
      rootCause: 'CI test root cause', impact: 'CI-only isolated database',
      prevention: 'CI cleanup', stoppedAt
    });
    await assert.rejects(
      updateIncident({
        incidentId, actorId: 'ci-incident-admin', status: 'resolved',
        rootCause: 'CI test root cause', impact: 'CI-only isolated database',
        prevention: 'CI cleanup'
      }),
      /24時間の強化監視期間中/
    );
    assert.ok(monitoring.recovered_at, 'entering monitoring records the recovery time');
    assert.ok(new Date(monitoring.monitoring_until).getTime() > Date.now() + 23 * 60 * 60 * 1000,
      'entering monitoring starts a fresh 24-hour monitoring window');
    assert.ok(monitoring.monitoring_last_check_at, 'monitoring starts with a continuity checkpoint');
    await assert.rejects(
      updateIncident({
        incidentId, actorId: 'ci-incident-admin', status: 'open',
        rootCause: 'CI test root cause', impact: 'CI-only isolated database',
        prevention: 'CI cleanup'
      }),
      /24時間の強化監視期間中/
    );

    const task = await createRecoveryTask({
      title: 'CI recovery workflow task',
      description: 'Exercise service-level recovery state transitions',
      severity: 'normal',
      assigneeId: 'ci-worker',
      actorId: 'ci-task-creator',
      incidentId
    });
    taskId = task.id;

    await updateRecoveryTask({ taskId, actorId: 'ci-worker', status: 'in_progress', progress: 'CI work started' });
    await completeRecoveryTask({ taskId, actorId: 'ci-worker', report: 'CI recovery work completed' });
    await assert.rejects(
      testRecoveryTask({ taskId, actorId: 'ci-worker', passed: true, resultText: 'self-test must fail' }),
      /完了報告者本人/
    );
    await testRecoveryTask({ taskId, actorId: 'ci-tester', passed: true, resultText: 'Independent CI verification passed' });

    await assert.rejects(
      approveRecoveryTask({ taskId, actorId: 'ci-task-creator' }),
      /最終承認できません/
    );
    await assert.rejects(
      approveRecoveryTask({ taskId, actorId: 'ci-tester' }),
      /最終承認できません/
    );
    await approveRecoveryTask({ taskId, actorId: 'ci-final-approver' });

    const report = await getRecoveryReport(taskId);
    assert.equal(report.incident_id, incidentId);
    assert.equal(report.incident_summary, 'CI recovery workflow smoke test');
    assert.equal(report.root_cause, 'CI test root cause');
    assert.equal(report.impact, 'CI-only isolated database');
    assert.ok(report.stopped_at);
    assert.ok(report.recovered_at);
    assert.equal(report.prevention, 'CI cleanup');
    assert.equal(report.completion_report, 'CI recovery work completed');
    assert.equal(report.test_result, 'Independent CI verification passed');
    assert.equal(report.approved_by_discord_id, 'ci-final-approver');
  } finally {
    if (taskId) {
      await pool.query('DELETE FROM recovery_reports WHERE task_id=$1', [taskId]);
      await pool.query('DELETE FROM development_tasks WHERE id=$1', [taskId]);
    }
    if (incidentId) await pool.query('DELETE FROM incidents WHERE id=$1', [incidentId]);
    await pool.end();
  }
});
