-- Selecciona la base de FixIT. Se puede ejecutar más de una vez.
SET @sql_nombre = IF(EXISTS(SELECT 1 FROM information_schema.columns
 WHERE table_schema=DATABASE() AND table_name='documentos_tecnico' AND column_name='nombre'),
 'SELECT 1 AS nombre_existente',
 'ALTER TABLE documentos_tecnico ADD COLUMN nombre VARCHAR(160) NULL');
PREPARE fixit_nombre FROM @sql_nombre;
EXECUTE fixit_nombre;
DEALLOCATE PREPARE fixit_nombre;

CREATE TABLE IF NOT EXISTS constancias_yape (
  cita_id CHAR(36) NOT NULL PRIMARY KEY,
  mime VARCHAR(20) NOT NULL,
  imagen MEDIUMBLOB NOT NULL,
  creado_en DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_constancia_yape_cita FOREIGN KEY (cita_id) REFERENCES citas(id) ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
