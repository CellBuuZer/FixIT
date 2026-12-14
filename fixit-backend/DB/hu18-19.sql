-- Ejecutar una vez en la base de FixIT existente antes de actualizar la API.
CREATE TABLE IF NOT EXISTS informes_servicio (
  cita_id CHAR(36) NOT NULL PRIMARY KEY,
  diagnostico TEXT NOT NULL,
  solucion TEXT NOT NULL,
  creado_en DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_informe_cita FOREIGN KEY (cita_id) REFERENCES citas(id) ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
