import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { config } from '../config.js';
import { pool, query } from '../db.js';
import { audit } from './audit.js';

const s3 = new S3Client({
  endpoint:config.s3Endpoint,region:config.s3Region,forcePathStyle:config.s3ForcePathStyle,
  credentials:{accessKeyId:config.s3AccessKeyId,secretAccessKey:config.s3SecretAccessKey}
});
const types = {'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif'};
const maxBytes = 8*1024*1024;

async function uploadImage(file, postId, position){
  if(!types[file.contentType]) throw new Error('写真はJPEG/PNG/WebP/GIFのみ対応しています。');
  if(file.size>maxBytes) throw new Error('写真は1枚8MB以内にしてください。');
  const response=await fetch(file.url,{signal:AbortSignal.timeout(15000)});
  if(!response.ok) throw new Error('Discordから画像を取得できませんでした。');
  const body=Buffer.from(await response.arrayBuffer());
  if(body.length>maxBytes) throw new Error('画像サイズが上限を超えています。');
  const key='posts/'+postId+'/'+String(position+1).padStart(2,'0')+'-'+randomUUID()+'.'+types[file.contentType];
  await s3.send(new PutObjectCommand({Bucket:config.s3Bucket,Key:key,Body:body,ContentType:file.contentType,CacheControl:'public, max-age=31536000, immutable'}));
  const publicBase=config.s3Endpoint.replace(/\\/storage\\/v1\\/s3\\/?$/,'').replace(/\\/$/,'');
  const url=publicBase+'/storage/v1/object/public/'+config.s3Bucket+'/'+key;
  return {key,url,contentType:file.contentType,size:body.length,position};
}

export async function submitPost(input){
  const title=String(input.title||'').trim(), body=String(input.body||'').trim();
  const attachments=input.attachments||[];
  if(!title||title.length>100) throw new Error('タイトルは1〜100文字で入力してください。');
  if(!body||body.length>10000) throw new Error('本文は1〜10,000文字で入力してください。');
  if(attachments.length>10) throw new Error('写真は10枚までです。');
  const id=randomUUID(), client=await pool.connect(), images=[];
  let committed=false;
  try{
    await client.query('BEGIN');
    await client.query("INSERT INTO blog_posts (id,slug,author_discord_id,author_name,title,body_markdown,status) VALUES ($1,$1,$2,$3,$4,$5,'pending')",[id,input.actorId,input.authorName,title,body]);
    for(let i=0;i<attachments.length;i++){
      const image=await uploadImage(attachments[i],id,i); images.push(image);
      await client.query('INSERT INTO blog_images (post_id,object_key,public_url,content_type,byte_size,position) VALUES ($1,$2,$3,$4,$5,$6)',[id,image.key,image.url,image.contentType,image.size,image.position]);
    }
    await client.query('COMMIT'); committed=true;
    await audit({actorId:input.actorId,action:'blog.submit',targetType:'blog_post',targetId:id,afterState:{title,status:'pending',imageCount:images.length}});
    return {id,title,authorName:input.authorName,imageCount:images.length};
  }catch(error){
    if(!committed) await client.query('ROLLBACK').catch(()=>{});
    await Promise.allSettled(images.map(image=>s3.send(new DeleteObjectCommand({Bucket:config.s3Bucket,Key:image.key}))));
    throw error;
  }finally{client.release();}
}

export async function approvePost(postId,approverId){
  const result=await query("UPDATE blog_posts SET status='published',published_at=NOW(),updated_at=NOW(),approved_by_discord_id=$2 WHERE id=$1 AND status='pending' AND author_discord_id<>$2 RETURNING *",[postId,approverId]);
  const post=result.rows[0];
  if(!post) throw new Error('承認できません。記事が存在しない、既に処理済み、または投稿者本人による承認です。');
  await audit({actorId:approverId,action:'blog.approve',targetType:'blog_post',targetId:postId,beforeState:{status:'pending'},afterState:{status:'published'}});
  return post;
}

export async function rejectPost(postId,approverId,reason){
  const cleanReason=String(reason||'').trim();
  if(!cleanReason) throw new Error('却下理由を入力してください。');
  const result=await query("UPDATE blog_posts SET status='rejected',rejection_reason=$3,updated_at=NOW() WHERE id=$1 AND status='pending' AND author_discord_id<>$2 RETURNING *",[postId,approverId,cleanReason]);
  const post=result.rows[0];
  if(!post) throw new Error('却下できません。記事が存在しない、既に処理済み、または投稿者本人による操作です。');
  await audit({actorId:approverId,action:'blog.reject',targetType:'blog_post',targetId:postId,afterState:{status:'rejected',reason:cleanReason}});
  return post;
}
