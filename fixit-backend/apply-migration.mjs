// Crea la tabla informes_servicio (nueva en fixit.sql) en la base indicada por MYSQL_PUBLIC_URL.
// Es seguro ejecutarlo más de una vez (CREATE TABLE IF NOT EXISTS).
// Uso (PowerShell, desde fixit-backend):
//   $env:MYSQL_PUBLIC_URL='mysql://root:PASSWORD@HOST:PORT/railway'
//   node apply-migration.mjs
import mysql from 'mysql2/promise';

const raw = process.env.MYSQL_PUBLIC_URL;
if (!raw) {
  console.error('Falta la variable MYSQL_PUBLIC_URL.');
  process.exit(1);
}

const u = new URL(raw);
const conn = await mysql.createConnection({
  host: u.hostname,
  port: Number(u.port || 3306),
  user: decodeURIComponent(u.username),
  password: decodeURIComponent(u.password),
  database: u.pathname.slice(1)
});

try {
  await conn.query(`CREATE TABLE IF NOT EXISTS informes_servicio (
  cita_id CHAR(36) NOT NULL PRIMARY KEY,
  diagnostico TEXT NOT NULL,
  solucion TEXT NOT NULL,
  creado_en DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_informe_cita FOREIGN KEY (cita_id) REFERENCES citas(id) ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  const [rows] = await conn.query("SHOW TABLES LIKE 'informes_servicio'");
  console.log(rows.length
    ? 'Listo: la tabla informes_servicio existe.'
    : 'No se pudo confirmar la creación de la tabla.');
} catch (err) {
  console.error('Error:', err.message);
  process.exitCode = 1;
} finally {
  await conn.end();
}
