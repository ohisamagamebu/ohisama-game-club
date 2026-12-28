import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

test('incident-linked recovery workflow enforces independent review and snapshots the incident', {
  skip: process.env.CI_DB_TESTS !== '1'
}, async () => {
  const { pool } = await import('../src/db.js');
  const { approvePost, requestRepublishPost, unpublishPost } = await import('../src/services/blog.js');
  const { getPublishedBlogPost, listPublishedBlogStats, recordPublishedBlogView } = await import('../src/services/blog-public.js');
  const { createWebsiteMember, listWebsiteMembers, setWebsiteMemberActive, updateWebsiteMember } = await import('../src/services/members.js');
  const { issueOtpChallenge, verifyOtpChallenge } = await import('../src/services/otp.js');
  const { grantRecoveryProxy } = await import('../src/services/delegations.js');
  const {
    approveRecoveryTask, assignRecoveryTask, completeRecoveryTask, createIncident, createRecoveryTask,
    getRecoveryReport, listRecoveryTaskAssignments, testRecoveryTask, updateIncident, updateRecoveryTask
  } = await import('../src/services/recovery.js');
  let incidentId = null;
  let taskId = null;
  let blogPostId = null;
  let websiteMemberId = null;
  let otpChallengeId = null;
  try {
    const otp = await issueOtpChallenge({
      userId: 'ci-otp-admin',
      action: 'admin_member_status',
      payload: { memberId: 'member-ci', active: false }
    });
    otpChallengeId = otp.id;
    const verifiedOtp = await verifyOtpChallenge({ challengeId: otp.id, userId: 'ci-otp-admin', code: otp.code });
    assert.equal(verifiedOtp.ok, true, 'valid OTP must be accepted');
    assert.equal(verifiedOtp.action, 'admin_member_status');
    assert.deepEqual(verifiedOtp.payload, { memberId: 'member-ci', active: false });
    assert.equal((await verifyOtpChallenge({ challengeId: otp.id, userId: 'ci-otp-admin', code: otp.code })).ok, false, 'OTP must be single-use');

    await assert.rejects(
      createWebsiteMember({ actorId: 'ci-member-admin', fields: { name: 'Invalid URL member', xUrl: 'http://x.com/example' } }),
      /HTTPSのURL/
    );
    await assert.rejects(
      createWebsiteMember({ actorId: 'ci-member-admin', fields: { name: 'Untrusted URL member', xUrl: 'https://example.invalid/profile' } }),
      /HTTPSのURL/
    );
    const createdMember = await createWebsiteMember({
      actorId: 'ci-member-admin',
      fields: { name: 'CI member profile', nickname: 'CI', icon: '☀️', games: 'CI game', bio: 'CI profile bio' }
    });
    websiteMemberId = createdMember.id;
    assert.match(websiteMemberId, /^member-[a-f0-9]{12}$/);
    assert.ok((await listWebsiteMembers()).some(member => member.id === websiteMemberId));
    const stopSetting = (await pool.query("SELECT value FROM system_settings WHERE key='emergency_stop'")).rows[0];
    try {
      await pool.query("UPDATE system_settings SET value=$1::jsonb WHERE key='emergency_stop'", [JSON.stringify({ ...(stopSetting?.value || {}), enabled: true })]);
      await assert.rejects(
        setWebsiteMemberActive({ memberId: websiteMemberId, active: false, actorId: 'ci-member-admin' }),
        /緊急停止中/
      );
      await assert.rejects(
        updateWebsiteMember({ memberId: websiteMemberId, actorId: 'ci-member-admin', fields: { name: 'Must remain unchanged' } }),
        /緊急停止中/
      );
      await assert.rejects(
        createWebsiteMember({ actorId: 'ci-member-admin', fields: { name: 'Must not be created' } }),
        /緊急停止中/
      );
      await assert.rejects(
        grantRecoveryProxy({ userId: 'ci-proxy-user', grantedBy: 'ci-member-admin', hours: 2, scope: 'tasks' }),
        /緊急停止中/
      );
      // A missing or malformed emergency-stop flag must fail closed as well.
      await pool.query("UPDATE system_settings SET value=$1::jsonb WHERE key='emergency_stop'", [JSON.stringify(true)]);
      await assert.rejects(
        grantRecoveryProxy({ userId: 'ci-proxy-user', grantedBy: 'ci-member-admin', hours: 2, scope: 'tasks' }),
        /緊急停止設定を確認できない/
      );
      await assert.rejects(
        setWebsiteMemberActive({ memberId: websiteMemberId, active: false, actorId: 'ci-member-admin' }),
        /緊急停止設定を確認できない/
      );
      await assert.rejects(
        updateWebsiteMember({ memberId: websiteMemberId, actorId: 'ci-member-admin', fields: { name: 'Must remain unchanged' } }),
        /緊急停止設定を確認できない/
      );
      await assert.rejects(
        createWebsiteMember({ actorId: 'ci-member-admin', fields: { name: 'Must not be created' } }),
        /緊急停止設定を確認できない/
      );
    } finally {
      await pool.query("UPDATE system_settings SET value=$1::jsonb WHERE key='emergency_stop'", [JSON.stringify(stopSetting?.value || { enabled: false })]);
    }
    const editedMember = await updateWebsiteMember({
      memberId: websiteMemberId, actorId: 'ci-member-admin', fields: { name: 'CI member profile updated' }
    });
    assert.equal(editedMember.name, 'CI member profile updated');
    assert.equal(editedMember.games, 'CI game', 'omitted profile fields must remain unchanged');
    await setWebsiteMemberActive({ memberId: websiteMemberId, active: false, actorId: 'ci-member-admin' });
    assert.ok(!(await listWebsiteMembers()).some(member => member.id === websiteMemberId), 'inactive members must not appear in public directory');
    assert.ok((await listWebsiteMembers({ includeInactive: true })).some(member => member.id === websiteMemberId && !member.active));
    await setWebsiteMemberActive({ memberId: websiteMemberId, active: true, actorId: 'ci-member-admin' });

    const slug='ci-blog-lifecycle-'+randomUUID();
    const inserted=await pool.query(
      "INSERT INTO blog_posts(slug,author_discord_id,author_name,title,body_markdown,status,published_at,is_official) VALUES($1,'ci-blog-author','CI author','CI blog lifecycle','CI blog body','published',NOW(),false) RETURNING id",
      [slug]
    );
    blogPostId=inserted.rows[0].id;
    const visitorOne=randomUUID();
    const visitorTwo=randomUUID();
    assert.equal((await recordPublishedBlogView(blogPostId,visitorOne)).counted,true,'first daily article view must be counted');
    assert.equal((await recordPublishedBlogView(slug,visitorOne)).counted,false,'repeated daily view from the same session must be deduplicated');
    assert.equal((await recordPublishedBlogView(blogPostId,visitorTwo)).counted,true,'a second anonymous session must count as another view');
    const stats=await listPublishedBlogStats(10);
    assert.equal(Number(stats.find(post=>post.id===blogPostId)?.viewCount),2,'admin stats must include deduplicated view counts');
    const hidden=await unpublishPost({postId:blogPostId,actorId:'ci-blog-admin',reason:'CI lifecycle test'});
    assert.equal(hidden.status,'hidden','unpublish must immediately hide a public post');
    assert.equal(await getPublishedBlogPost(blogPostId),null,'hidden posts must not be exposed by ID');
    assert.equal(await getPublishedBlogPost(slug),null,'hidden posts must not be exposed by slug');
    assert.equal((await recordPublishedBlogView(blogPostId,randomUUID())).found,false,'hidden posts must not accept view events');
    const resubmitted=await requestRepublishPost({postId:blogPostId,actorId:'ci-republisher'});
    assert.equal(resubmitted.status,'pending','republish must return the hidden post to approval queue');
    await assert.rejects(approvePost(blogPostId,'ci-republisher'),/自分で承認|編集した管理者/);
    const published=await approvePost(blogPostId,'ci-independent-approver');
    assert.equal(published.status,'published','an independent administrator can approve republishing');
    assert.equal((await getPublishedBlogPost(blogPostId))?.id,blogPostId,'published articles must resolve by stable ID for the website detail route');
    assert.equal((await getPublishedBlogPost(slug))?.id,blogPostId,'published articles must also resolve by slug');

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

    const initialAssignments = await listRecoveryTaskAssignments(taskId);
    assert.equal(initialAssignments.history.length, 1, 'initial task assignment must be recorded');
    assert.equal(initialAssignments.history[0].event_type, 'created');
    assert.deepEqual(initialAssignments.history[0].new_assignees, ['ci-worker']);

    await assignRecoveryTask({ taskId, assigneeId: 'ci-worker-next', actorId: 'ci-reassign-admin' });
    await assignRecoveryTask({ taskId, assigneeId: 'ci-worker-next', actorId: 'ci-reassign-admin' });
    const reassignmentHistory = await listRecoveryTaskAssignments(taskId);
    assert.equal(reassignmentHistory.history.length, 2, 'repeating the same assignment must not create duplicate history');
    assert.deepEqual(reassignmentHistory.history[0].previous_assignees, ['ci-worker']);
    assert.deepEqual(reassignmentHistory.history[0].new_assignees, ['ci-worker-next']);
    assert.equal(reassignmentHistory.history[0].actor_discord_id, 'ci-reassign-admin');

    await assert.rejects(
      updateRecoveryTask({ taskId, actorId: 'ci-worker', status: 'in_progress', progress: 'former assignee must be blocked' }),
      /タスク担当者のみ/
    );
    await updateRecoveryTask({ taskId, actorId: 'ci-worker-next', status: 'in_progress', progress: 'CI work started after reassignment' });
    await completeRecoveryTask({ taskId, actorId: 'ci-worker-next', report: 'CI recovery work completed' });
    await assert.rejects(
      testRecoveryTask({ taskId, actorId: 'ci-worker-next', passed: true, resultText: 'self-test must fail' }),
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
    if (blogPostId) {
      await pool.query('DELETE FROM view_events WHERE post_id=$1',[blogPostId]);
      await pool.query('DELETE FROM blog_post_versions WHERE post_id=$1',[blogPostId]);
      await pool.query('DELETE FROM blog_images WHERE post_id=$1',[blogPostId]);
      await pool.query('DELETE FROM scheduled_jobs WHERE target_id=$1',[blogPostId]);
      await pool.query('DELETE FROM blog_posts WHERE id=$1',[blogPostId]);
    }
    if (taskId) {
      await pool.query('DELETE FROM recovery_reports WHERE task_id=$1', [taskId]);
      await pool.query('DELETE FROM development_tasks WHERE id=$1', [taskId]);
    }
    if (incidentId) await pool.query('DELETE FROM incidents WHERE id=$1', [incidentId]);
    if (websiteMemberId) {
      await pool.query("DELETE FROM audit_logs WHERE target_type='website_member' AND target_id=$1",[websiteMemberId]);
      await pool.query('DELETE FROM website_members WHERE id=$1',[websiteMemberId]);
    }
    if (otpChallengeId) {
      await pool.query("DELETE FROM audit_logs WHERE target_type='otp_challenge' AND target_id=$1",[otpChallengeId]);
      await pool.query('DELETE FROM otp_challenges WHERE id=$1',[otpChallengeId]);
    }
    await pool.end();
  }
});
