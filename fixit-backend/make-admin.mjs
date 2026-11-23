import mysql from 'mysql2/promise';

const raw = process.env.MYSQL_PUBLIC_URL;
const correo = (process.argv[2] || '').trim().toLowerCase();
if (!raw || !correo) {
  console.error("Uso: $env:MYSQL_PUBLIC_URL='mysql://...'; node make-admin.mjs correo@ejemplo.com");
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
  const [r] = await conn.execute(
    "UPDATE usuarios SET rol = 'ADMIN' WHERE correo = ? AND estado = 'ACTIVO'",
    [correo]
  );
  console.log(r.affectedRows
    ? `Listo: ${correo} ahora es ADMIN. Cierra sesión y vuelve a entrar.`
    : 'No se encontró un usuario activo con ese correo. Regístrate primero en la web.');
} catch (err) {
  console.error('Error:', err.message);
  process.exitCode = 1;
} finally {
  await conn.end();
}