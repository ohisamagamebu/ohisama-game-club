import 'dotenv/config';
const required = ['DISCORD_TOKEN','DISCORD_APPLICATION_ID','DISCORD_GUILD_ID','DATABASE_URL','ADMIN_REVIEW_CHANNEL_ID','ADMIN_LOG_CHANNEL_ID','S3_ENDPOINT','S3_PUBLIC_BASE_URL','S3_BUCKET','S3_ACCESS_KEY_ID','S3_SECRET_ACCESS_KEY','OTP_PEPPER'];
for (const key of required) if (!process.env[key]) throw new Error('Missing required environment variable: ' + key);
if (Buffer.byteLength(process.env.OTP_PEPPER || '') < 32) throw new Error('OTP_PEPPER must be at least 32 bytes.');
if (process.env.OTP_PEPPER.startsWith('REPLACE_WITH')) throw new Error('Replace the OTP_PEPPER placeholder with a random secret.');
if (process.env.BACKUP_ENCRYPTION_KEY && !/^[a-f0-9]{64}$/i.test(process.env.BACKUP_ENCRYPTION_KEY)) throw new Error('BACKUP_ENCRYPTION_KEY must be 32 bytes encoded as 64 hex characters.');
const s3PublicBaseUrl = process.env.S3_PUBLIC_BASE_URL || '';
let parsedS3PublicBaseUrl;
try { parsedS3PublicBaseUrl = new URL(s3PublicBaseUrl); } catch { throw new Error('S3_PUBLIC_BASE_URL must be a valid absolute URL.'); }
const localS3Http = parsedS3PublicBaseUrl.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(parsedS3PublicBaseUrl.hostname);
if ((parsedS3PublicBaseUrl.protocol !== 'https:' && !localS3Http) || parsedS3PublicBaseUrl.username || parsedS3PublicBaseUrl.password || parsedS3PublicBaseUrl.search || parsedS3PublicBaseUrl.hash) {
  throw new Error('S3_PUBLIC_BASE_URL must use HTTPS without credentials, query, or fragment (HTTP is allowed only for localhost tests).');
}
const s3Endpoint = process.env.S3_ENDPOINT || '';
let parsedS3Endpoint;
try { parsedS3Endpoint = new URL(s3Endpoint); } catch { throw new Error('S3_ENDPOINT must be a valid absolute URL.'); }
const localS3EndpointHttp = parsedS3Endpoint.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(parsedS3Endpoint.hostname);
if ((parsedS3Endpoint.protocol !== 'https:' && !localS3EndpointHttp) || parsedS3Endpoint.username || parsedS3Endpoint.password || parsedS3Endpoint.search || parsedS3Endpoint.hash) {
  throw new Error('S3_ENDPOINT must use HTTPS without credentials, query, or fragment (HTTP is allowed only for localhost tests).');
}
const publicSiteOrigin = process.env.PUBLIC_SITE_ORIGIN || 'https://ohisamagamebu.github.io';
let parsedPublicSiteOrigin;
try { parsedPublicSiteOrigin = new URL(publicSiteOrigin); } catch { throw new Error('PUBLIC_SITE_ORIGIN must be a valid absolute URL.'); }
const localPublicSiteHttp = parsedPublicSiteOrigin.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(parsedPublicSiteOrigin.hostname);
if ((parsedPublicSiteOrigin.protocol !== 'https:' && !localPublicSiteHttp) || parsedPublicSiteOrigin.origin !== publicSiteOrigin || parsedPublicSiteOrigin.username || parsedPublicSiteOrigin.password) {
  throw new Error('PUBLIC_SITE_ORIGIN must be an HTTPS origin without path, credentials, query, or fragment (HTTP is allowed only for localhost tests).');
}
const trustProxyHopsRaw = process.env.TRUST_PROXY_HOPS || '0';
if (!/^\d+$/.test(trustProxyHopsRaw) || Number(trustProxyHopsRaw) > 5) {
  throw new Error('TRUST_PROXY_HOPS must be an integer from 0 to 5.');
}
const trustProxyHops = Number(trustProxyHopsRaw);
const publicSiteHealthUrl = process.env.PUBLIC_SITE_HEALTH_URL || '';
if (publicSiteHealthUrl) {
  let parsed;
  try { parsed = new URL(publicSiteHealthUrl); } catch { throw new Error('PUBLIC_SITE_HEALTH_URL must be a valid HTTPS URL.'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('PUBLIC_SITE_HEALTH_URL must use HTTPS without embedded credentials.');
}
const csv = value => (value || '').split(',').map(x => x.trim()).filter(Boolean);
export const config = Object.freeze({
  discordToken:process.env.DISCORD_TOKEN, applicationId:process.env.DISCORD_APPLICATION_ID, guildId:process.env.DISCORD_GUILD_ID,
  blogAdminRoleIds:csv(process.env.BLOG_ADMIN_ROLE_IDS), serverAdminRoleIds:csv(process.env.SERVER_ADMIN_ROLE_IDS),
  reviewChannelId:process.env.ADMIN_REVIEW_CHANNEL_ID, logChannelId:process.env.ADMIN_LOG_CHANNEL_ID,
  databaseUrl:process.env.DATABASE_URL, databaseSsl:process.env.DATABASE_SSL !== 'false', databaseSslRejectUnauthorized:process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false',
  s3Endpoint, s3PublicBaseUrl, s3Region:process.env.S3_REGION || 'ap-northeast-1', s3Bucket:process.env.S3_BUCKET,
  s3AccessKeyId:process.env.S3_ACCESS_KEY_ID, s3SecretAccessKey:process.env.S3_SECRET_ACCESS_KEY,
  otpPepper:process.env.OTP_PEPPER, backupEncryptionKey:process.env.BACKUP_ENCRYPTION_KEY || '',
  s3ForcePathStyle:process.env.S3_FORCE_PATH_STYLE !== 'false', port:Number(process.env.PORT || 3000),
  publicSiteOrigin,
  publicSiteHealthUrl, trustProxyHops
});
