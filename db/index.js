import 'dotenv/config';
import pg from 'pg';
const ssl = process.env.PG_SSL === '1' ? { rejectUnauthorized: process.env.PG_SSL_INSECURE !== '1' } : undefined;
const db = new pg.Pool({
 host:process.env.PG_HOST || 'localhost',port:Number(process.env.PG_PORT || 5432),
 user:process.env.PG_USER || 'citizens',password:process.env.PG_PASSWORD || '',
 database:process.env.PG_DB || 'citizens',ssl,
 max:15, connectionTimeoutMillis:10000
});
db.one=(sql,args=[])=>db.query(sql,args).then(r=>r.rows[0]||null);
db.many=(sql,args=[])=>db.query(sql,args).then(r=>r.rows);
db.run=(sql,args=[])=>db.query(sql,args);
export default db;
