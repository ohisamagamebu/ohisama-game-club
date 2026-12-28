CREATE TABLE IF NOT EXISTS website_members (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9_-]{1,39}$'),
  name varchar(80) NOT NULL,
  nickname varchar(80) NOT NULL DEFAULT '',
  icon varchar(32) NOT NULL DEFAULT '☀️',
  games varchar(200) NOT NULL DEFAULT '',
  hobbies varchar(200) NOT NULL DEFAULT '',
  skills varchar(200) NOT NULL DEFAULT '',
  bio varchar(1000) NOT NULL DEFAULT '',
  x_url varchar(300) NOT NULL DEFAULT '',
  youtube_url varchar(300) NOT NULL DEFAULT '',
  links jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(links)='array'),
  display_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_by_discord_id text,
  updated_by_discord_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS website_members_active_order_idx
  ON website_members(is_active, display_order, name);

INSERT INTO website_members(id,name,nickname,icon,games,hobbies,skills,bio,x_url,youtube_url,links,display_order)
VALUES
('member01','メンバー01','あかり','☀️','VALORANT / Minecraft','配信・カフェ巡り','チームプレイ・連携','みんなとわいわい遊ぶのが大好き！気軽に声をかけてください☀️','','','[]'::jsonb,0),
('member02','メンバー02','ひなた','🎮','Apex Legends / Fortnite','音楽・映画鑑賞','サポート・作戦会議','勝ち負けよりも楽しさ重視。今日も元気にログイン中！','','','[]'::jsonb,1),
('member03','メンバー03','そら','🌻','Minecraft / スプラトゥーン','写真・お散歩','建築・探索','のんびりマイペースに活動しています。よろしくお願いします！','','','[]'::jsonb,2),
('member04','メンバー04','ゆい','⭐','Overwatch 2 / VALORANT','ゲーム実況','エイム練習中','いろんなゲームに挑戦したいタイプ。一緒に遊びましょう！','','','[]'::jsonb,3),
('member05','メンバー05','みお','🩵','スプラトゥーン / マリオカート','お菓子作り','みんなを盛り上げること','楽しい時間をみんなで共有できたらうれしいです！','','','[]'::jsonb,4),
('member06','メンバー06','りん','☀️','原神 / Minecraft','イラスト・読書','チームプレイ・連携','みんなとわいわい遊ぶのが大好き！気軽に声をかけてください☀️','','','[]'::jsonb,5),
('member07','メンバー07','なな','🎮','Apex Legends / Fortnite','スポーツ観戦','サポート・作戦会議','勝ち負けよりも楽しさ重視。今日も元気にログイン中！','','','[]'::jsonb,6),
('member08','メンバー08','かえで','🌻','Minecraft / Among Us','旅行・カメラ','建築・探索','のんびりマイペースに活動しています。よろしくお願いします！','','','[]'::jsonb,7),
('member09','メンバー09','さくら','⭐','VALORANT / Overwatch 2','音楽・ゲーム','エイム練習中','いろんなゲームに挑戦したいタイプ。一緒に遊びましょう！','','','[]'::jsonb,8),
('member10','メンバー10','はる','🩵','スプラトゥーン / Pokémon','アニメ・推し活','みんなを盛り上げること','楽しい時間をみんなで共有できたらうれしいです！','','','[]'::jsonb,9),
('member11','メンバー11','みなと','☀️','VALORANT / Minecraft','配信・カフェ巡り','チームプレイ・連携','みんなとわいわい遊ぶのが大好き！気軽に声をかけてください☀️','','','[]'::jsonb,10),
('member12','メンバー12','あおい','🎮','Apex Legends / Fortnite','音楽・映画鑑賞','サポート・作戦会議','勝ち負けよりも楽しさ重視。今日も元気にログイン中！','','','[]'::jsonb,11),
('member13','メンバー13','こころ','🌻','Minecraft / スプラトゥーン','写真・お散歩','建築・探索','のんびりマイペースに活動しています。よろしくお願いします！','','','[]'::jsonb,12),
('member14','メンバー14','れん','⭐','Overwatch 2 / VALORANT','ゲーム実況','エイム練習中','いろんなゲームに挑戦したいタイプ。一緒に遊びましょう！','','','[]'::jsonb,13),
('member15','メンバー15','ましろ','🩵','スプラトゥーン / マリオカート','お菓子作り','みんなを盛り上げること','楽しい時間をみんなで共有できたらうれしいです！','','','[]'::jsonb,14),
('member16','メンバー16','いちか','☀️','原神 / Minecraft','イラスト・読書','チームプレイ・連携','みんなとわいわい遊ぶのが大好き！気軽に声をかけてください☀️','','','[]'::jsonb,15),
('member17','メンバー17','つむぎ','🎮','Apex Legends / Fortnite','スポーツ観戦','サポート・作戦会議','勝ち負けよりも楽しさ重視。今日も元気にログイン中！','','','[]'::jsonb,16),
('member18','メンバー18','ゆず','🌻','Minecraft / Among Us','旅行・カメラ','建築・探索','のんびりマイペースに活動しています。よろしくお願いします！','','','[]'::jsonb,17),
('member19','メンバー19','りお','⭐','VALORANT / Overwatch 2','音楽・ゲーム','エイム練習中','いろんなゲームに挑戦したいタイプ。一緒に遊びましょう！','','','[]'::jsonb,18),
('member20','メンバー20','こはる','🩵','スプラトゥーン / Pokémon','アニメ・推し活','みんなを盛り上げること','楽しい時間をみんなで共有できたらうれしいです！','','','[]'::jsonb,19)
ON CONFLICT(id) DO NOTHING;
