import pg from 'pg';
import { config } from './config.js';
const { Pool } = pg;
export const pool = new Pool({
  connectionString:config.databaseUrl,
  ssl:config.databaseSsl ? {rejectUnauthorized:config.databaseSslRejectUnauthorized} : false,
  max:10, idleTimeoutMillis:30000, connectionTimeoutMillis:10000
});
pool.on('error', error => console.error('[database] idle client error', error));
export const query = (text, values=[]) => pool.query(text, values);
export async function healthCheck(){ await pool.query('SELECT 1'); return true; }
