import { SlashCommandBuilder } from 'discord.js';
export const commands = [
  new SlashCommandBuilder().setName('emergency-stop').setDescription('システムを緊急停止します（管理者専用）')
    .addStringOption(o=>o.setName('reason').setDescription('停止理由').setMaxLength(500).setRequired(true)),
  new SlashCommandBuilder().setName('emergency-status').setDescription('緊急停止状態を確認します'),
  new SlashCommandBuilder().setName('recovery-progress').setDescription('緊急停止中の復旧進捗を更新します')
    .addStringOption(o=>o.setName('progress').setDescription('現在の復旧状況・次の対応').setMaxLength(1000).setRequired(true)),


  new SlashCommandBuilder().setName('incident-create').setDescription('障害・インシデントを記録します（管理者専用）')
    .addStringOption(o=>o.setName('severity').setDescription('重要度').setRequired(true).addChoices({name:'重大',value:'critical'},{name:'高',value:'high'},{name:'中',value:'medium'},{name:'低',value:'low'}))
    .addStringOption(o=>o.setName('summary').setDescription('障害概要').setMaxLength(200).setRequired(true))
    .addStringOption(o=>o.setName('cause').setDescription('判明している原因').setMaxLength(2000).setRequired(true))
    .addStringOption(o=>o.setName('impact').setDescription('影響範囲').setMaxLength(2000).setRequired(true)),
  new SlashCommandBuilder().setName('incident-update').setDescription('障害記録の原因・影響・再発防止策・状態を更新します（管理者専用）')
    .addStringOption(o=>o.setName('incident-id').setDescription('障害ID').setRequired(true))
    .addStringOption(o=>o.setName('status').setDescription('状態').setRequired(true).addChoices({name:'対応中',value:'open'},{name:'監視中',value:'monitoring'},{name:'解決済み',value:'resolved'}))
    .addStringOption(o=>o.setName('cause').setDescription('根本原因').setMaxLength(2000).setRequired(true))
    .addStringOption(o=>o.setName('impact').setDescription('影響範囲').setMaxLength(2000).setRequired(true))
    .addStringOption(o=>o.setName('prevention').setDescription('再発防止策').setMaxLength(2000).setRequired(true))
    .addStringOption(o=>o.setName('stopped-at').setDescription('停止時刻（ISO 8601・例 2026-12-28T18:00:00+09:00）')),
  new SlashCommandBuilder().setName('incident-list').setDescription('障害・インシデント一覧を表示します')
    .addIntegerOption(o=>o.setName('limit').setDescription('表示件数（1〜15）').setMinValue(1).setMaxValue(15)),
  new SlashCommandBuilder().setName('recovery-report').setDescription('復旧報告書の詳細を表示します（管理者専用）')
    .addStringOption(o=>o.setName('report-id').setDescription('報告書IDまたはタスクID').setRequired(true)),
  new SlashCommandBuilder().setName('recovery-task-create').setDescription('復旧タスクを作成します（管理者専用）')
    .addStringOption(o=>o.setName('title').setDescription('タスク名').setMaxLength(120).setRequired(true))
    .addStringOption(o=>o.setName('severity').setDescription('重要度').setRequired(true).addChoices({name:'緊急（24時間）',value:'urgent'},{name:'重要（3日）',value:'important'},{name:'通常（7日）',value:'normal'},{name:'軽微（30日）',value:'minor'}))
    .addUserOption(o=>o.setName('assignee').setDescription('担当者（任意）'))
    .addStringOption(o=>o.setName('description').setDescription('作業内容').setMaxLength(2000))
    .addStringOption(o=>o.setName('incident-id').setDescription('関連する障害ID（任意）')),
  new SlashCommandBuilder().setName('recovery-task-assign').setDescription('復旧タスクの担当者を割り当てます（管理者専用）')
    .addStringOption(o=>o.setName('task-id').setDescription('タスクID').setRequired(true))
    .addUserOption(o=>o.setName('assignee').setDescription('担当者').setRequired(true)),
  new SlashCommandBuilder().setName('recovery-task-list').setDescription('復旧タスク一覧を表示します')
    .addIntegerOption(o=>o.setName('limit').setDescription('表示件数（1〜15）').setMinValue(1).setMaxValue(15)),
  new SlashCommandBuilder().setName('recovery-task-history').setDescription('復旧タスクの担当変更履歴を確認します')
    .addStringOption(o=>o.setName('task-id').setDescription('復旧タスクID').setRequired(true))
    .addIntegerOption(o=>o.setName('limit').setDescription('表示件数（1〜20）').setMinValue(1).setMaxValue(20)),
  new SlashCommandBuilder().setName('recovery-task-update').setDescription('担当タスクの進捗・状態を更新します')
    .addStringOption(o=>o.setName('task-id').setDescription('タスクID').setRequired(true))
    .addStringOption(o=>o.setName('status').setDescription('状態').setRequired(true).addChoices({name:'未着手',value:'not_started'},{name:'作業中',value:'in_progress'},{name:'保留',value:'blocked'}))
    .addStringOption(o=>o.setName('progress').setDescription('進捗メモ').setMaxLength(2000)),
  new SlashCommandBuilder().setName('recovery-task-complete').setDescription('担当タスクの完了報告を提出します')
    .addStringOption(o=>o.setName('task-id').setDescription('タスクID').setRequired(true))
    .addStringOption(o=>o.setName('report').setDescription('実施内容・結果').setMaxLength(3000).setRequired(true)),
  new SlashCommandBuilder().setName('recovery-task-test').setDescription('別担当者として復旧タスクを再テストします')
    .addStringOption(o=>o.setName('task-id').setDescription('タスクID').setRequired(true))
    .addBooleanOption(o=>o.setName('passed').setDescription('テストに合格した').setRequired(true))
    .addStringOption(o=>o.setName('result').setDescription('テスト手順・結果').setMaxLength(2000).setRequired(true)),
  new SlashCommandBuilder().setName('recovery-task-approve').setDescription('テスト合格済みタスクを最終承認し報告書を作成します')
    .addStringOption(o=>o.setName('task-id').setDescription('タスクID').setRequired(true)),

  new SlashCommandBuilder().setName('emergency-resume-request').setDescription('緊急停止の解除を申請します（別管理者の承認が必要）')
    .addStringOption(o=>o.setName('reason').setDescription('復旧理由・安全確認内容').setMaxLength(500).setRequired(true))
    .addBooleanOption(o=>o.setName('safety-confirmed').setDescription('復旧テストと安全確認が完了した').setRequired(true)),

  new SlashCommandBuilder().setName('audit-recent').setDescription('直近の操作監査ログを確認します（管理者専用）')
    .addIntegerOption(o=>o.setName('limit').setDescription('表示件数（1〜20）').setMinValue(1).setMaxValue(20)),
  new SlashCommandBuilder().setName('proxy-admin-grant').setDescription('範囲を選択して期限付き復旧代理権限を付与します')
    .addUserOption(o=>o.setName('member').setDescription('代理管理者').setRequired(true))
    .addIntegerOption(o=>o.setName('hours').setDescription('有効期間（1〜720時間）').setMinValue(1).setMaxValue(720).setRequired(true))
    .addStringOption(o=>o.setName('scope').setDescription('委任する復旧権限').setRequired(true).addChoices({name:'進捗更新のみ',value:'progress'},{name:'復旧タスク管理',value:'tasks'},{name:'両方',value:'both'})),
  new SlashCommandBuilder().setName('proxy-admin-list').setDescription('代理管理者と権限の状態を確認します'),
  new SlashCommandBuilder().setName('proxy-admin-revoke').setDescription('代理管理者の権限を即時失効させます')
    .addStringOption(o=>o.setName('delegation-id').setDescription('代理権限ID（一覧に表示）').setRequired(true)),
  new SlashCommandBuilder().setName('backup-run').setDescription('暗号化されたDBバックアップを手動作成します（管理者専用）'),
  new SlashCommandBuilder().setName('backup-list').setDescription('直近のDBバックアップ履歴を表示します（管理者専用）')
    .addIntegerOption(o=>o.setName('limit').setDescription('表示件数（1〜20）').setMinValue(1).setMaxValue(20)),
  new SlashCommandBuilder().setName('backup-verify').setDescription('バックアップのチェックサム・復号・アーカイブ構造を検証します')
    .addStringOption(o=>o.setName('backup-id').setDescription('バックアップID').setRequired(true)),
  new SlashCommandBuilder().setName('backup-restore-preview').setDescription('DBを変更せずバックアップの復旧内容を事前確認します')
    .addStringOption(o=>o.setName('backup-id').setDescription('バックアップID').setRequired(true)),
  new SlashCommandBuilder().setName('panel').setDescription('おひさまゲーム部の管理パネルを開きます'),
  new SlashCommandBuilder().setName('member-list').setDescription('公式サイトのメンバー一覧を確認します（管理者専用）')
    .addBooleanOption(o=>o.setName('include-inactive').setDescription('非公開メンバーも含める')),
  new SlashCommandBuilder().setName('member-create').setDescription('公式サイトにメンバーを追加します（管理者専用）')
    .addStringOption(o=>o.setName('name').setDescription('表示名').setMaxLength(80).setRequired(true))
    .addStringOption(o=>o.setName('nickname').setDescription('ニックネーム').setMaxLength(80))
    .addStringOption(o=>o.setName('icon').setDescription('アイコン絵文字').setMaxLength(32))
    .addStringOption(o=>o.setName('games').setDescription('好きなゲーム').setMaxLength(200))
    .addStringOption(o=>o.setName('hobbies').setDescription('趣味').setMaxLength(200))
    .addStringOption(o=>o.setName('skills').setDescription('得意なこと').setMaxLength(200))
    .addStringOption(o=>o.setName('bio').setDescription('自己紹介').setMaxLength(1000))
    .addStringOption(o=>o.setName('x-url').setDescription('XのHTTPS URL').setMaxLength(300))
    .addStringOption(o=>o.setName('youtube-url').setDescription('YouTubeのHTTPS URL').setMaxLength(300)),
  new SlashCommandBuilder().setName('member-edit').setDescription('公式サイトのメンバープロフィールを編集します（管理者専用）')
    .addStringOption(o=>o.setName('member-id').setDescription('メンバーID').setRequired(true))
    .addStringOption(o=>o.setName('name').setDescription('表示名').setMaxLength(80))
    .addStringOption(o=>o.setName('nickname').setDescription('ニックネーム').setMaxLength(80))
    .addStringOption(o=>o.setName('icon').setDescription('アイコン絵文字').setMaxLength(32))
    .addStringOption(o=>o.setName('games').setDescription('好きなゲーム').setMaxLength(200))
    .addStringOption(o=>o.setName('hobbies').setDescription('趣味').setMaxLength(200))
    .addStringOption(o=>o.setName('skills').setDescription('得意なこと').setMaxLength(200))
    .addStringOption(o=>o.setName('bio').setDescription('自己紹介').setMaxLength(1000))
    .addStringOption(o=>o.setName('x-url').setDescription('XのHTTPS URL').setMaxLength(300))
    .addStringOption(o=>o.setName('youtube-url').setDescription('YouTubeのHTTPS URL').setMaxLength(300)),
  new SlashCommandBuilder().setName('member-status').setDescription('メンバーの公開・非公開を切り替えます（管理者専用）')
    .addStringOption(o=>o.setName('member-id').setDescription('メンバーID').setRequired(true))
    .addBooleanOption(o=>o.setName('active').setDescription('公開する場合はON').setRequired(true)),
  new SlashCommandBuilder().setName('blog-image-cleanup').setDescription('未参照の古いブログ画像を確認・整理します（管理者専用）')
    .addBooleanOption(o=>o.setName('execute').setDescription('trueで削除を実行（OTP必須）。falseは確認のみ').setRequired(true)),
  new SlashCommandBuilder().setName('blog-stats').setDescription('公開ブログの閲覧数ランキングを確認します（管理者専用）')
    .addIntegerOption(o=>o.setName('limit').setDescription('表示件数（1〜20）').setMinValue(1).setMaxValue(20)),
  new SlashCommandBuilder().setName('blog-unpublish').setDescription('公開中・予約中の記事を非公開にします（管理者専用）')
    .addStringOption(o=>o.setName('post-id').setDescription('記事ID').setRequired(true))
    .addStringOption(o=>o.setName('reason').setDescription('非公開理由').setMaxLength(1000).setRequired(true)),
  new SlashCommandBuilder().setName('blog-republish').setDescription('非公開記事を再公開審査へ申請します（別管理者の承認が必要）')
    .addStringOption(o=>o.setName('post-id').setDescription('記事ID').setRequired(true)),
  new SlashCommandBuilder().setName('blog-edit').setDescription('既存記事を編集し、再承認を申請します（管理者専用）')
    .addStringOption(o=>o.setName('post-id').setDescription('記事ID（管理パネルの一覧に表示）').setRequired(true))
    .addStringOption(o=>o.setName('title').setDescription('新しいタイトル').setMaxLength(100).setRequired(true))
    .addStringOption(o=>o.setName('body1').setDescription('新しい本文1/3').setMaxLength(4000).setRequired(true))
    .addStringOption(o=>o.setName('body2').setDescription('新しい本文2/3').setMaxLength(4000))
    .addStringOption(o=>o.setName('body3').setDescription('新しい本文3/3').setMaxLength(2000)),

  new SlashCommandBuilder().setName('blog-draft').setDescription('ブログの下書きを保存します')
    .addStringOption(o=>o.setName('title').setDescription('タイトル（100文字以内）').setMaxLength(100).setRequired(true))
    .addStringOption(o=>o.setName('body1').setDescription('本文1/3（最大4,000文字）').setMaxLength(4000).setRequired(true))
    .addStringOption(o=>o.setName('body2').setDescription('本文2/3（最大4,000文字）').setMaxLength(4000))
    .addStringOption(o=>o.setName('body3').setDescription('本文3/3（最大2,000文字）').setMaxLength(2000))
    .addAttachmentOption(o=>o.setName('photo1').setDescription('写真1'))
    .addAttachmentOption(o=>o.setName('photo2').setDescription('写真2'))
    .addAttachmentOption(o=>o.setName('photo3').setDescription('写真3'))
    .addAttachmentOption(o=>o.setName('photo4').setDescription('写真4'))
    .addAttachmentOption(o=>o.setName('photo5').setDescription('写真5'))
    .addAttachmentOption(o=>o.setName('photo6').setDescription('写真6'))
    .addAttachmentOption(o=>o.setName('photo7').setDescription('写真7'))
    .addAttachmentOption(o=>o.setName('photo8').setDescription('写真8'))
    .addAttachmentOption(o=>o.setName('photo9').setDescription('写真9'))
    .addAttachmentOption(o=>o.setName('photo10').setDescription('写真10')),

  new SlashCommandBuilder().setName('blog-draft-edit').setDescription('自分の保存済み下書きの本文を編集します')
    .addStringOption(o=>o.setName('post-id').setDescription('下書きID').setRequired(true))
    .addStringOption(o=>o.setName('title').setDescription('新しいタイトル（100文字以内）').setMaxLength(100).setRequired(true))
    .addStringOption(o=>o.setName('body1').setDescription('本文1/3（最大4,000文字）').setMaxLength(4000).setRequired(true))
    .addStringOption(o=>o.setName('body2').setDescription('本文2/3（最大4,000文字）').setMaxLength(4000))
    .addStringOption(o=>o.setName('body3').setDescription('本文3/3（最大2,000文字）').setMaxLength(2000)),
  new SlashCommandBuilder().setName('blog-draft-image-add').setDescription('自分の下書きに写真を追加します')
    .addStringOption(o=>o.setName('post-id').setDescription('下書きID').setRequired(true))
    .addAttachmentOption(o=>o.setName('photo').setDescription('追加する写真').setRequired(true)),
  new SlashCommandBuilder().setName('blog-draft-image-replace').setDescription('自分の下書きの写真を差し替えます')
    .addStringOption(o=>o.setName('post-id').setDescription('下書きID').setRequired(true))
    .addIntegerOption(o=>o.setName('position').setDescription('写真番号（0〜9）').setMinValue(0).setMaxValue(9).setRequired(true))
    .addAttachmentOption(o=>o.setName('photo').setDescription('差し替える写真').setRequired(true)),
  new SlashCommandBuilder().setName('blog-draft-image-remove').setDescription('自分の下書きから写真を削除します')
    .addStringOption(o=>o.setName('post-id').setDescription('下書きID').setRequired(true))
    .addIntegerOption(o=>o.setName('position').setDescription('写真番号（0〜9、一覧順の番号）').setMinValue(0).setMaxValue(9).setRequired(true)),
  new SlashCommandBuilder().setName('blog-my-drafts').setDescription('自分のブログ下書きを一覧表示します'),
  new SlashCommandBuilder().setName('blog-submit-draft').setDescription('保存した下書きを承認申請へ送ります')
    .addStringOption(o=>o.setName('post-id').setDescription('下書きID').setRequired(true))
    .addStringOption(o=>o.setName('publish-at').setDescription('予約日時（ISO 8601・例 2027-01-10T12:00:00+09:00）')),
  new SlashCommandBuilder().setName('blog-submit').setDescription('ブログ記事を承認申請します')
    .addStringOption(o=>o.setName('title').setDescription('タイトル（100文字以内）').setMaxLength(100).setRequired(true))
    .addStringOption(o=>o.setName('body1').setDescription('本文1/3（最大4,000文字）').setMaxLength(4000).setRequired(true))
    .addStringOption(o=>o.setName('body2').setDescription('本文2/3（最大4,000文字）').setMaxLength(4000))
    .addStringOption(o=>o.setName('body3').setDescription('本文3/3（最大2,000文字）').setMaxLength(2000))
    .addBooleanOption(o=>o.setName('official').setDescription('公式ブログとして投稿（管理者専用）'))
    .addStringOption(o=>o.setName('publish-at').setDescription('予約日時（ISO 8601・例 2027-01-10T12:00:00+09:00）'))
    .addAttachmentOption(o=>o.setName('photo1').setDescription('写真1'))
    .addAttachmentOption(o=>o.setName('photo2').setDescription('写真2'))
    .addAttachmentOption(o=>o.setName('photo3').setDescription('写真3'))
    .addAttachmentOption(o=>o.setName('photo4').setDescription('写真4'))
    .addAttachmentOption(o=>o.setName('photo5').setDescription('写真5'))
    .addAttachmentOption(o=>o.setName('photo6').setDescription('写真6'))
    .addAttachmentOption(o=>o.setName('photo7').setDescription('写真7'))
    .addAttachmentOption(o=>o.setName('photo8').setDescription('写真8'))
    .addAttachmentOption(o=>o.setName('photo9').setDescription('写真9'))
    .addAttachmentOption(o=>o.setName('photo10').setDescription('写真10'))
];
