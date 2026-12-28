import express from 'express';
import helmet from 'helmet';
import {ActionRowBuilder,ButtonBuilder,ButtonStyle,Client,EmbedBuilder,Events,GatewayIntentBits,ModalBuilder,TextInputBuilder,TextInputStyle} from 'discord.js';
import {config} from './config.js';
import {pool,query,healthCheck} from './db.js';
import {audit} from './services/audit.js';
import {getPublishedBlogPost,listPublishedBlogStats,recordPublishedBlogView} from './services/blog-public.js';
import {addDraftImage,approvePost,cleanupOrphanedBlogImages,editPostForReapproval,listMyDrafts,publishDueScheduledPosts,requestRepublishPost,rejectPost,removeDraftImage,replaceDraftImage,saveDraft,submitDraftForApproval,submitPost,unpublishPost,updateDraft} from './services/blog.js';
import {issueOtpChallenge,invalidateOtpChallenge,verifyOtpChallenge} from './services/otp.js';
import {grantRecoveryProxy,hasProxyPermission,listProxyDelegations,revokeProxyDelegation} from './services/delegations.js';
import {approveRecoveryTask,assignRecoveryTask,completeRecoveryTask,createIncident,createRecoveryTask,getRecoveryReport,listIncidents,listRecoveryTaskAssignments,listRecoveryTasks,processRecoveryTaskDeadlines,testRecoveryTask,updateIncident,updateRecoveryTask} from './services/recovery.js';
import {createAutomaticBackup,createManualBackup,expireOldBackups,listBackups,previewBackupRestore,verifyBackup} from './services/backups.js';
import {createWebsiteMember,listWebsiteMembers,setWebsiteMemberActive,updateWebsiteMember} from './services/members.js';
import {createFixedWindowRateLimiter} from './services/rate-limit.js';

