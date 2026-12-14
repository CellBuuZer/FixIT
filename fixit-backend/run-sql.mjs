// Ejecuta un archivo .sql contra la base indicada en MYSQL_PUBLIC_URL.
// Uso (PowerShell, desde fixit-backend):
//   $env:MYSQL_PUBLIC_URL='mysql://root:PASSWORD@HOST:PORT/railway'
//   node run-sql.mjs DB\importarSQL.sql
import mysql from 'mysql2/promise';
import fs from 'node:fs';
import path from 'node:path';

const raw = process.env.MYSQL_PUBLIC_URL;
const file = process.argv[2];
if (!raw || !file) {
  console.error("Uso: $env:MYSQL_PUBLIC_URL='mysql://...'; node run-sql.mjs ruta\\archivo.sql");
  process.exit(1);
}

const sql = fs.readFileSync(path.resolve(file), 'utf8');
const u = new URL(raw);
const conn = await mysql.createConnection({
  host: u.hostname,
  port: Number(u.port || 3306),
  user: decodeURIComponent(u.username),
  password: decodeURIComponent(u.password),
  database: u.pathname.slice(1),
  charset: 'utf8mb4',
  multipleStatements: true
});

try {
  console.log(`Ejecutando ${path.basename(file)} en ${u.hostname}:${u.port}/${u.pathname.slice(1)} ...`);
  await conn.query(sql);
  const [t] = await conn.query('SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE()');
  console.log(`Listo. La base tiene ${t[0].n} tablas.`);
} catch (err) {
  console.error('Error:', err.message);
  process.exitCode = 1;
} finally {
  await conn.end();
}