const client=new Client({intents:[GatewayIntentBits.Guilds,GatewayIntentBits.GuildMembers]});
const app=express();
app.set('trust proxy',config.trustProxyHops);
app.use(helmet()); app.use(express.json({limit:'32kb'}));
app.use((req,res,next)=>{
  const origin=req.headers.origin;
  if(origin===config.publicSiteOrigin){res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');}
  res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');res.setHeader('Access-Control-Allow-Headers','Content-Type');
  if(req.method==='OPTIONS') return res.sendStatus(204); next();
});
app.get('/health',async(_req,res)=>{
  const botOnline=client.isReady();
  try{
    await healthCheck();
    if(!botOnline) return res.status(503).json({status:'degraded',bot:'offline',database:'connected'});
    return res.json({status:'ok',bot:'online',database:'connected'});
  }catch{
    return res.status(503).json({status:'degraded',bot:botOnline?'online':'offline',database:'disconnected'});
  }
});
app.get('/api/members',async(_req,res)=>{
  try{
    const items=await listWebsiteMembers();
    res.setHeader('Cache-Control','no-store');
    return res.json({items});
  }catch(error){
    console.error('[members api]',error);
    return res.status(500).json({error:'メンバー一覧を取得できませんでした。'});
  }
});
app.get('/api/blogs',async(req,res)=>{
  const parseInteger=(value,fallback)=> {
    if(value===undefined) return fallback;
    if(typeof value!=='string'||!/^\d+$/.test(value)) return null;
    const parsed=Number(value);
    return Number.isSafeInteger(parsed)?parsed:null;
  };
  const limit=parseInteger(req.query.limit,10),offset=parseInteger(req.query.offset,0);
  if(limit===null||limit<1||limit>50||offset===null||offset>1000000){
    return res.status(400).json({error:'limitは1〜50、offsetは0〜1,000,000の整数で指定してください。'});
  }
  try{
    const r=await query("SELECT p.id,p.slug,p.title,p.summary,p.author_name AS \"author\",p.author_member_id AS \"authorId\",p.is_official AS official,p.published_at AS \"publishedAt\",COALESCE(json_agg(json_build_object('url',i.public_url,'position',i.position) ORDER BY i.position) FILTER(WHERE i.id IS NOT NULL),'[]') AS images FROM blog_posts p LEFT JOIN blog_images i ON i.post_id=p.id WHERE p.status='published' AND p.published_at<=NOW() GROUP BY p.id ORDER BY p.published_at DESC LIMIT $1 OFFSET $2",[limit,offset]);
    res.setHeader('Cache-Control','no-store');res.json({items:r.rows,limit,offset});
  }catch(e){console.error(e);res.status(500).json({error:'ブログ一覧を取得できませんでした。'});}
});
app.get('/api/blogs/:identifier',async(req,res)=>{
  try{
    const post=await getPublishedBlogPost(req.params.identifier);
    if(!post) return res.sendStatus(404);
    res.setHeader('Cache-Control','no-store');
    return res.json(post);
  }catch(e){console.error(e);res.status(500).json({error:'ブログ記事を取得できませんでした。'});}
});
const consumeBlogViewRequest = createFixedWindowRateLimiter({ limit: 20, windowMs: 60_000, maxKeys: 10000 });
app.post('/api/blogs/:identifier/view',async(req,res)=>{
  const origin=req.headers.origin;
  if(origin&&origin!==config.publicSiteOrigin)return res.sendStatus(403);
  const visitorId=req.body?.visitorId;
  if(typeof visitorId!=='string')return res.status(400).json({error:'閲覧セッションIDが必要です。'});
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(visitorId))return res.status(400).json({error:'閲覧セッションIDの形式が正しくありません。'});
  const rate = consumeBlogViewRequest(req.ip || req.socket.remoteAddress);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSeconds));
    return res.status(429).json({error:'閲覧記録の送信回数が上限に達しました。しばらくしてから再試行してください。'});
  }
  try{
    const result=await recordPublishedBlogView(req.params.identifier,visitorId);
    if(!result.found)return res.sendStatus(404);
    res.setHeader('Cache-Control','no-store');
    return res.status(202).json({counted:result.counted});
  }catch(error){
    console.error('[blog view api]',error);
    return res.status(500).json({error:'閲覧記録を保存できませんでした。'});
  }
});
function isAdmin(memberOrInteraction){
  const interaction=memberOrInteraction?.memberPermissions ? memberOrInteraction : null;
  const member=interaction?.member ?? memberOrInteraction;
  if(interaction?.memberPermissions?.has('Administrator')||member?.permissions?.has?.('Administrator')) return true;
  if(typeof member?.permissions==='string'){
    try{if((BigInt(member.permissions)&(1n<<3n))!==0n)return true;}catch{}
  }
  const roles=member?.roles?.cache ? [...member.roles.cache.keys()] : (Array.isArray(member?.roles) ? member.roles : []);
  return [...config.blogAdminRoleIds,...config.serverAdminRoleIds].some(id=>roles.includes(id));
}
async function adminLog(text){
  const ch=await client.channels.fetch(config.logChannelId).catch(()=>null);
  if(ch?.isTextBased()) await ch.send({content:text,allowedMentions:{parse:[]}}).catch(console.error);
}
let enhancedMonitoringRunning=false;
async function runEnhancedMonitoring(){
  if(enhancedMonitoringRunning)return;
  enhancedMonitoringRunning=true;
  try{
    const active=await query("SELECT id,summary,monitoring_until,monitoring_last_check_at,monitoring_alert_count,monitoring_external_failure_count,monitoring_external_last_alert_at FROM incidents WHERE status='monitoring' AND monitoring_until IS NOT NULL ORDER BY monitoring_until ASC LIMIT 20");
    if(!active.rows.length)return;
    let databaseHealthy=true;
    try{await healthCheck();}catch{databaseHealthy=false;}
    const botHealthy=client.isReady();
    if(!databaseHealthy){console.error('[post-recovery monitoring] database health check failed');return;}
    let externalSiteHealthy=true;
    if(config.publicSiteHealthUrl){
      try{
        const response=await fetch(config.publicSiteHealthUrl,{method:'GET',redirect:'error',signal:AbortSignal.timeout(8000)});
        externalSiteHealthy=response.ok;
        await response.body?.cancel().catch(()=>{});
      }catch{externalSiteHealthy=false;}
    }
    for(const incident of active.rows){
      const lastCheckAt=incident.monitoring_last_check_at?new Date(incident.monitoring_last_check_at).getTime():0;
      if(!lastCheckAt || Date.now()-lastCheckAt>15*60*1000){
        const extended=await query(
          "UPDATE incidents SET monitoring_until=NOW()+INTERVAL '24 hours',monitoring_last_check_at=NOW(),updated_at=NOW() WHERE id=$1 AND status='monitoring' AND (monitoring_last_check_at IS NULL OR monitoring_last_check_at<NOW()-INTERVAL '15 minutes') RETURNING monitoring_until",
          [incident.id]
        );
        if(extended.rowCount){
          await query("INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES(NULL,'incident.monitoring_gap','incident',$1,$2::jsonb,true)",[incident.id,JSON.stringify({reason:'monitoring_gap_over_15_minutes',newMonitoringUntil:extended.rows[0].monitoring_until})]);
          await adminLog('⚠️ POST-RECOVERY MONITORING GAP: Monitoring continuity was interrupted. The 24-hour observation window has restarted. Incident '+incident.id+' / '+incident.summary+'。');
        }
        continue;
      }
      await query("UPDATE incidents SET monitoring_last_check_at=NOW(),updated_at=NOW() WHERE id=$1 AND status='monitoring'",[incident.id]);
      if(config.publicSiteHealthUrl){
        if(externalSiteHealthy){
          if(Number(incident.monitoring_external_failure_count||0)>0){
            await query("UPDATE incidents SET monitoring_external_failure_count=0,monitoring_external_last_alert_at=NULL,monitoring_until=NOW()+INTERVAL '24 hours',monitoring_last_check_at=NOW(),updated_at=NOW() WHERE id=$1",[incident.id]);
            await query("INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES(NULL,'incident.external_monitoring_recovered','incident',$1,$2::jsonb,true)",[incident.id,JSON.stringify({signal:'external_site_health_restored'})]);
            await adminLog('✅ POST-RECOVERY MONITORING: External website health probe recovered; the 24-hour observation window has restarted. Incident '+incident.id+' / '+incident.summary+'。');
            continue;
          }
        }else{
          const failure=await query("UPDATE incidents SET monitoring_external_failure_count=monitoring_external_failure_count+1,updated_at=NOW() WHERE id=$1 RETURNING monitoring_external_failure_count,monitoring_external_last_alert_at",[incident.id]);
          if(failure.rowCount&&failure.rows[0].monitoring_external_failure_count>=2){
            const alert=await query("UPDATE incidents SET monitoring_external_last_alert_at=NOW() WHERE id=$1 AND (monitoring_external_last_alert_at IS NULL OR monitoring_external_last_alert_at<NOW()-INTERVAL '30 minutes') RETURNING monitoring_external_failure_count",[incident.id]);
            if(alert.rowCount){
              await query("INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES(NULL,'incident.external_monitoring_anomaly','incident',$1,$2::jsonb,true)",[incident.id,JSON.stringify({signal:'external_site_unhealthy',consecutiveFailures:alert.rows[0].monitoring_external_failure_count})]);
              await adminLog('⚠️ POST-RECOVERY MONITORING ALERT: External website health probe failed twice consecutively. Confirm site/API status manually. Incident '+incident.id+' / '+incident.summary+'。');
            }
          }
        }
      }
      if(botHealthy && incident.monitoring_alert_count>0){
        const recovered=await query(
          "UPDATE incidents SET monitoring_last_alert_at=NULL,monitoring_alert_count=0,monitoring_until=NOW()+INTERVAL '24 hours',monitoring_last_check_at=NOW(),updated_at=NOW() WHERE id=$1 AND monitoring_alert_count>0 RETURNING id",
          [incident.id]
        );
        if(recovered.rowCount){
          await query("INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES(NULL,'incident.monitoring_recovered','incident',$1,$2::jsonb,true)",[incident.id,JSON.stringify({signal:'discord_bot_ready_again'})]);
          await adminLog('✅ POST-RECOVERY MONITORING: Bot connection restored; the 24-hour monitoring window has restarted. Incident '+incident.id+' / '+incident.summary+'。');
          continue;
        }
      }
      if(new Date(incident.monitoring_until).getTime()<=Date.now() && botHealthy && externalSiteHealthy){
        const done=await query("UPDATE incidents SET status='resolved',resolved_at=COALESCE(resolved_at,NOW()),updated_at=NOW() WHERE id=$1 AND status='monitoring' RETURNING id",[incident.id]);
        if(done.rowCount){
          await query("INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES(NULL,'incident.monitoring_complete','incident',$1,$2::jsonb,true)",[incident.id,JSON.stringify({monitoringHours:24})]);
          await adminLog('✅ POST-RECOVERY MONITORING COMPLETED: '+incident.summary+' / '+incident.id);
        }
        continue;
      }
      if(!botHealthy){
        const alert=await query(
          "UPDATE incidents SET monitoring_last_alert_at=NOW(),monitoring_alert_count=monitoring_alert_count+1,updated_at=NOW() WHERE id=$1 AND (monitoring_last_alert_at IS NULL OR monitoring_last_alert_at<NOW()-INTERVAL '30 minutes') RETURNING monitoring_alert_count",
          [incident.id]
        );
        if(alert.rowCount){
          await query("INSERT INTO audit_logs(actor_discord_id,action,target_type,target_id,after_state,success) VALUES(NULL,'incident.monitoring_anomaly','incident',$1,$2::jsonb,true)",[incident.id,JSON.stringify({signal:'discord_bot_not_ready',alertCount:alert.rows[0].monitoring_alert_count})]);
          await adminLog('⚠️ POST-RECOVERY MONITORING ALERT: Bot is not ready. Incident '+incident.id+' / '+incident.summary+'。30分間隔で通知します。');
        }
      }
    }
  }catch(error){console.error('[post-recovery monitoring]',error);}
  finally{enhancedMonitoringRunning=false;}
}
async function activateEmergencyStop(actorId,reason){
  const db=await pool.connect();
  try{
    await db.query('BEGIN');
    const current=await db.query("SELECT value FROM system_settings WHERE key='emergency_stop' FOR UPDATE");
    const setting=current.rows[0]?.value;
    if(!setting||typeof setting!=='object'||typeof setting.enabled!=='boolean'){
      throw new Error('緊急停止設定を確認できないため、停止状態を安全に切り替えられません。');
    }
    if(setting.enabled===true){
      await db.query('COMMIT');
      return false;
    }
    const stoppedAt=new Date().toISOString();
    const incident=await db.query(
      "INSERT INTO incidents(severity,status,summary,impact,stopped_at,created_by_discord_id,details) VALUES('high','open',$1,$2,$3,$4,$5::jsonb) RETURNING id",
      [String(reason).slice(0,200),'緊急停止によりブログ投稿・編集・承認・公開などの書き込み操作を停止。公開サイトの閲覧APIは継続。',stoppedAt,actorId,JSON.stringify({source:'emergency-stop',reason})]
    );
    const state={enabled:true,reason,actorId,stoppedAt,incidentId:incident.rows[0].id};
    const changed=await db.query("UPDATE system_settings SET value=$1::jsonb,updated_by_discord_id=$2,updated_at=NOW() WHERE key='emergency_stop' RETURNING key",[JSON.stringify(state),actorId]);
    if(changed.rowCount!==1) throw new Error('緊急停止設定の更新を確認できなかったため、停止処理を中断しました。');
    await db.query(
      "INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,before_state,after_state,success,detail) VALUES ($1,'system.emergency_stop','system','emergency_stop',$2::jsonb,$3::jsonb,true,$4)",
      [actorId,JSON.stringify(current.rows[0]?.value||{enabled:false}),JSON.stringify(state),reason]
    );
    await db.query('COMMIT');
    return true;
  }catch(error){
    await db.query('ROLLBACK').catch(()=>{});
    throw error;
  }finally{db.release();}
}
async function sendReview(interaction,post){
  const ch=await client.channels.fetch(config.reviewChannelId);
  if(!ch?.isTextBased())throw new Error('承認通知チャンネルが見つかりません。');
  const embed=new EmbedBuilder().setColor(0xffc247).setTitle(post.title).setDescription(post.body_markdown.slice(0,3500))
    .addFields({name:'投稿者',value:post.author_name,inline:true},{name:'写真',value:String(post.imageCount),inline:true},{name:'状態',value:'承認待ち',inline:true},{name:'記事ID',value:post.id},
      ...(post.scheduled_at?[{name:'公開予定',value:new Date(post.scheduled_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'}),inline:true}]:[]));
  const row=new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('blog:approve:'+post.id).setLabel('承認して公開').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('blog:reject:'+post.id).setLabel('却下').setStyle(ButtonStyle.Danger)
  );
  await ch.send({embeds:[embed],components:[row]});
}
async function createEmergencyReleaseRequest(actorId,reason){
  const db=await pool.connect();
  try{
    await db.query('BEGIN');
    await db.query("DELETE FROM otp_challenges WHERE created_at< NOW()-interval '24 hours'");
    const stop=await db.query("SELECT value FROM system_settings WHERE key='emergency_stop' FOR UPDATE");
    if(stop.rows[0]?.value?.enabled!==true) throw new Error('緊急停止は有効になっていません。');
    const existing=await db.query(
      "SELECT * FROM approval_requests WHERE target_type='emergency_stop_release' AND target_id='emergency_stop' AND status='pending' AND expires_at>NOW() ORDER BY created_at DESC LIMIT 1"
    );
    if(existing.rows[0]){
      await db.query('COMMIT');
      return {created:false,request:existing.rows[0]};
    }
    const details={reason,safetyConfirmed:true};
    const result=await db.query(
      "INSERT INTO approval_requests (target_type,target_id,requested_by_discord_id,required_approvals,status,expires_at,request_details) VALUES ('emergency_stop_release','emergency_stop',$1,1,'pending',NOW()+interval '24 hours',$2::jsonb) RETURNING *",
      [actorId,JSON.stringify(details)]
    );
    const request=result.rows[0];
    await db.query(
      "INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,after_state,success,detail) VALUES ($1,'system.emergency_resume_requested','approval_request',$2,$3::jsonb,true,$4)",
      [actorId,request.id,JSON.stringify({status:'pending',expiresAt:request.expires_at,safetyConfirmed:true}),reason]
    );
    await db.query('COMMIT');
    return {created:true,request};
  }catch(error){
    await db.query('ROLLBACK').catch(()=>{});
    throw error;
  }finally{db.release();}
}

async function decideEmergencyRelease(requestId,actorId,decision){
  const db=await pool.connect();
  try{
    await db.query('BEGIN');
    const found=await db.query('SELECT * FROM approval_requests WHERE id=$1 AND target_type=$2 FOR UPDATE',[requestId,'emergency_stop_release']);
    const request=found.rows[0];
    if(!request) throw new Error('解除申請が見つかりません。');
    if(request.status!=='pending') throw new Error('この解除申請はすでに処理済みです。');
    if(request.requested_by_discord_id===actorId) throw new Error('申請者本人は自分の解除申請を承認・却下できません。');
    if(new Date(request.expires_at).getTime()<=Date.now()){
      await db.query("UPDATE approval_requests SET status='expired',completed_at=NOW() WHERE id=$1",[requestId]);
      await db.query(
        "INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,after_state,success) VALUES ($1,'system.emergency_resume_expired','approval_request',$2,'{\"status\":\"expired\"}'::jsonb,true)",
        [actorId,requestId]
      );
      await db.query('COMMIT');
      return {status:'expired'};
    }
    if(request.request_details?.safetyConfirmed!==true) throw new Error('安全確認が記録されていないため解除できません。');
    await db.query(
      'INSERT INTO approval_votes (request_id,approver_discord_id,decision,reason) VALUES ($1,$2,$3,$4)',
      [requestId,actorId,decision,decision==='reject'?'管理者による却下':null]
    );
    if(decision==='reject'){
      await db.query("UPDATE approval_requests SET status='rejected',completed_at=NOW() WHERE id=$1",[requestId]);
      await db.query(
        "INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,after_state,success) VALUES ($1,'system.emergency_resume_rejected','approval_request',$2,'{\"status\":\"rejected\"}'::jsonb,true)",
        [actorId,requestId]
      );
      await db.query('COMMIT');
      return {status:'rejected'};
    }
    const votes=await db.query("SELECT COUNT(*)::int AS count FROM approval_votes WHERE request_id=$1 AND decision='approve'",[requestId]);
    if(votes.rows[0].count>=request.required_approvals){
      const stop=await db.query("SELECT value FROM system_settings WHERE key='emergency_stop' FOR UPDATE");
      if(stop.rows[0]?.value?.enabled!==true) throw new Error('緊急停止状態が変わっているため解除を中止しました。');
      const previous=stop.rows[0].value;
      const monitoringUntil=new Date(Date.now()+24*60*60*1000).toISOString();
      const released={...previous,enabled:false,releasedAt:new Date().toISOString(),releasedBy:actorId,monitoringUntil};
      await db.query("UPDATE system_settings SET value=$1::jsonb,updated_by_discord_id=$2,updated_at=NOW() WHERE key='emergency_stop'",[JSON.stringify(released),actorId]);
      if(previous.incidentId){
        await db.query(
          "UPDATE incidents SET status='monitoring',recovered_at=COALESCE(recovered_at,NOW()),monitoring_until=$2,monitoring_last_alert_at=NULL,monitoring_alert_count=0,updated_at=NOW() WHERE id=$1 AND status IN ('open','monitoring')",
          [previous.incidentId,monitoringUntil]
        );
      }
      await db.query("UPDATE approval_requests SET status='approved',completed_at=NOW() WHERE id=$1",[requestId]);
      await db.query(
        "INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,before_state,after_state,success) VALUES ($1,'system.emergency_resume','system','emergency_stop',$2::jsonb,$3::jsonb,true)",
        [actorId,JSON.stringify(previous),JSON.stringify(released)]
      );
      await db.query(
        "INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,after_state,success) VALUES ($1,'approval.approved','approval_request',$2,'{\"status\":\"approved\"}'::jsonb,true)",
        [actorId,requestId]
      );
      await db.query('COMMIT');
      return {status:'approved',reason:request.request_details.reason};
    }
    await db.query('COMMIT');
    return {status:'pending'};
  }catch(error){
    await db.query('ROLLBACK').catch(()=>{});
    throw error;
  }finally{db.release();}
}

async function sendEmergencyReleaseCard(request){
  const channel=await client.channels.fetch(config.reviewChannelId);
  if(!channel?.isTextBased()) throw new Error('承認通知チャンネルが見つかりません。');
  const reason=request.request_details?.reason||'未記録';
  const embed=new EmbedBuilder().setColor(0x2f80ed).setTitle('緊急停止の解除申請')
    .setDescription('別の管理者による承認が必要です。安全確認済みの申請です。')
    .addFields(
      {name:'申請者ID',value:request.requested_by_discord_id,inline:true},
      {name:'期限',value:new Date(request.expires_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'}),inline:true},
      {name:'復旧理由・安全確認',value:reason.slice(0,1000)}
    );
  const row=new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('emergency:release:approve:'+request.id).setLabel('解除を承認').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('emergency:release:reject:'+request.id).setLabel('却下').setStyle(ButtonStyle.Danger)
  );
  return channel.send({embeds:[embed],components:[row]});
}

async function startEmergencyReleaseOtp(interaction,requestId,decision){
  await interaction.deferReply({ephemeral:true});
  const found=await query(
    "SELECT requested_by_discord_id,status,(expires_at>NOW()) AS active FROM approval_requests WHERE id=$1 AND target_type='emergency_stop_release'",
    [requestId]
  );
  const request=found.rows[0];
  if(!request||request.status!=='pending'||!request.active) return interaction.editReply('この解除申請は存在しない、処理済み、または期限切れです。');
  if(request.requested_by_discord_id===interaction.user.id) return interaction.editReply('申請者本人は自分の申請を承認・却下できません。');
  let challenge;
  try{
    challenge=await issueOtpChallenge({
      userId:interaction.user.id,
      action:'emergency_release_'+decision,
      payload:{requestId,decision,channelId:interaction.channelId,messageId:interaction.message.id}
    });
  }catch(error){
    return interaction.editReply(String(error.message||'本人確認コードを発行できませんでした。').slice(0,1500));
  }
  try{
    const user=await client.users.fetch(interaction.user.id);
    await user.send('おひさまゲーム部 管理操作の本人確認コードです。\n\n確認コード：'+challenge.code+'\n有効期限：5分\nこのコードは誰にも共有しないでください。');
  }catch{
    await invalidateOtpChallenge(challenge.id,interaction.user.id);
    return interaction.editReply('DMを受信できないため、操作を中断しました。DiscordのDM受信設定を確認してください。');
  }
  const row=new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('otp:verify:'+challenge.id).setLabel('確認コードを入力').setStyle(ButtonStyle.Primary)
  );
  return interaction.editReply({content:'本人確認コードをDMへ送信しました。5分以内に入力してください。コードは1時間に最大4回発行できます。',components:[row]});
}

async function startAdminActionOtp(interaction,action,payload){
  await interaction.deferReply({ephemeral:true});
  let challenge;
  try{
    challenge=await issueOtpChallenge({userId:interaction.user.id,action:'admin_'+action,payload});
  }catch(error){
    return interaction.editReply(String(error.message||'本人確認コードを発行できませんでした。').slice(0,1500));
  }
  try{
    const user=await client.users.fetch(interaction.user.id);
    await user.send('おひさまゲーム部 管理操作の本人確認コードです。\n\n確認コード：'+challenge.code+'\n有効期限：5分\n操作：'+action+'\nこのコードは誰にも共有しないでください。');
  }catch{
    await invalidateOtpChallenge(challenge.id,interaction.user.id);
    return interaction.editReply('DMを受信できないため、操作を中断しました。DiscordのDM受信設定を確認してください。');
  }
  const row=new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('otp:verify:'+challenge.id).setLabel('確認コードを入力').setStyle(ButtonStyle.Primary)
  );
  return interaction.editReply({content:'本人確認コードをDMへ送信しました。5分以内に入力してください。コードは1時間に最大4回発行できます。確認完了後に操作を実行します。',components:[row]});
}

async function processApprovalDeadlines(){
  const db=await pool.connect();
  let expired=[],reminders=[],emergencyReminder=null;
  try{
    await db.query('BEGIN');
    expired=(await db.query(
      "WITH due AS (SELECT id FROM approval_requests WHERE status='pending' AND expires_at<=NOW() FOR UPDATE SKIP LOCKED) UPDATE approval_requests a SET status='expired',completed_at=NOW() FROM due WHERE a.id=due.id RETURNING a.id,a.target_type,a.target_id,a.requested_by_discord_id"
    )).rows;
    reminders=(await db.query(
      "UPDATE approval_requests SET reminded_at=NOW() WHERE status='pending' AND reminded_at IS NULL AND expires_at>NOW() AND expires_at<=NOW()+interval '1 hour' RETURNING id,target_type,target_id,requested_by_discord_id,expires_at"
    )).rows;
    for(const request of expired){
      await db.query(
        "INSERT INTO audit_logs (action,target_type,target_id,after_state,success,detail) VALUES ('approval.expired',$1,$2,'{\"status\":\"expired\"}'::jsonb,true,'期限切れにより自動失効')",
        [request.target_type,request.id]
      );
    }
    for(const request of reminders){
      await db.query(
        "INSERT INTO audit_logs (action,target_type,target_id,after_state,success,detail) VALUES ('approval.reminder',$1,$2,'{\"reminded\":true}'::jsonb,true,'期限1時間前のリマインド')",
        [request.target_type,request.id]
      );
    }
    const stop=await db.query("SELECT value FROM system_settings WHERE key='emergency_stop' FOR UPDATE");
    if(stop.rows[0]?.value?.enabled===true){
      const state=stop.rows[0].value;
      const last=Date.parse(state.lastReminderAt||state.stoppedAt||0);
      if(!Number.isFinite(last)||Date.now()-last>=60*60*1000){
        emergencyReminder={...state,lastReminderAt:new Date().toISOString()};
        await db.query("UPDATE system_settings SET value=$1::jsonb,updated_at=NOW() WHERE key='emergency_stop'",[JSON.stringify(emergencyReminder)]);
        await db.query(
          "INSERT INTO audit_logs (action,target_type,target_id,after_state,success,detail) VALUES ('system.emergency_stop_reminder','system','emergency_stop',$1::jsonb,true,'定期的な緊急停止状況通知')",
          [JSON.stringify({enabled:true,lastReminderAt:emergencyReminder.lastReminderAt})]
        );
      }
    }
    await db.query('COMMIT');
  }catch(error){
    await db.query('ROLLBACK').catch(()=>{});
    throw error;
  }finally{db.release();}
  if(emergencyReminder){
    await adminLog('🚨 緊急停止は継続中です。理由: '+String(emergencyReminder.reason||'未記録')+' / 復旧進捗: '+String(emergencyReminder.recoveryProgress||'未更新')+' / 次の対応を /recovery-progress で更新してください。');
  }
  for(const request of reminders){
    await adminLog('⏰ 承認申請の期限が1時間以内です: '+request.id+' ('+request.target_type+')');
  }
  for(const request of expired){
    await adminLog('⌛ 承認申請が期限切れで自動失効しました: '+request.id+' ('+request.target_type+')');
  }
}

async function updateRecoveryProgress(actorId,progress){
  const db=await pool.connect();
  try{
    await db.query('BEGIN');
    const result=await db.query("SELECT value FROM system_settings WHERE key='emergency_stop' FOR UPDATE");
    if(result.rows[0]?.value?.enabled!==true) throw new Error('緊急停止中ではありません。');
    const previous=result.rows[0].value;
    const next={...previous,recoveryProgress:progress,progressUpdatedAt:new Date().toISOString(),progressUpdatedBy:actorId};
    await db.query("UPDATE system_settings SET value=$1::jsonb,updated_by_discord_id=$2,updated_at=NOW() WHERE key='emergency_stop'",[JSON.stringify(next),actorId]);
    await db.query(
      "INSERT INTO audit_logs (actor_discord_id,action,target_type,target_id,before_state,after_state,success) VALUES ($1,'system.recovery_progress','system','emergency_stop',$2::jsonb,$3::jsonb,true)",
      [actorId,JSON.stringify({recoveryProgress:previous.recoveryProgress||null}),JSON.stringify({recoveryProgress:progress})]
    );
    await db.query('COMMIT');
    return next;
  }catch(error){
    await db.query('ROLLBACK').catch(()=>{});
    throw error;
  }finally{db.release();}
}

async function panelReply(interaction){
  const r=await query("SELECT COUNT(*) FILTER(WHERE status='pending')::int AS pending,COUNT(*) FILTER(WHERE status='published')::int AS published FROM blog_posts");
  const stop=(await query("SELECT value FROM system_settings WHERE key='emergency_stop'")).rows[0]?.value||{enabled:false};
  const embed=new EmbedBuilder().setColor(stop.enabled?0xd64545:0xffc247).setTitle('☀️ おひさまゲーム部 管理パネル').setDescription('Discord内の管理メニュー')
    .addFields({name:'承認待ち',value:String(r.rows[0].pending),inline:true},{name:'公開中',value:String(r.rows[0].published),inline:true},{name:'Bot',value:client.isReady()?'ONLINE':'OFFLINE',inline:true},{name:'システム',value:stop.enabled?'🚨 緊急停止中':'正常稼働',inline:true});
  const row=new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('panel:refresh').setLabel('更新').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('panel:pending').setLabel('承認待ち一覧').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('panel:health').setLabel('稼働状況').setStyle(ButtonStyle.Secondary)
  );
  return interaction.reply({embeds:[embed],components:[row],ephemeral:true});
}
client.on(Events.InteractionCreate,async i=>{
  try{
    if(i.isChatInputCommand()&&i.commandName==='recovery-progress'){
      const authorized=isAdmin(i)||await hasProxyPermission(i.user.id,'recovery:progress');
      if(!authorized)return i.reply({content:'管理者または復旧進捗更新の代理権限が必要です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const progress=i.options.getString('progress',true).trim();
      if(!progress)return i.editReply('復旧進捗を入力してください。');
      const state=await updateRecoveryProgress(i.user.id,progress);
      await adminLog('RECOVERY PROGRESS UPDATED by '+i.user.id+': '+progress);
      return i.editReply('復旧進捗を更新しました。次回の定期通知にも反映されます。');
    }
    if(i.isChatInputCommand()&&i.commandName==='proxy-admin-grant'){
      if(!isAdmin(i))return i.reply({content:'サーバー管理者・ブログ管理者専用機能です。',ephemeral:true});
      const target=i.options.getUser('member',true),hours=i.options.getInteger('hours',true);
      if(target.bot)return i.reply({content:'Botアカウントには代理権限を付与できません。',ephemeral:true});
      return startAdminActionOtp(i,'proxy_grant',{userId:target.id,hours,scope:i.options.getString('scope',true)});
    }
    if(i.isChatInputCommand()&&i.commandName==='proxy-admin-list'){
      if(!isAdmin(i))return i.reply({content:'サーバー管理者・ブログ管理者専用機能です。',ephemeral:true});
      const rows=await listProxyDelegations(20);
      const body=rows.length?rows.map(d=>'ID：'+d.id+'\n対象：'+d.discord_user_id+'\n権限：'+d.permissions.join(', ')+'\n期限：'+new Date(d.valid_until).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})+'\n状態：'+(d.revoked_at?'失効':new Date(d.valid_until).getTime()<=Date.now()?'期限切れ':'有効')).join('\n\n'):'代理権限は登録されていません。';
      return i.reply({content:body.slice(0,1900),ephemeral:true});
    }
    if(i.isChatInputCommand()&&i.commandName==='proxy-admin-revoke'){
      if(!isAdmin(i))return i.reply({content:'サーバー管理者・ブログ管理者専用機能です。',ephemeral:true});
      return startAdminActionOtp(i,'proxy_revoke',{delegationId:i.options.getString('delegation-id',true)});
    }
    if(i.isChatInputCommand()&&i.commandName==='emergency-status'){
      if(!isAdmin(i))return i.reply({content:'管理者専用機能です。',ephemeral:true});
      const state=(await query("SELECT value FROM system_settings WHERE key='emergency_stop'")).rows[0]?.value||{enabled:false};
      return i.reply({content:state.enabled
        ? '🚨 緊急停止中\n理由：'+String(state.reason||'未記録')+'\n開始：'+String(state.stoppedAt||'不明')+'\n復旧進捗：'+String(state.recoveryProgress||'未更新')+'\n障害ID：'+String(state.incidentId||'未登録')+'\n実行者ID：'+String(state.actorId||'不明')
        : '☀️ 緊急停止は有効になっていません。',ephemeral:true});
    }
    if(i.isChatInputCommand()&&i.commandName==='emergency-stop'){
      if(!isAdmin(i))return i.reply({content:'管理者専用機能です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const reason=i.options.getString('reason',true).trim();
      if(!reason)return i.editReply('停止理由を入力してください。');
      const changed=await activateEmergencyStop(i.user.id,reason);
      if(!changed)return i.editReply('すでに緊急停止中です。/emergency-status で状態を確認できます。');
      await adminLog('🚨 EMERGENCY STOP by '+i.user.id+'\nReason: '+reason);
      return i.editReply('🚨 緊急停止を有効にしました。ブログ投稿・承認・却下は停止し、公開サイトの閲覧APIは継続します。解除は別管理者の承認フローを通すまで実行できません。');
    }

    if(i.isChatInputCommand()&&i.commandName==='incident-create'){
      if(!isAdmin(i))return i.reply({content:'障害記録の作成は管理者専用です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const incident=await createIncident({severity:i.options.getString('severity',true),summary:i.options.getString('summary',true),rootCause:i.options.getString('cause',true),impact:i.options.getString('impact',true),actorId:i.user.id});
      await adminLog('INCIDENT CREATED: '+incident.id+' by '+i.user.id);
      return i.editReply('障害記録を作成しました。\nID：'+incident.id+'\n重要度：'+incident.severity+'\n※停止時刻は /incident-update で実時刻を記録してください。復旧タスク作成時にこのIDを関連付けてください。');
    }
    if(i.isChatInputCommand()&&i.commandName==='incident-update'){
      if(!isAdmin(i))return i.reply({content:'障害記録の更新は管理者専用です。',ephemeral:true});
      return startAdminActionOtp(i,'incident_update',{
        incidentId:i.options.getString('incident-id',true),status:i.options.getString('status',true),
        rootCause:i.options.getString('cause',true),impact:i.options.getString('impact',true),
        prevention:i.options.getString('prevention',true),stoppedAt:i.options.getString('stopped-at')||null
      });
    }
    if(i.isChatInputCommand()&&i.commandName==='incident-list'){
      if(!isAdmin(i))return i.reply({content:'障害記録の閲覧は管理者専用です。',ephemeral:true});
      const rows=await listIncidents(i.options.getInteger('limit')||10);
      const body=rows.length?rows.map(x=>'**'+x.summary+'**\nID：'+x.id+'\n重要度：'+x.severity+' / 状態：'+x.status+'\n検知：'+new Date(x.detected_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})+'\n停止：'+(x.stopped_at?new Date(x.stopped_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'}):'未記録')+' / 復旧：'+(x.recovered_at?new Date(x.recovered_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'}):'未復旧')).join('\n\n'):'障害記録はありません。';
      return i.reply({content:body.slice(0,1900),ephemeral:true});
    }
    if(i.isChatInputCommand()&&i.commandName==='recovery-report'){
      if(!isAdmin(i))return i.reply({content:'復旧報告書の閲覧は管理者専用です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const r=await getRecoveryReport(i.options.getString('report-id',true));
      const body='【復旧報告書】\n'+r.task_title+'\n報告書ID：'+r.id+'\n障害：'+(r.incident_summary||'未関連付け')+'\n重要度：'+r.severity+'\n原因：'+(r.root_cause||'未記録')+'\n影響：'+(r.impact||'未記録')+'\n停止：'+(r.stopped_at?new Date(r.stopped_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'}):'未記録')+'\n復旧：'+(r.recovered_at?new Date(r.recovered_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'}):'未記録')+'\n作業：'+(r.recovery_work||r.completion_report||'未記録')+'\nテスト：'+(r.test_result||'未記録')+'\n再発防止：'+(r.prevention||'未記録')+'\n承認者：'+r.approved_by_discord_id;
      return i.editReply(body.slice(0,1900));
    }

    if(i.isChatInputCommand()&&i.commandName==='recovery-task-create'){
      if(!isAdmin(i))return i.reply({content:'管理者専用機能です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const task=await createRecoveryTask({title:i.options.getString('title',true),description:i.options.getString('description')||'',severity:i.options.getString('severity',true),assigneeId:i.options.getUser('assignee')?.id,actorId:i.user.id,incidentId:i.options.getString('incident-id')||null});
      await adminLog('RECOVERY TASK CREATED: '+task.id+' by '+i.user.id);
      return i.editReply('復旧タスクを作成しました。\nID：'+task.id+'\n期限：'+new Date(task.due_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})+'\n担当：'+(i.options.getUser('assignee')?.tag||'未割当'));
    }
    if(i.isChatInputCommand()&&i.commandName==='recovery-task-assign'){
      if(!isAdmin(i))return i.reply({content:'担当者の割り当ては管理者専用です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const target=i.options.getUser('assignee',true);
      if(target.bot)return i.editReply('Botアカウントは担当者にできません。');
      const task=await assignRecoveryTask({taskId:i.options.getString('task-id',true),assigneeId:target.id,actorId:i.user.id});
      await adminLog('RECOVERY TASK ASSIGNED: '+task.id+' to '+target.id+' by '+i.user.id);
      return i.editReply('担当者を割り当てました。タスクID：'+task.id+' / 担当：'+target.tag);
    }
    if(i.isChatInputCommand()&&i.commandName==='recovery-task-list'){
      if(!isAdmin(i)&&!await hasProxyPermission(i.user.id,'recovery:tasks'))return i.reply({content:'復旧タスク閲覧権限が必要です。',ephemeral:true});
      const rows=await listRecoveryTasks(i.options.getInteger('limit')||10);
      if(!rows.length)return i.reply({content:'復旧タスクはありません。',ephemeral:true});
      const entries=rows.map(t=>{
        const progress=String(t.progress_note||'').trim();
        return '**'+t.title+'**\nID：'+t.id+'\n状態：'+t.status+' / '+t.severity+'\n期限：'+(t.due_at?new Date(t.due_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'}):'未設定')+'\n担当：'+(Array.isArray(t.assignees)&&t.assignees.length?t.assignees.join(', '):'未割当')+'\n進捗：'+(progress?progress.slice(0,180)+(progress.length>180?'…':''):'未記入')+'\n関連障害：'+(t.incident_id||'なし')+'\n最終更新：'+(t.updated_at?new Date(t.updated_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'}):'不明');
      });
      const chunks=[];
      let chunk='';
      for(const entry of entries){
        const next=chunk?chunk+'\n\n'+entry:entry;
        if(next.length>1800&&chunk){chunks.push(chunk);chunk=entry;}else{chunk=next;}
      }
      if(chunk)chunks.push(chunk);
      await i.reply({content:chunks[0],ephemeral:true,allowedMentions:{parse:[]}});
      for(const extra of chunks.slice(1))await i.followUp({content:extra,ephemeral:true,allowedMentions:{parse:[]}});
      return;
    }
    if(i.isChatInputCommand()&&i.commandName==='recovery-task-history'){
      if(!isAdmin(i)&&!await hasProxyPermission(i.user.id,'recovery:tasks'))return i.reply({content:'復旧タスク閲覧権限が必要です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const result=await listRecoveryTaskAssignments(i.options.getString('task-id',true),i.options.getInteger('limit')||20);
      if(!result.history.length)return i.editReply('「'+result.task.title+'」の担当変更履歴はありません。');
      const lines=result.history.map((h,index)=>{
        const before=Array.isArray(h.previous_assignees)&&h.previous_assignees.length?h.previous_assignees.map(id=>'<@'+id+'>').join(', '):'未割当';
        const after=Array.isArray(h.new_assignees)&&h.new_assignees.length?h.new_assignees.map(id=>'<@'+id+'>').join(', '):'未割当';
        const label=h.event_type==='created'?'作成時の担当':'担当変更';
        return '**'+(index+1)+'. '+label+'**\n'+before+' → '+after+'\n操作：'+(h.actor_discord_id?'<@'+h.actor_discord_id+'>':'システム')+'\n日時：'+new Date(h.created_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'});
      });
      const chunks=[];
      let current='**担当履歴：'+result.task.title+'**\nタスクID：'+result.task.id+'\n\n';
      for(const line of lines){if((current+'\n\n'+line).length>1800){chunks.push(current);current=line;}else current+=(current.endsWith('\n\n')?'':'\n\n')+line;}
      if(current)chunks.push(current);
      await i.editReply({content:chunks[0],allowedMentions:{parse:[]}});
      for(const extra of chunks.slice(1))await i.followUp({content:extra,ephemeral:true,allowedMentions:{parse:[]}});
      return;
    }
    if(i.isChatInputCommand()&&i.commandName==='recovery-task-update'){
      if(!isAdmin(i)&&!await hasProxyPermission(i.user.id,'recovery:tasks'))return i.reply({content:'復旧タスク更新の代理権限が必要です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const task=await updateRecoveryTask({taskId:i.options.getString('task-id',true),actorId:i.user.id,status:i.options.getString('status',true),progress:i.options.getString('progress')||''});
      return i.editReply('タスクの進捗を更新しました。ID：'+task.id);
    }
    if(i.isChatInputCommand()&&i.commandName==='recovery-task-complete'){
      if(!isAdmin(i)&&!await hasProxyPermission(i.user.id,'recovery:tasks'))return i.reply({content:'復旧タスク更新の代理権限が必要です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const task=await completeRecoveryTask({taskId:i.options.getString('task-id',true),actorId:i.user.id,report:i.options.getString('report',true)});
      await adminLog('RECOVERY TASK COMPLETION SUBMITTED: '+task.id+' by '+i.user.id);
      return i.editReply('完了報告を受け付けました。別の担当者によるテスト待ちです。ID：'+task.id);
    }
    if(i.isChatInputCommand()&&i.commandName==='recovery-task-test'){
      if(!isAdmin(i)&&!await hasProxyPermission(i.user.id,'recovery:tasks'))return i.reply({content:'復旧タスクテストの権限が必要です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const task=await testRecoveryTask({taskId:i.options.getString('task-id',true),actorId:i.user.id,passed:i.options.getBoolean('passed',true),resultText:i.options.getString('result',true)});
      await adminLog('RECOVERY TASK TEST '+task.status.toUpperCase()+': '+task.id+' by '+i.user.id);
      return i.editReply(task.status==='verified'?'第三者テストに合格しました。管理者の最終承認待ちです。':'テスト結果を記録しました。不合格のため作業中へ戻しました。');
    }
    if(i.isChatInputCommand()&&i.commandName==='recovery-task-approve'){
      if(!isAdmin(i))return i.reply({content:'最終承認は管理者専用です。',ephemeral:true});
      return startAdminActionOtp(i,'recovery_task_approve',{taskId:i.options.getString('task-id',true)});
    }

    if(i.isChatInputCommand()&&i.commandName==='emergency-resume-request'){
      if(!isAdmin(i))return i.reply({content:'管理者専用機能です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const reason=i.options.getString('reason',true).trim();
      if(!reason)return i.editReply('復旧理由を入力してください。');
      if(i.options.getBoolean('safety-confirmed')!==true) return i.editReply('安全確認が完了していないため、解除申請は作成できません。');
      const result=await createEmergencyReleaseRequest(i.user.id,reason);
      await sendEmergencyReleaseCard(result.request);
      if(result.created) await adminLog('EMERGENCY RESUME REQUESTED: '+result.request.id+' by '+i.user.id);
      return i.editReply(result.created
        ? '解除申請を送信しました。別の管理者1名の承認後に再開されます。申請期限は24時間です。'
        : '有効な解除申請がすでにあるため、承認カードを再掲しました。別の管理者による確認を待っています。');
    }
    if(i.isChatInputCommand()&&i.commandName==='audit-recent'){
      if(!isAdmin(i))return i.reply({content:'管理者専用機能です。',ephemeral:true});
      const limit=i.options.getInteger('limit')||10;
      const r=await query('SELECT actor_discord_id,action,target_type,target_id,created_at FROM audit_logs ORDER BY created_at DESC LIMIT $1',[limit]);
      const lines=r.rows.map(row=>{
        const at=new Date(row.created_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'});
        return at+' | '+row.action+' | actor '+(row.actor_discord_id||'system')+' | '+(row.target_type||'-')+':'+(row.target_id||'-');
      });
      return i.reply({content:'📋 直近の監査ログ\n'+(lines.join('\n')||'ログはありません。').slice(0,1850),ephemeral:true});
    }
    if(i.isChatInputCommand()&&i.commandName==='backup-run'){
      if(!isAdmin(i.member))return i.reply({content:'サーバー管理者・ブログ管理者専用機能です。',ephemeral:true});
      return startAdminActionOtp(i,'backup_run',{});
    }
    if(i.isChatInputCommand()&&i.commandName==='backup-list'){
      if(!isAdmin(i.member))return i.reply({content:'サーバー管理者・ブログ管理者専用機能です。',ephemeral:true});
      const rows=await listBackups(i.options.getInteger('limit')||10);
      const body=rows.length?rows.map(b=>'ID：'+b.id+'\n状態：'+b.status+' / '+b.kind+'\nサイズ：'+(b.size_bytes===null?'—':(Number(b.size_bytes)/1024/1024).toFixed(2)+' MB')+'\n開始：'+new Date(b.started_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})+'\n検証：'+(b.detail?.verified?'完了':'未実施')).join('\n\n'):'バックアップ履歴はありません。';
      return i.reply({content:body.slice(0,1900),ephemeral:true});
    }
    if(i.isChatInputCommand()&&i.commandName==='backup-verify'){
      if(!isAdmin(i.member))return i.reply({content:'サーバー管理者・ブログ管理者専用機能です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const id=i.options.getString('backup-id',true).trim();
      const result=await verifyBackup(id,i.user.id);
      await adminLog('DATABASE BACKUP VERIFIED: '+result.id);
      return i.editReply('バックアップの検証に成功しました！\nチェックサム一致・AES-256-GCM認証・pg_restoreアーカイブ一覧の読み取りを確認しました。\nID：'+result.id);
    }
    if(i.isChatInputCommand()&&i.commandName==='backup-restore-preview'){
      if(!isAdmin(i.member))return i.reply({content:'サーバー管理者・ブログ管理者専用機能です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const id=i.options.getString('backup-id',true).trim();
      const result=await previewBackupRestore(id,i.user.id);
      const entries=result.preview.length?result.preview.map(line=>'• '+line).join('\n'):'アーカイブ項目を確認できませんでした。';
      return i.editReply(
        '🔎 **復旧プレビュー（読み取り専用）**\n'+
        'ID：'+result.id+'\n作成日時：'+new Date(result.startedAt).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})+
        '\nサイズ：'+(result.sizeBytes/1024/1024).toFixed(2)+' MB'+
        '\nSHA-256：一致\nAES-256-GCM：認証成功'+
        '\nアーカイブ項目数：'+result.archiveEntries+
        '\n\n**先頭のアーカイブ項目**\n'+entries+
        '\n\n⚠️ これは復旧内容の事前確認です。DBへの復元・変更は一切行っていません。'
      );
    }
    if(i.isChatInputCommand()&&i.commandName==='panel'){
      if(!isAdmin(i))return i.reply({content:'管理者専用機能です。',ephemeral:true});
      await audit({actorId:i.user.id,action:'panel.open',targetType:'admin_panel'});return panelReply(i);
    }
    if(i.isChatInputCommand()&&i.commandName==='member-list'){
      if(!isAdmin(i))return i.reply({content:'メンバー管理は管理者専用です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const rows=await listWebsiteMembers({includeInactive:i.options.getBoolean('include-inactive')===true});
      if(!rows.length)return i.editReply('登録メンバーはいません。');
      const lines=rows.map(m=>'**'+m.name+'** ('+m.id+')\n状態：'+(m.active?'公開':'非公開')+' / 順序：'+m.display_order+'\nニックネーム：'+(m.nickname||'未設定'));
      const chunks=[];
      let current='**公式サイト メンバー一覧**\n';
      for(const line of lines){if((current+'\n\n'+line).length>1800){chunks.push(current);current=line;}else current+='\n\n'+line;}
      if(current)chunks.push(current);
      await i.editReply({content:chunks[0],allowedMentions:{parse:[]}});
      for(const extra of chunks.slice(1))await i.followUp({content:extra,ephemeral:true,allowedMentions:{parse:[]}});
      return;
    }
    if(i.isChatInputCommand()&&i.commandName==='member-create'){
      if(!isAdmin(i))return i.reply({content:'メンバー登録は管理者専用です。',ephemeral:true});
      const fields={
        name:i.options.getString('name',true),nickname:i.options.getString('nickname')||'',icon:i.options.getString('icon')||'☀️',
        games:i.options.getString('games')||'',hobbies:i.options.getString('hobbies')||'',skills:i.options.getString('skills')||'',
        bio:i.options.getString('bio')||'',xUrl:i.options.getString('x-url')||'',youtubeUrl:i.options.getString('youtube-url')||''
      };
      return startAdminActionOtp(i,'member_create',{fields});
    }
    if(i.isChatInputCommand()&&i.commandName==='member-edit'){
      if(!isAdmin(i))return i.reply({content:'メンバー編集は管理者専用です。',ephemeral:true});
      const fields={
        name:i.options.getString('name'),nickname:i.options.getString('nickname'),icon:i.options.getString('icon'),
        games:i.options.getString('games'),hobbies:i.options.getString('hobbies'),skills:i.options.getString('skills'),
        bio:i.options.getString('bio'),xUrl:i.options.getString('x-url'),youtubeUrl:i.options.getString('youtube-url')
      };
      return startAdminActionOtp(i,'member_edit',{memberId:i.options.getString('member-id',true),fields});
    }
    if(i.isChatInputCommand()&&i.commandName==='member-status'){
      if(!isAdmin(i))return i.reply({content:'メンバー公開状態の変更は管理者専用です。',ephemeral:true});
      return startAdminActionOtp(i,'member_status',{
        memberId:i.options.getString('member-id',true),active:i.options.getBoolean('active',true)
      });
    }
    if(i.isChatInputCommand()&&i.commandName==='blog-image-cleanup'){
      if(!isAdmin(i))return i.reply({content:'画像ストレージの整理は管理者専用です。',ephemeral:true});
      const execute=i.options.getBoolean('execute',true);
      if(execute)return startAdminActionOtp(i,'blog_image_cleanup',{minimumAgeHours:24});
      await i.deferReply({ephemeral:true});
      const result=await cleanupOrphanedBlogImages({execute:false,minimumAgeHours:24});
      const samples=result.sampleKeys.length?'\n候補例：\n'+result.sampleKeys.map(key=>'・'+key).join('\n'):'';
      return i.editReply('画像整理の確認結果（削除なし）\n調査：'+result.scanned+'件\n未参照・24時間以上経過：'+result.orphanCount+'件'+samples+'\n実際の削除には execute:true と本人確認が必要です。');
    }
    if(i.isChatInputCommand()&&i.commandName==='blog-stats'){
      if(!isAdmin(i))return i.reply({content:'閲覧数ランキングは管理者専用です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const rows=await listPublishedBlogStats(i.options.getInteger('limit')||10);
      if(!rows.length)return i.editReply('公開中のブログ記事はありません。');
      const lines=rows.map((post,index)=>{
        const date=post.publishedAt?new Date(post.publishedAt).toLocaleDateString('ja-JP',{timeZone:'Asia/Tokyo'}):'日付未設定';
        return '**'+(index+1)+'. '+post.title+'**\n投稿者：'+post.author+' / 公開日：'+date+'\n閲覧数：'+Number(post.viewCount||0).toLocaleString('ja-JP')+'回\n記事ID：'+post.id;
      });
      const chunks=[];
      let current='**公開ブログ閲覧数ランキング**\n';
      for(const line of lines){if((current+'\n\n'+line).length>1800){chunks.push(current);current=line;}else current+='\n\n'+line;}
      if(current)chunks.push(current);
      await i.editReply({content:chunks[0],allowedMentions:{parse:[]}});
      for(const extra of chunks.slice(1))await i.followUp({content:extra,ephemeral:true,allowedMentions:{parse:[]}});
      return;
    }
    if(i.isChatInputCommand()&&i.commandName==='blog-unpublish'){
      if(!isAdmin(i))return i.reply({content:'管理者専用機能です。',ephemeral:true});
      return startAdminActionOtp(i,'blog_unpublish',{
        postId:i.options.getString('post-id',true).trim(),reason:i.options.getString('reason',true).trim()
      });
    }
    if(i.isChatInputCommand()&&i.commandName==='blog-republish'){
      if(!isAdmin(i))return i.reply({content:'管理者専用機能です。',ephemeral:true});
      return startAdminActionOtp(i,'blog_republish',{postId:i.options.getString('post-id',true).trim()});
    }
    if(i.isChatInputCommand()&&i.commandName==='blog-edit'){
      if(!isAdmin(i))return i.reply({content:'管理者専用機能です。',ephemeral:true});
      const title=i.options.getString('title',true).trim();
      const body=['body1','body2','body3'].map(k=>i.options.getString(k)).filter(Boolean).join('\n\n');
      return startAdminActionOtp(i,'blog_edit',{
        postId:i.options.getString('post-id',true).trim(),title,body
      });
    }

    if(i.isChatInputCommand()&&i.commandName==='blog-draft'){
      await i.deferReply({ephemeral:true});
      const title=i.options.getString('title',true).trim();
      const body=['body1','body2','body3'].map(k=>i.options.getString(k)).filter(Boolean).join('\n\n');
      const attachments=Array.from({length:10},(_,n)=>i.options.getAttachment('photo'+(n+1))).filter(Boolean);
      const draft=await saveDraft({actorId:i.user.id,authorName:i.member?.displayName||i.user.globalName||i.user.username,title,body,attachments});
      return i.editReply('📝 下書きを保存しました！\nタイトル：'+draft.title+'\n写真：'+draft.imageCount+'枚\n下書きID：'+draft.id+'\n申請するときは /blog-submit-draft を使ってね。');
    }

    if(i.isChatInputCommand()&&i.commandName==='blog-draft-edit'){
      await i.deferReply({ephemeral:true});
      const postId=i.options.getString('post-id',true).trim();
      const title=i.options.getString('title',true).trim();
      const body=['body1','body2','body3'].map(k=>i.options.getString(k)).filter(Boolean).join('\n\n');
      const draft=await updateDraft({postId,actorId:i.user.id,title,body});
      return i.editReply('下書きを更新しました。写真はそのまま保持されています。\nタイトル：'+draft.title+'\n下書きID：'+draft.id);
    }
    if(i.isChatInputCommand()&&i.commandName==='blog-draft-image-add'){
      await i.deferReply({ephemeral:true});
      const postId=i.options.getString('post-id',true).trim();
      const attachment=i.options.getAttachment('photo',true);
      const result=await addDraftImage({postId,actorId:i.user.id,attachment:{
        url:attachment.url,contentType:attachment.contentType,size:attachment.size
      }});
      return i.editReply('下書きに写真を追加しました！写真：'+result.imageCount+'枚 / 番号：'+result.position+'\n最大10枚まで追加できます。');
    }
    if(i.isChatInputCommand()&&i.commandName==='blog-draft-image-replace'){
      await i.deferReply({ephemeral:true});
      const postId=i.options.getString('post-id',true).trim();
      const position=i.options.getInteger('position',true);
      const attachment=i.options.getAttachment('photo',true);
      await replaceDraftImage({postId,actorId:i.user.id,position,attachment:{
        url:attachment.url,contentType:attachment.contentType,size:attachment.size
      }});
      return i.editReply('下書きの写真番号 '+position+' を差し替えました。');
    }
    if(i.isChatInputCommand()&&i.commandName==='blog-draft-image-remove'){
      await i.deferReply({ephemeral:true});
      const postId=i.options.getString('post-id',true).trim();
      const position=i.options.getInteger('position',true);
      await removeDraftImage({postId,actorId:i.user.id,position});
      return i.editReply('下書きから写真番号 '+position+' を削除しました。');
    }
    if(i.isChatInputCommand()&&i.commandName==='blog-my-drafts'){
      const drafts=await listMyDrafts(i.user.id,20,0);
      const lines=drafts.map((d,n)=>(n+1)+'. '+d.title+'\nID: '+d.id+' / 写真: '+d.image_count+'枚 / 更新: '+new Date(d.updated_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'}));
      return i.reply({content:'📝 あなたの下書き（最新20件）\n\n'+(lines.join('\n\n')||'下書きはありません。'),ephemeral:true});
    }
    if(i.isChatInputCommand()&&i.commandName==='blog-submit-draft'){
      await i.deferReply({ephemeral:true});
      const postId=i.options.getString('post-id',true).trim();
      const scheduledAt=i.options.getString('publish-at');
      const post=await submitDraftForApproval({postId,actorId:i.user.id,scheduledAt});
      await sendReview(i,post);
      await adminLog('BLOG DRAFT SUBMITTED: '+post.id+' by '+i.user.id);
      return i.editReply(scheduledAt?'予約日時付きで承認申請を送信しました！管理者の承認後、指定日時に公開されます。':'承認申請を送信しました！管理者の確認後に公開されます。');
    }
    if(i.isChatInputCommand()&&i.commandName==='blog-submit'){
      await i.deferReply({ephemeral:true});
      const isOfficial=i.options.getBoolean('official')===true;
      if(isOfficial&&!isAdmin(i)) return i.editReply('公式ブログの投稿は管理者専用です。');
      const title=i.options.getString('title',true).trim();
      const body=['body1','body2','body3'].map(k=>i.options.getString(k)).filter(Boolean).join('\n\n');
      const attachments=Array.from({length:10},(_,n)=>i.options.getAttachment('photo'+(n+1))).filter(Boolean);
      const authorName=isOfficial?'おひさまゲーム部公式':(i.member?.displayName||i.user.globalName||i.user.username);
      const scheduledAt=i.options.getString('publish-at');
      const post=await submitPost({actorId:i.user.id,title,body,attachments,authorName,isOfficial,scheduledAt});
      const saved=(await query('SELECT * FROM blog_posts WHERE id=$1',[post.id])).rows[0];
      await sendReview(i,{...saved,imageCount:post.imageCount});
      await i.editReply(scheduledAt?'予約日時付きで投稿を受け付けました！管理者の承認後、指定日時に公開されます。':'投稿を受け付けました！管理者の承認後に公開されます。');
    }
    if(i.isButton()&&i.customId.startsWith('panel:')){
      if(!isAdmin(i.member))return i.reply({content:'管理者専用機能です。',ephemeral:true});
      if(i.customId==='panel:pending'||i.customId.startsWith('panel:pending:')){
        const page=Math.max(0,Number(i.customId.split(':')[2]||0)||0);
        const pageSize=10;
        const total=Number((await query("SELECT COUNT(*)::int AS count FROM blog_posts WHERE status='pending'")).rows[0].count);
        const pages=Math.max(1,Math.ceil(total/pageSize));
        const current=Math.min(page,pages-1);
        const r=await query(
          "SELECT title,author_name,id FROM blog_posts WHERE status='pending' ORDER BY created_at LIMIT $1 OFFSET $2",
          [pageSize,current*pageSize]
        );
        const lines=r.rows.map((p,n)=>(current*pageSize+n+1)+'. '+p.title+' — '+p.author_name+'\nID: '+p.id);
        const row=new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('panel:pending:'+Math.max(0,current-1)).setLabel('前へ').setStyle(ButtonStyle.Secondary).setDisabled(current===0),
          new ButtonBuilder().setCustomId('panel:pending:'+Math.min(pages-1,current+1)).setLabel('次へ').setStyle(ButtonStyle.Secondary).setDisabled(current>=pages-1)
        );
        const payload={content:'📥 承認待ち ('+total+'件) — '+(current+1)+'/'+pages+'ページ\n\n'+(lines.join('\n\n')||'承認待ちはありません。'),components:total>0?[row]:[]};
        if(i.customId==='panel:pending')return i.reply({...payload,ephemeral:true});
        return i.update(payload);
      }
      if(i.customId==='panel:health'){
        const db=await healthCheck().then(()=>'接続中').catch(()=>'切断');
        return i.reply({content:'Bot: '+(client.isReady()?'ONLINE':'OFFLINE')+'\nDB: '+db+'\n稼働時間: '+Math.floor(process.uptime())+'秒',ephemeral:true});
      }
      await i.deferUpdate();return panelReply({reply:p=>i.followUp({...p,ephemeral:true})});
    }
    if(i.isButton()&&i.customId.startsWith('otp:verify:')){
      if(!isAdmin(i.member))return i.reply({content:'管理者専用機能です。',ephemeral:true});
      const challengeId=i.customId.split(':').at(-1);
      const challenge=await query(
        'SELECT id FROM otp_challenges WHERE id=$1 AND discord_user_id=$2 AND completed_at IS NULL AND invalidated_at IS NULL AND expires_at>NOW()',
        [challengeId,i.user.id]
      );
      if(!challenge.rows[0])return i.reply({content:'確認コードが無効または期限切れです。元の承認ボタンから再発行してください。',ephemeral:true});
      const modal=new ModalBuilder().setCustomId('otp:submit:'+challengeId).setTitle('本人確認');
      const code=new TextInputBuilder().setCustomId('code').setLabel('DMに届いた6桁の確認コード').setStyle(TextInputStyle.Short).setMinLength(6).setMaxLength(6).setRequired(true);
      modal.addComponents(new ActionRowBuilder().addComponents(code));
      return i.showModal(modal);
    }
    if(i.isButton()&&i.customId.startsWith('emergency:release:')){
      if(!isAdmin(i.member))return i.reply({content:'管理者専用機能です。',ephemeral:true});
      const [, , action, requestId]=i.customId.split(':');
      return startEmergencyReleaseOtp(i,requestId,action==='approve'?'approve':'reject');
    }
    if(i.isButton()&&i.customId.startsWith('blog:')){
      const bits=i.customId.split(':'),action=bits[1],postId=bits[2];
      if(!isAdmin(i.member))return i.reply({content:'管理者専用機能です。',ephemeral:true});
      if(action==='reject'){
        const modal=new ModalBuilder().setCustomId('blog:reject-reason:'+postId+':'+i.message.id).setTitle('記事の却下');
        const reason=new TextInputBuilder().setCustomId('reason').setLabel('却下理由').setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true);
        modal.addComponents(new ActionRowBuilder().addComponents(reason));return i.showModal(modal);
      }
      if(action==='approve'){
        return startAdminActionOtp(i,'blog_approve',{postId,channelId:i.channelId,messageId:i.message.id});
      }
    }
    if(i.isModalSubmit()&&i.customId.startsWith('otp:submit:')){
      if(!isAdmin(i.member))return i.reply({content:'管理者専用機能です。',ephemeral:true});
      await i.deferReply({ephemeral:true});
      const challengeId=i.customId.split(':').at(-1);
      const code=i.fields.getTextInputValue('code').trim();
      const verification=await verifyOtpChallenge({challengeId,userId:i.user.id,code});
      if(!verification.ok)return i.editReply(verification.reason);
      const payload=verification.payload||{};
      if(['emergency_release_approve','emergency_release_reject'].includes(verification.action)){
        const result=await decideEmergencyRelease(payload.requestId,i.user.id,payload.decision);
        const channel=await client.channels.fetch(payload.channelId).catch(()=>null);
        const message=channel?.messages?.fetch ? await channel.messages.fetch(payload.messageId).catch(()=>null) : null;
        if(message&&(result.status==='approved'||result.status==='rejected'||result.status==='expired')){
          const label=result.status==='approved'?'解除承認済み・システム再開':result.status==='rejected'?'解除申請は却下されました。':'解除申請は期限切れです。';
          await message.edit({content:label,embeds:message.embeds,components:[]}).catch(console.error);
        }
        await adminLog('EMERGENCY RESUME '+result.status.toUpperCase()+': request '+payload.requestId+' by '+i.user.id);
        return i.editReply(result.status==='approved'?'本人確認と別管理者承認が完了し、システムを再開しました。':result.status==='rejected'?'本人確認後、解除申請を却下しました。':result.status==='expired'?'本人確認中に申請期限が切れました。':'本人確認が完了しました。');
      }
      if(verification.action==='admin_member_create'){
        const member=await createWebsiteMember({actorId:i.user.id,fields:payload.fields||{}});
        await adminLog('WEBSITE MEMBER CREATED: '+member.id+' by '+i.user.id);
        return i.editReply('本人確認が完了し、メンバーを登録しました。\nID：'+member.id+'\n名前：'+member.name);
      }
      if(verification.action==='admin_member_edit'){
        const member=await updateWebsiteMember({memberId:payload.memberId,actorId:i.user.id,fields:payload.fields||{}});
        await adminLog('WEBSITE MEMBER UPDATED: '+member.id+' by '+i.user.id);
        return i.editReply('本人確認が完了し、プロフィールを更新しました。\nID：'+member.id+'\n名前：'+member.name);
      }
      if(verification.action==='admin_member_status'){
        const member=await setWebsiteMemberActive({memberId:payload.memberId,active:payload.active,actorId:i.user.id});
        await adminLog('WEBSITE MEMBER STATUS: '+member.id+' active='+member.active+' by '+i.user.id);
        return i.editReply('本人確認が完了し、公開状態を'+(member.active?'公開':'非公開')+'に変更しました。\n'+member.name+' ('+member.id+')');
      }
      if(verification.action==='admin_blog_image_cleanup'){
        const result=await cleanupOrphanedBlogImages({actorId:i.user.id,execute:true,minimumAgeHours:payload.minimumAgeHours||24});
        await adminLog('BLOG IMAGE CLEANUP: scanned='+result.scanned+' orphaned='+result.orphanCount+' deleted='+result.deletedCount+' by '+i.user.id);
        return i.editReply('本人確認が完了し、画像整理を実行しました。\n調査：'+result.scanned+'件\n候補：'+result.orphanCount+'件\n削除：'+result.deletedCount+'件\n失敗：'+(result.failedCount||0)+'件'+((result.failedCount||0)>0?'\n一部の削除に失敗しました。監査ログを確認してください。':''));
      }
      if(verification.action==='admin_blog_approve'){
        const post=await approvePost(payload.postId,i.user.id);
        const channel=await client.channels.fetch(payload.channelId).catch(()=>null);
        const message=channel?.messages?.fetch?await channel.messages.fetch(payload.messageId).catch(()=>null):null;
        if(message)await message.edit({content:post.status==='scheduled'?'承認済み・予約投稿に登録しました':'承認・公開済み',embeds:message.embeds,components:[]}).catch(console.error);
        const author=await client.users.fetch(post.author_discord_id).catch(()=>null);
        await author?.send(post.status==='scheduled'?'ブログ「'+post.title+'」が承認され、'+new Date(post.scheduled_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})+' に公開予約されました！':'ブログ「'+post.title+'」が承認され、公開されました！').catch(()=>{});
        await adminLog((post.status==='scheduled'?'BLOG SCHEDULED: ':'BLOG APPROVED: ')+post.id+' by '+i.user.id);
        return i.editReply('本人確認が完了し、ブログを承認しました。');
      }
      if(verification.action==='admin_blog_reject'){
        const post=await rejectPost(payload.postId,i.user.id,payload.reason);
        const channel=await client.channels.fetch(payload.channelId).catch(()=>null);
        const message=payload.messageId&&channel?.messages?.fetch?await channel.messages.fetch(payload.messageId).catch(()=>null):null;
        if(message)await message.edit({content:'却下済み：'+payload.reason,embeds:message.embeds,components:[],allowedMentions:{parse:[]}}).catch(console.error);
        const author=await client.users.fetch(post.author_discord_id).catch(()=>null);
        await author?.send('ブログ「'+post.title+'」は却下されました。理由：'+payload.reason).catch(()=>{});
        await adminLog('BLOG REJECTED: '+post.id+' by '+i.user.id);
        return i.editReply('本人確認が完了し、記事を却下しました。投稿者へDMで通知しました。');
      }
      if(verification.action==='admin_blog_unpublish'){
        const post=await unpublishPost({postId:payload.postId,actorId:i.user.id,reason:payload.reason});
        const author=await client.users.fetch(post.author_discord_id).catch(()=>null);
        await author?.send('ブログ「'+post.title+'」は管理者により非公開になりました。理由：'+payload.reason).catch(()=>{});
        await adminLog('BLOG UNPUBLISHED: '+post.id+' by '+i.user.id+' / '+payload.reason);
        return i.editReply('本人確認が完了し、記事を非公開にしました。');
      }
      if(verification.action==='admin_blog_republish'){
        const post=await requestRepublishPost({postId:payload.postId,actorId:i.user.id});
        await sendReview(i,post);
        const author=await client.users.fetch(post.author_discord_id).catch(()=>null);
        await author?.send('ブログ「'+post.title+'」の再公開申請が行われました。別の管理者による再承認後に公開されます。').catch(()=>{});
        await adminLog('BLOG REPUBLISH REQUESTED: '+post.id+' by '+i.user.id);
        return i.editReply('本人確認が完了し、再公開の承認申請を送信しました。');
      }
      if(verification.action==='admin_blog_edit'){
        const post=await editPostForReapproval({postId:payload.postId,actorId:i.user.id,title:payload.title,body:payload.body});
        await sendReview(i,post);
        const author=await client.users.fetch(post.author_discord_id).catch(()=>null);
        await author?.send('ブログ「'+post.title+'」が編集され、再承認待ちになりました。').catch(()=>{});
        await adminLog('BLOG EDITED FOR REAPPROVAL: '+post.id+' by '+i.user.id);
        return i.editReply('本人確認が完了し、編集内容を承認待ちにしました。');
      }
      if(verification.action==='admin_proxy_grant'){
        const target=await client.users.fetch(payload.userId);
        if(target.bot)throw new Error('Botアカウントには代理権限を付与できません。');
        const delegation=await grantRecoveryProxy({userId:target.id,grantedBy:i.user.id,hours:payload.hours,scope:payload.scope});
        await adminLog('PROXY RECOVERY GRANTED: '+delegation.id+' to '+target.id+' by '+i.user.id);
        return i.editReply('本人確認が完了し、代理権限を付与しました。\n対象：'+target.tag+'\n権限：'+payload.scope+'\n期限：'+new Date(delegation.valid_until).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})+'\nID：'+delegation.id);
      }
      if(verification.action==='admin_proxy_revoke'){
        const delegation=await revokeProxyDelegation({delegationId:payload.delegationId,actorId:i.user.id});
        await adminLog('PROXY RECOVERY REVOKED: '+delegation.id+' user '+delegation.discord_user_id+' by '+i.user.id);
        return i.editReply('本人確認が完了し、代理権限を失効しました。対象ID：'+delegation.discord_user_id);
      }
      if(verification.action==='admin_recovery_task_approve'){
        const task=await approveRecoveryTask({taskId:payload.taskId,actorId:i.user.id});
        await adminLog('RECOVERY TASK FINALLY APPROVED / REPORT CREATED: '+task.id+' by '+i.user.id);
        return i.editReply('本人確認が完了し、復旧タスクを最終承認しました。復旧報告書ID：'+task.id);
      }
      if(verification.action==='admin_incident_update'){
        const incident=await updateIncident({incidentId:payload.incidentId,actorId:i.user.id,status:payload.status,rootCause:payload.rootCause,impact:payload.impact,prevention:payload.prevention,stoppedAt:payload.stoppedAt});
        await adminLog('INCIDENT UPDATED: '+incident.id+' status '+incident.status+' by '+i.user.id);
        return i.editReply('本人確認が完了し、障害記録を更新しました。\nID：'+incident.id+'\n状態：'+incident.status);
      }
      if(verification.action==='admin_backup_run'){
        const result=await createManualBackup(i.user.id);
        await adminLog('DATABASE BACKUP COMPLETED: '+result.id+' size='+result.sizeBytes);
        return i.editReply('本人確認が完了し、暗号化バックアップを作成しました。\nID：'+result.id+'\nサイズ：'+(result.sizeBytes/1024/1024).toFixed(2)+' MB\nSHA-256：'+result.checksum);
      }
      return i.editReply('確認コードの操作内容が一致しません。操作を中断しました。');
    }
    if(i.isModalSubmit()&&i.customId.startsWith('blog:reject-reason:')){
      if(!isAdmin(i.member))return i.reply({content:'管理者専用機能です。',ephemeral:true});
      const bits=i.customId.split(':'),id=bits[2],messageId=bits[3]||null,reason=i.fields.getTextInputValue('reason').trim();
      return startAdminActionOtp(i,'blog_reject',{postId:id,reason,channelId:i.channelId,messageId});
    }
  }catch(e){
    console.error('[interaction]',e);
    if(i.isRepliable()&&i.deferred)await i.editReply({content:'処理に失敗しました。管理者へ通知しました。'}).catch(()=>{});
    else if(i.isRepliable()&&!i.replied)await i.reply({content:'処理に失敗しました。管理者へ通知しました。',ephemeral:true}).catch(()=>{});
    else if(i.isRepliable())await i.followUp({content:'処理に失敗しました。管理者へ通知しました。',ephemeral:true}).catch(()=>{});
    await adminLog('BOT ERROR: '+String(e.message||e).slice(0,1200));
  }
});
client.once(Events.ClientReady,c=>{
  runEnhancedMonitoring();
  const enhancedMonitoringTimer=setInterval(runEnhancedMonitoring,5*60*1000);
  enhancedMonitoringTimer.unref();
  console.log('Discord bot ready: '+c.user.tag);
  processApprovalDeadlines().catch(error=>console.error('[approval deadlines]',error));
  const recoveryDeadlineCheck=async()=>{
    try{
      const notices=await processRecoveryTaskDeadlines();
      for(const n of notices){
        const label=n.type==='due_soon'?'期限24時間以内':n.type==='overdue'?'期限超過':'期限超過24時間・エスカレーション';
        await adminLog('⏰ RECOVERY TASK '+label+': '+n.title+' / '+n.id+' / '+n.severity+' / due '+new Date(n.due_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})+' / assignees '+(n.assignees||[]).join(', '));
      }
    }catch(error){console.error('[recovery task deadlines]',error);await adminLog('RECOVERY TASK DEADLINE CHECK ERROR: '+String(error.message||error).slice(0,500));}
  };
  recoveryDeadlineCheck();
  const recoveryDeadlineTimer=setInterval(recoveryDeadlineCheck,15*60*1000);
  recoveryDeadlineTimer.unref();

  const approvalTimer=setInterval(()=>processApprovalDeadlines().catch(error=>console.error('[approval deadlines]',error)),5*60*1000);
  approvalTimer.unref();
  const publishScheduled=async()=>{
    try{
      const posts=await publishDueScheduledPosts(20);
      for(const post of posts){
        const author=await client.users.fetch(post.author_discord_id).catch(()=>null);
        await author?.send('ブログ「'+post.title+'」を予約日時に公開しました！').catch(()=>{});
        await adminLog('SCHEDULED BLOG PUBLISHED: '+post.id);
      }
    }catch(error){console.error('[scheduled publishing]',error);await adminLog('SCHEDULED PUBLISH ERROR: '+String(error.message||error).slice(0,500));}
  };
  publishScheduled();
  const scheduledTimer=setInterval(publishScheduled,30*1000);
  scheduledTimer.unref();
  if(config.backupEncryptionKey){
    const runDailyBackup=async()=>{
      try{
        const result=await createAutomaticBackup();
        await adminLog('AUTOMATIC DATABASE BACKUP COMPLETED: '+result.id);
        const expired=await expireOldBackups(30);
        if(expired)await adminLog('DATABASE BACKUP RETENTION: '+expired+' backup(s) expired after 30 days');
      }catch(error){
        console.error('[automatic backup]',error);
        await adminLog('AUTOMATIC DATABASE BACKUP ERROR: '+String(error.message||error).slice(0,500));
      }
    };
    const now=Date.now();
    let nextTokyoThree=Date.UTC(new Date(now).getUTCFullYear(),new Date(now).getUTCMonth(),new Date(now).getUTCDate(),18,0,0,0);
    if(nextTokyoThree<=now)nextTokyoThree+=24*60*60*1000;
    const firstDelay=nextTokyoThree-now;
    const backupTimer=setTimeout(()=>{
      runDailyBackup();
      const dailyTimer=setInterval(runDailyBackup,24*60*60*1000);
      dailyTimer.unref();
    },firstDelay);
    backupTimer.unref();
  }else{
    adminLog('AUTOMATIC DATABASE BACKUPS DISABLED: BACKUP_ENCRYPTION_KEY is not configured').catch(error=>console.error('[backup notice]',error));
  }
});
client.on(Events.Error,e=>console.error('[discord]',e));
const server=app.listen(config.port,()=>console.log('Public API listening on port '+config.port));
let shuttingDown=false;
async function shutdown(signal){
  if(shuttingDown) return;
  shuttingDown=true;
  console.log('Received '+signal+'; shutting down gracefully.');
  client.destroy();
  await new Promise(resolve=>server.close(resolve));
  await pool.end();
}
process.once('SIGTERM',()=>shutdown('SIGTERM').catch(error=>{console.error('[shutdown]',error);process.exitCode=1;}));
process.once('SIGINT',()=>shutdown('SIGINT').catch(error=>{console.error('[shutdown]',error);process.exitCode=1;}));
await client.login(config.discordToken);
