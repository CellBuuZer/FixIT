import multer from 'multer';
import { Router } from 'express';
import { pool } from '../db.js';
import { randomUUID } from 'node:crypto';
import { authenticateToken } from '../middleware/auth.js';

const router = Router();

// Obtener horarios semanales de un técnico
router.get('/disponibilidad/:tecnicoId', async (req, res, next) => {
  try {
    const { tecnicoId } = req.params;

    const [tecnicos] = await pool.execute(
      `SELECT usuario_id
       FROM perfiles_tecnico
       WHERE usuario_id = ?`,
      [tecnicoId]
    );

    if (tecnicos.length === 0) {
      return res.status(404).json({
        ok: false,
        message: 'Técnico no encontrado o no disponible para reservas.'
      });
    }

    const [horarios] = await pool.execute(
      `SELECT dia_semana, hora_inicio, hora_fin
       FROM reglas_disponibilidad
       WHERE tecnico_id = ?
       ORDER BY dia_semana, hora_inicio`,
      [tecnicoId]
    );

    return res.json({
      ok: true,
      data: horarios
    });
  } catch (error) {
    next(error);
  }
});

// Obtener horarios semanales del técnico autenticado
router.get('/mis-disponibilidad', authenticateToken, verificarTecnicoSolicitudes, async (req, res, next) => {
  try {
    const [horarios] = await pool.execute(
      `SELECT id, dia_semana, hora_inicio, hora_fin
       FROM reglas_disponibilidad
       WHERE tecnico_id = ?
       ORDER BY dia_semana, hora_inicio`,
      [req.user.sub]
    );

    return res.json({
      ok: true,
      data: horarios
    });
  } catch (error) {
    next(error);
  }
});

// Reemplazar horarios semanales del técnico autenticado
router.put('/mis-disponibilidad', authenticateToken, verificarTecnicoSolicitudes, async (req, res, next) => {
  const reglasInput = req.body?.reglas;
  if (!Array.isArray(reglasInput)) {
    return res.status(400).json({ ok: false, message: 'Debes enviar un arreglo de reglas de disponibilidad.' });
  }

  const aMinutos = (horaStr) => {
    const match = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(String(horaStr || '').trim());
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
  };

  const normalizarHoraSql = (horaStr) => {
    const match = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(String(horaStr || '').trim());
    return match ? `${match[1]}:${match[2]}:00` : null;
  };

  const reglasValidadas = [];
  const porDia = new Map();

  for (const item of reglasInput) {
    const dia = Number(item?.dia_semana);
    if (!Number.isInteger(dia) || dia < 1 || dia > 7) {
      return res.status(400).json({ ok: false, message: 'El día de la semana debe ser un número entre 1 y 7.' });
    }

    const inicioMin = aMinutos(item?.hora_inicio);
    const finMin = aMinutos(item?.hora_fin);
    const inicioSql = normalizarHoraSql(item?.hora_inicio);
    const finSql = normalizarHoraSql(item?.hora_fin);

    if (inicioMin === null || finMin === null || !inicioSql || !finSql) {
      return res.status(400).json({ ok: false, message: 'Formato de hora inválido (usa HH:MM).' });
    }

    if (finMin <= inicioMin) {
      return res.status(400).json({ ok: false, message: 'La hora de fin debe ser mayor que la hora de inicio.' });
    }

    if (!porDia.has(dia)) porDia.set(dia, []);
    porDia.get(dia).push({ inicioMin, finMin });
    reglasValidadas.push({ dia_semana: dia, hora_inicio: inicioSql, hora_fin: finSql });
  }

  for (const [dia, rangos] of porDia.entries()) {
    rangos.sort((a, b) => a.inicioMin - b.inicioMin);
    for (let i = 1; i < rangos.length; i++) {
      if (rangos[i].inicioMin < rangos[i - 1].finMin) {
        return res.status(400).json({
          ok: false,
          message: `Hay horarios superpuestos en el día ${dia}.`
        });
      }
    }
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    await connection.execute(
      `DELETE FROM reglas_disponibilidad WHERE tecnico_id = ?`,
      [req.user.sub]
    );

    for (const regla of reglasValidadas) {
      await connection.execute(
        `INSERT INTO reglas_disponibilidad (id, tecnico_id, dia_semana, hora_inicio, hora_fin)
         VALUES (?, ?, ?, ?, ?)`,
        [randomUUID(), req.user.sub, regla.dia_semana, regla.hora_inicio, regla.hora_fin]
      );
    }

    await connection.commit();
    return res.json({
      ok: true,
      message: 'Disponibilidad horaria actualizada correctamente.',
      data: reglasValidadas
    });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    next(error);
  } finally {
    if (connection) connection.release();
  }
});

// Obtener modalidades disponibles para un técnico
router.get('/modalidades/:tecnicoId', async (req, res, next) => {
  try {
    const { tecnicoId } = req.params;

    const [modalidades] = await pool.execute(
      `SELECT
         m.id,
         m.codigo,
         m.nombre
       FROM tecnico_modalidades tm
       INNER JOIN modalidades_servicio m
         ON m.id = tm.modalidad_id
       WHERE tm.tecnico_id = ?
       ORDER BY m.nombre`,
      [tecnicoId]
    );

    return res.json({
      ok: true,
      data: modalidades
    });
  } catch (error) {
    next(error);
  }
});

// Obtener horarios libres de un técnico en una fecha específica
router.get('/horarios/:tecnicoId', async (req, res, next) => {
  try {
    const { tecnicoId } = req.params;
    const { fecha } = req.query;

    if (!fecha || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      return res.status(400).json({
        ok: false,
        message: 'Debes proporcionar una fecha válida (YYYY-MM-DD).'
      });
    }

    const [anio, mes, dia] = fecha.split('-').map(Number);
    const fechaUTC = new Date(Date.UTC(anio, mes - 1, dia));

    if (
      fechaUTC.getUTCFullYear() !== anio ||
      fechaUTC.getUTCMonth() !== mes - 1 ||
      fechaUTC.getUTCDate() !== dia
    ) {
      return res.status(400).json({
        ok: false,
        message: 'La fecha indicada no existe.'
      });
    }

    const diaSemana = fechaUTC.getUTCDay() || 7;

    const [reglas] = await pool.execute(
      `SELECT hora_inicio, hora_fin
       FROM reglas_disponibilidad
       WHERE tecnico_id = ? AND dia_semana = ?
       ORDER BY hora_inicio`,
      [tecnicoId, diaSemana]
    );

    const [excepciones] = await pool.execute(
      `SELECT hora_inicio, hora_fin, disponible
       FROM excepciones_disponibilidad
       WHERE tecnico_id = ? AND fecha = ?`,
      [tecnicoId, fecha]
    );

    const [citas] = await pool.execute(
      `SELECT inicia_en, termina_en
       FROM citas
       WHERE tecnico_id = ?
         AND inicia_en < DATE_ADD(?, INTERVAL 1 DAY)
         AND termina_en > ?
         AND estado NOT IN ('CANCELADA', 'RECHAZADA')`,
      [tecnicoId, fecha, fecha]
    );

    const minutos = (hora) => {
      const [h, m] = String(hora).split(':').map(Number);
      return h * 60 + m;
    };

    const duracion = 60;
    const horarios = [];

    for (const regla of reglas) {
      const inicio = minutos(regla.hora_inicio);
      const fin = minutos(regla.hora_fin);

      for (let minuto = inicio; minuto + duracion <= fin; minuto += 60) {
        const hora = `${String(Math.floor(minuto / 60)).padStart(2, '0')}:${String(minuto % 60).padStart(2, '0')}`;

        const inicioCandidato = `${fecha} ${hora}:00`;
        const finMinutos = minuto + duracion;
        const horaFin = `${String(Math.floor(finMinutos / 60)).padStart(2, '0')}:${String(finMinutos % 60).padStart(2, '0')}`;
        const finCandidato = `${fecha} ${horaFin}:00`;

        const aFecha = (valor) => {
          if (valor instanceof Date) {
            return valor.getTime();
          }
          return Date.parse(String(valor).replace(' ', 'T') + 'Z');
        };

        const inicioMs = aFecha(inicioCandidato);
        const finMs = aFecha(finCandidato);

        const ocupado = citas.some((cita) =>
          inicioMs < aFecha(cita.termina_en) &&
          finMs > aFecha(cita.inicia_en)
        );

        const bloqueado = excepciones.some((ex) => {
          if (Number(ex.disponible) !== 0) return false;
          if (!ex.hora_inicio || !ex.hora_fin) return true;
          return minuto < minutos(ex.hora_fin) &&
            minuto + duracion > minutos(ex.hora_inicio);
        });

        if (!ocupado && !bloqueado) {
          horarios.push(hora);
        }
      }
    }

    return res.json({
      ok: true,
      data: {
        tecnico_id: tecnicoId,
        fecha,
        duracion_minutos: duracion,
        horarios: [...new Set(horarios)].sort()
      }
    });
  } catch (error) {
    next(error);
  }
});

// Crear una nueva reserva (Cita)
router.post('/', authenticateToken, async (req, res, next) => {
  let connection;

  try {
    const {
      incidencia_id,
      tecnico_id,
      modalidad_id,
      direccion_id,
      fecha,
      hora
    } = req.body;

    const cliente_id = req.user.sub;

    const fechaValida = /^\d{4}-\d{2}-\d{2}$/.test(fecha || '');
    const horaValida = /^([01]\d|2[0-3]):[0-5]\d$/.test(hora || '');

    if (!incidencia_id || !tecnico_id || !modalidad_id || !fechaValida || !horaValida) {
      return res.status(400).json({
        ok: false,
        message: 'Los datos de la reserva están incompletos o son inválidos.'
      });
    }

    const [anio, mes, dia] = fecha.split('-').map(Number);
    const fechaUTC = new Date(Date.UTC(anio, mes - 1, dia));

    if (
      fechaUTC.getUTCFullYear() !== anio ||
      fechaUTC.getUTCMonth() !== mes - 1 ||
      fechaUTC.getUTCDate() !== dia
    ) {
      return res.status(400).json({
        ok: false,
        message: 'La fecha indicada no existe.'
      });
    }

    const diaSemana = fechaUTC.getUTCDay() || 7;
    const [h, m] = hora.split(':').map(Number);
    const inicioMinutos = h * 60 + m;
    const finMinutos = inicioMinutos + 60;

    const formatoHora = (total) =>
      `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}:00`;

    const inicia_en = `${fecha} ${formatoHora(inicioMinutos)}`;
    const termina_en = `${fecha} ${formatoHora(finMinutos)}`;

    const ahoraPeru = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'America/Lima',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).format(new Date()).replace(',', '');

    if (inicia_en.slice(0, 16) <= ahoraPeru.slice(0, 16)) {
      return res.status(400).json({
        ok: false,
        message: 'Debes seleccionar una fecha y hora futura.'
      });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [tecnicos] = await connection.execute(
      `SELECT p.usuario_id, p.tarifa_hora_min, p.tarifa_hora_max
       FROM perfiles_tecnico p
       WHERE p.usuario_id = ?
       FOR UPDATE`,
      [tecnico_id]
    );

    if (!tecnicos.length) {
      await connection.rollback();
      return res.status(404).json({
        ok: false,
        message: 'El técnico no está disponible para reservas.'
      });
    }

    const [incidencias] = await connection.execute(
      `SELECT id
       FROM incidencias
       WHERE id = ? AND cliente_id = ?`,
      [incidencia_id, cliente_id]
    );

    if (!incidencias.length) {
      await connection.rollback();
      return res.status(403).json({
        ok: false,
        message: 'La incidencia no pertenece al cliente.'
      });
    }

    const [modalidades] = await connection.execute(
      `SELECT m.codigo
       FROM tecnico_modalidades tm
       INNER JOIN modalidades_servicio m
         ON m.id = tm.modalidad_id
       WHERE tm.tecnico_id = ? AND tm.modalidad_id = ?`,
      [tecnico_id, modalidad_id]
    );

    if (!modalidades.length) {
      await connection.rollback();
      return res.status(400).json({
        ok: false,
        message: 'El técnico no ofrece esa modalidad.'
      });
    }

    let direccionFinal = null;

    if (modalidades[0].codigo === 'DOMICILIO') {
      if (!direccion_id) {
        await connection.rollback();
        return res.status(400).json({
          ok: false,
          message: 'Debes seleccionar una dirección.'
        });
      }

      const [direcciones] = await connection.execute(
        `SELECT id FROM direcciones
         WHERE id = ? AND usuario_id = ?`,
        [direccion_id, cliente_id]
      );

      if (!direcciones.length) {
        await connection.rollback();
        return res.status(400).json({
          ok: false,
          message: 'La dirección no pertenece al cliente.'
        });
      }

      direccionFinal = direccion_id;
    }

    const [reglas] = await connection.execute(
      `SELECT hora_inicio, hora_fin
       FROM reglas_disponibilidad
       WHERE tecnico_id = ? AND dia_semana = ?`,
      [tecnico_id, diaSemana]
    );

    const aMinutos = (valor) => {
      const [horas, minutos] = String(valor).split(':').map(Number);
      return horas * 60 + minutos;
    };

    const dentroHorario = reglas.some((regla) =>
      inicioMinutos >= aMinutos(regla.hora_inicio) &&
      finMinutos <= aMinutos(regla.hora_fin)
    );

    if (!dentroHorario) {
      await connection.rollback();
      return res.status(409).json({
        ok: false,
        message: 'El horario está fuera de la disponibilidad del técnico.'
      });
    }

    const [excepciones] = await connection.execute(
      `SELECT hora_inicio, hora_fin
       FROM excepciones_disponibilidad
       WHERE tecnico_id = ?
         AND fecha = ?
         AND disponible = 0`,
      [tecnico_id, fecha]
    );

    const bloqueado = excepciones.some((ex) =>
      !ex.hora_inicio || !ex.hora_fin ||
      (
        inicioMinutos < aMinutos(ex.hora_fin) &&
        finMinutos > aMinutos(ex.hora_inicio)
      )
    );

    if (bloqueado) {
      await connection.rollback();
      return res.status(409).json({
        ok: false,
        message: 'El técnico no está disponible en ese horario.'
      });
    }

    const [ocupadas] = await connection.execute(
      `SELECT id FROM citas
       WHERE tecnico_id = ?
         AND inicia_en < ?
         AND termina_en > ?
         AND estado NOT IN ('CANCELADA', 'RECHAZADA')
       LIMIT 1`,
      [tecnico_id, termina_en, inicia_en]
    );

    if (ocupadas.length) {
      await connection.rollback();
      return res.status(409).json({
        ok: false,
        message: 'Ese horario ya fue reservado.'
      });
    }

    const precioMin = tecnicos[0].tarifa_hora_min;
    const precioMax = tecnicos[0].tarifa_hora_max;

    if (
      precioMin == null ||
      precioMax == null ||
      Number(precioMin) < 0 ||
      Number(precioMax) < Number(precioMin)
    ) {
      await connection.rollback();
      return res.status(400).json({
        ok: false,
        message: 'El técnico no tiene tarifas válidas configuradas.'
      });
    }

    const id = randomUUID();

    await connection.execute(
      `INSERT INTO citas (
         id, incidencia_id, cliente_id, tecnico_id,
         modalidad_id, direccion_id, inicia_en, termina_en,
         estado, precio_est_min, precio_est_max
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, incidencia_id, cliente_id, tecnico_id,
        modalidad_id, direccionFinal, inicia_en, termina_en,
        'PENDIENTE', precioMin, precioMax
      ]
    );

    await connection.execute(
      `INSERT INTO historial_estado_cita (
         id, cita_id, estado_anterior, estado_nuevo,
         cambiado_por, cambiado_en
       ) VALUES (?, ?, NULL, 'PENDIENTE', ?, NOW(3))`,
      [randomUUID(), id, cliente_id]
    );

    await connection.commit();

    return res.status(201).json({
      ok: true,
      message: 'Reserva registrada correctamente.',
      data: {
        id,
        incidencia_id,
        tecnico_id,
        modalidad_id,
        inicia_en,
        termina_en,
        estado: 'PENDIENTE',
        precio_est_min: precioMin,
        precio_est_max: precioMax
      }
    });

  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error('Error al revertir reserva:', rollbackError);
      }
    }
    next(error);
  } finally {
    if (connection) connection.release();
  }
});

// Obtener las reservas del cliente autenticado
router.get('/mis-reservas', authenticateToken, async (req, res, next) => {
  try {
    const clienteId = req.user.sub;

    const [reservas] = await pool.execute(
      `SELECT
         c.id,
         r.calificacion,
         c.incidencia_id,
         i.descripcion AS incidencia_descripcion,
         c.tecnico_id,
         u.nombre_completo AS tecnico_nombre,
         m.nombre AS modalidad,
         m.codigo AS modalidad_codigo,
         c.inicia_en,
         c.termina_en,
         c.estado,
         c.precio_est_min,
         c.precio_est_max,
         c.precio_acordado,
         c.creado_en
       FROM citas c
       LEFT JOIN reseñas r ON r.cita_id = c.id
       INNER JOIN incidencias i
         ON i.id = c.incidencia_id
       INNER JOIN usuarios u
         ON u.id = c.tecnico_id
       INNER JOIN modalidades_servicio m
         ON m.id = c.modalidad_id
       WHERE c.cliente_id = ?
       ORDER BY c.inicia_en DESC`,
      [clienteId]
    );

    return res.json({
      ok: true,
      data: reservas
    });
  } catch (error) {
    next(error);
  }
});

async function verificarTecnicoSolicitudes(req, res, next) {
  try {
    const [rows] = await pool.execute(
      `SELECT u.id
       FROM usuarios u
       INNER JOIN perfiles_tecnico p ON p.usuario_id = u.id
       WHERE u.id = ? AND u.rol = 'TECNICO' AND u.estado = 'ACTIVO'`,
      [req.user.sub]
    );
    if (!rows.length) {
      return res.status(403).json({ ok: false, message: 'Acceso exclusivo para técnicos activos.' });
    }
    next();
  } catch (error) {
    next(error);
  }
}

// Obtener solicitudes del técnico (oculta contacto/dirección hasta que el cliente acepte la cotización)
router.get('/mis-solicitudes', authenticateToken, verificarTecnicoSolicitudes, async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT
         c.id,
         inf.diagnostico, inf.solucion, r.calificacion, r.comentario,
         c.incidencia_id,
         c.estado,
         c.precio_est_min,
         c.precio_est_max,
         c.precio_acordado,
         DATE_FORMAT(c.inicia_en, '%d/%m/%Y %H:%i') AS inicia_en,
         (c.inicia_en > UTC_TIMESTAMP() - INTERVAL 5 HOUR) AS puede_confirmar,
         u.nombre_completo AS cliente_nombre,
         CASE WHEN c.estado IN ('ACEPTADA', 'COMPLETADA') THEN u.telefono ELSE NULL END AS cliente_telefono,
         CASE WHEN c.estado IN ('ACEPTADA', 'COMPLETADA') THEN u.correo ELSE NULL END AS cliente_correo,
         CASE WHEN c.estado IN ('ACEPTADA', 'COMPLETADA') THEN d.calle ELSE NULL END AS cliente_calle,
         CASE WHEN c.estado IN ('ACEPTADA', 'COMPLETADA') THEN d.referencia ELSE NULL END AS cliente_referencia,
         m.nombre AS modalidad,
         i.descripcion AS incidencia_descripcion,
         te.nombre AS tipo_equipo,
         cp.nombre AS categoria
       FROM citas c
       LEFT JOIN informes_servicio inf ON inf.cita_id = c.id
       LEFT JOIN reseñas r ON r.cita_id = c.id
       JOIN usuarios u ON u.id = c.cliente_id
       JOIN incidencias i ON i.id = c.incidencia_id AND i.cliente_id = c.cliente_id
       LEFT JOIN tipos_equipo te ON te.id = i.tipo_equipo_id
       LEFT JOIN categorias_problema cp ON cp.id = i.categoria_id
       JOIN modalidades_servicio m ON m.id = c.modalidad_id
       LEFT JOIN direcciones d ON d.id = c.direccion_id
       WHERE c.tecnico_id = ?
       ORDER BY (c.estado IN ('PENDIENTE', 'COTIZADA')) DESC, c.inicia_en DESC`,
      [req.user.sub]
    );

    const incidenciaIds = [...new Set(rows.map((r) => r.incidencia_id).filter(Boolean))];
    const fotosPorIncidencia = new Map();

    if (incidenciaIds.length > 0) {
      const placeholders = incidenciaIds.map(() => '?').join(', ');
      const [adjuntos] = await pool.execute(
        `SELECT incidencia_id, url_archivo
         FROM adjuntos_incidencia
         WHERE incidencia_id IN (${placeholders})`,
        incidenciaIds
      );

      for (const adj of adjuntos) {
        if (!fotosPorIncidencia.has(adj.incidencia_id)) {
          fotosPorIncidencia.set(adj.incidencia_id, []);
        }
        fotosPorIncidencia.get(adj.incidencia_id).push(adj.url_archivo);
      }
    }

    const data = rows.map((row) => {
      const telefonoLimpio = row.cliente_telefono ? String(row.cliente_telefono).replace(/\D/g, '') : '';
      const whatsapp_url = telefonoLimpio
        ? `https://wa.me/${telefonoLimpio.startsWith('51') ? telefonoLimpio : `51${telefonoLimpio}`}`
        : null;

      return {
        ...row,
        fotos: fotosPorIncidencia.get(row.incidencia_id) || [],
        datos_desbloqueados: ['ACEPTADA', 'COMPLETADA'].includes(row.estado),
        whatsapp_url
      };
    });

    return res.json({ ok: true, data });
  } catch (error) {
    next(error);
  }
});

// Técnico cotiza/confirma o rechaza una solicitud pendiente
router.patch('/:id/decision', authenticateToken, verificarTecnicoSolicitudes, async (req, res, next) => {
  const decision = req.body?.estado;
  const precioCotizadoRaw = req.body?.precio_acordado;

  if (!['CONFIRMADA', 'COTIZADA', 'RECHAZADA'].includes(decision)) {
    return res.status(400).json({ ok: false, message: 'Estado inválido.' });
  }

  let precioCotizado = null;
  if (decision === 'COTIZADA' || decision === 'CONFIRMADA') {
    if (precioCotizadoRaw !== undefined && precioCotizadoRaw !== null && precioCotizadoRaw !== '') {
      const num = Number(precioCotizadoRaw);
      if (!Number.isFinite(num) || num <= 0) {
        return res.status(400).json({ ok: false, message: 'Ingresa un monto de cotización válido.' });
      }
      precioCotizado = Number(num.toFixed(2));
    }
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [rows] = await connection.execute(
      `SELECT estado, precio_est_min, (inicia_en > UTC_TIMESTAMP() - INTERVAL 5 HOUR) AS futura
       FROM citas
       WHERE id = ? AND tecnico_id = ?
       FOR UPDATE`,
      [req.params.id, req.user.sub]
    );

    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ ok: false, message: 'Solicitud no encontrada.' });
    }

    const estadoActual = rows[0].estado;
    if (estadoActual !== 'PENDIENTE' || (decision !== 'RECHAZADA' && !rows[0].futura)) {
      await connection.rollback();
      return res.status(409).json({ ok: false, message: 'La solicitud ya no puede recibir esa decisión.' });
    }

    const nuevoEstado = decision === 'CONFIRMADA' ? 'COTIZADA' : decision;
    const montoFinalPropuesto = decision === 'RECHAZADA'
      ? null
      : (precioCotizado ?? Number(rows[0].precio_est_min));

    await connection.execute(
      `UPDATE citas
       SET estado = ?, precio_acordado = ?
       WHERE id = ? AND tecnico_id = ?`,
      [nuevoEstado, montoFinalPropuesto, req.params.id, req.user.sub]
    );

    await connection.execute(
      `INSERT INTO historial_estado_cita (id, cita_id, estado_anterior, estado_nuevo, cambiado_por, cambiado_en)
       VALUES (?, ?, ?, ?, ?, NOW(3))`,
      [randomUUID(), req.params.id, estadoActual, nuevoEstado, req.user.sub]
    );

    await connection.commit();
    return res.json({
      ok: true,
      data: { id: req.params.id, estado: nuevoEstado, precio_acordado: montoFinalPropuesto }
    });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    next(error);
  } finally {
    if (connection) connection.release();
  }
});

// Maqueta: la captura se archiva en la base privada, fuera de /uploads.
const recibirYape = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024, files: 1, fields: 1, parts: 3, fieldSize: 32 }
}).single('constancia');

function leerPago(req, res, next) {
  recibirYape(req, res, err => {
    if (err) return res.status(400).json({ ok: false, message: 'Adjunta una imagen JPG o PNG de hasta 3 MB.' });
    if (String(req.body?.metodo_pago || 'YAPE').toUpperCase() !== 'YAPE') {
      if (req.file) return res.status(400).json({ ok:false, message:'La constancia corresponde solo a Yape.' });
      return next();
    }
    const data = req.file?.buffer;
    const png = data?.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      data.subarray(12,16).toString() === 'IHDR' && data.subarray(-8).toString('hex') === '49454e44ae426082';
    const jpg = data?.subarray(0,3).toString('hex') === 'ffd8ff' && data.subarray(-2).toString('hex') === 'ffd9';
    if (!png && !jpg) return res.status(400).json({ok:false, message:'Adjunta una captura válida en JPG o PNG.'});
    req.mimeYape = png ? 'image/png' : 'image/jpeg';
    next();
  });
}

router.get('/:id/constancia-yape', authenticateToken, async (req,res,next) => {
  try {
    const [[doc]] = await pool.execute(
      `SELECT y.imagen, y.mime FROM constancias_yape y JOIN citas c ON c.id=y.cita_id
       WHERE c.id=? AND c.cliente_id=?`, [req.params.id, req.user.sub]);
    if (!doc) return res.status(404).json({ok:false,message:'Constancia no disponible.'});
    res.set('Cache-Control','private, no-store').attachment(doc.mime === 'image/png' ? 'constancia.png' : 'constancia.jpg').send(doc.imagen);
  } catch (err) { next(err); }
});

// Cliente acepta la cotización y confirma pago (YAPE / PLIN / TARJETA) -> pasa a ACEPTADA
router.post('/:id/aceptar-cotizacion', authenticateToken, leerPago, async (req, res, next) => {
  const metodoPago = String(req.body?.metodo_pago || 'YAPE').toUpperCase();
  if (!['YAPE', 'PLIN', 'TARJETA'].includes(metodoPago)) {
    return res.status(400).json({ ok: false, message: 'Método de pago no válido.' });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [rows] = await connection.execute(
      `SELECT estado, precio_acordado, precio_est_min
       FROM citas
       WHERE id = ? AND cliente_id = ?
       FOR UPDATE`,
      [req.params.id, req.user.sub]
    );

    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ ok: false, message: 'Reserva no encontrada.' });
    }

    if (rows[0].estado !== 'COTIZADA') {
      await connection.rollback();
      return res.status(409).json({ ok: false, message: 'Solo puedes aceptar cotizaciones en estado COTIZADA.' });
    }

    const montoAcordado = rows[0].precio_acordado ?? rows[0].precio_est_min;

    await connection.execute(
      `UPDATE citas
       SET estado = 'ACEPTADA', precio_acordado = ?
       WHERE id = ? AND cliente_id = ?`,
      [montoAcordado, req.params.id, req.user.sub]
    );

    await connection.execute(
      `INSERT INTO historial_estado_cita (id, cita_id, estado_anterior, estado_nuevo, cambiado_por, cambiado_en)
       VALUES (?, ?, 'COTIZADA', 'ACEPTADA', ?, NOW(3))`,
      [randomUUID(), req.params.id, req.user.sub]
    );

    if (metodoPago === 'YAPE') {
      await connection.execute('INSERT INTO constancias_yape (cita_id,mime,imagen) VALUES (?,?,?)',
        [req.params.id, req.mimeYape, req.file.buffer]);
    }
    await connection.commit();
    return res.json({
      ok: true,
      data: {
        id: req.params.id,
        estado: 'ACEPTADA',
        precio_acordado: montoAcordado,
        metodo_pago: metodoPago,
        codigo_operacion: `FX-${Date.now().toString().slice(-6)}`
      }
    });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    next(error);
  } finally {
    if (connection) connection.release();
  }
});

// Cliente rechaza la cotización propuesta por el técnico -> pasa a RECHAZADA
router.post('/:id/rechazar-cotizacion', authenticateToken, async (req, res, next) => {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [rows] = await connection.execute(
      `SELECT estado
       FROM citas
       WHERE id = ? AND cliente_id = ?
       FOR UPDATE`,
      [req.params.id, req.user.sub]
    );

    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ ok: false, message: 'Reserva no encontrada.' });
    }

    if (rows[0].estado !== 'COTIZADA') {
      await connection.rollback();
      return res.status(409).json({ ok: false, message: 'Solo puedes rechazar cotizaciones en estado COTIZADA.' });
    }

    await connection.execute(
      `UPDATE citas
       SET estado = 'RECHAZADA'
       WHERE id = ? AND cliente_id = ?`,
      [req.params.id, req.user.sub]
    );

    await connection.execute(
      `INSERT INTO historial_estado_cita (id, cita_id, estado_anterior, estado_nuevo, cambiado_por, cambiado_en)
       VALUES (?, ?, 'COTIZADA', 'RECHAZADA', ?, NOW(3))`,
      [randomUUID(), req.params.id, req.user.sub]
    );

    await connection.commit();
    return res.json({
      ok: true,
      data: { id: req.params.id, estado: 'RECHAZADA' }
    });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    next(error);
  } finally {
    if (connection) connection.release();
  }
});

// Técnico marca la cita aceptada como COMPLETADA
router.post('/:id/completar', authenticateToken, verificarTecnicoSolicitudes, async (req, res, next) => {
  const { diagnostico, solucion } = req.body ?? {};
  if (![diagnostico, solucion].every(v => typeof v === 'string' && v.trim() && v.length <= 3000)) {
    return res.status(400).json({ ok: false, message: 'Completa el diagnóstico y la solución con hasta 3000 caracteres por campo.' });
  }
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [rows] = await connection.execute(
      `SELECT estado
       FROM citas
       WHERE id = ? AND tecnico_id = ?
       FOR UPDATE`,
      [req.params.id, req.user.sub]
    );

    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ ok: false, message: 'Solicitud no encontrada.' });
    }

    if (rows[0].estado !== 'ACEPTADA') {
      await connection.rollback();
      return res.status(409).json({ ok: false, message: 'Solo puedes completar citas en estado ACEPTADA.' });
    }

    await connection.execute(
      'INSERT INTO informes_servicio (cita_id, diagnostico, solucion) VALUES (?, ?, ?)',
      [req.params.id, diagnostico.trim(), solucion.trim()]
    );
    await connection.execute(
      `UPDATE citas
       SET estado = 'COMPLETADA', completada_en = NOW(3)
       WHERE id = ? AND tecnico_id = ?`,
      [req.params.id, req.user.sub]
    );

    await connection.execute(
      `INSERT INTO historial_estado_cita (id, cita_id, estado_anterior, estado_nuevo, cambiado_por, cambiado_en)
       VALUES (?, ?, 'ACEPTADA', 'COMPLETADA', ?, NOW(3))`,
      [randomUUID(), req.params.id, req.user.sub]
    );

    await connection.commit();
    return res.json({
      ok: true,
      data: { id: req.params.id, estado: 'COMPLETADA' }
    });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    next(error);
  } finally {
    if (connection) connection.release();
  }
});

router.post('/:id/calificar', authenticateToken, async (req, res, next) => {
  const { calificacion, comentario = '' } = req.body ?? {};
  if (!Number.isInteger(calificacion) || calificacion < 1 || calificacion > 5 ||
      typeof comentario !== 'string' || comentario.length > 1000) {
    return res.status(400).json({ ok: false, message: 'Elige de 1 a 5 estrellas y escribe hasta 1000 caracteres.' });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[cita]] = await connection.execute(
      `SELECT c.id, c.estado, c.tecnico_id
       FROM citas c JOIN usuarios titular ON titular.id = c.cliente_id
       WHERE c.id = ? AND c.cliente_id = ? AND c.tecnico_id <> c.cliente_id
         AND titular.estado = 'ACTIVO' FOR UPDATE`,
      [req.params.id, req.user.sub]
    );
    if (!cita || cita.estado !== 'COMPLETADA') {
      await connection.rollback();
      return res.status(cita ? 409 : 404).json({
        ok: false, message: cita ? 'El servicio aún no está completado.' : 'Reserva no encontrada.'
      });
    }

    // Serializar calificaciones de distintas citas del mismo técnico antes de calcular el promedio.
    await connection.execute('SELECT usuario_id FROM perfiles_tecnico WHERE usuario_id = ? FOR UPDATE', [cita.tecnico_id]);
    const texto = comentario.trim() || null;
    await connection.execute(
      'INSERT INTO reseñas (id, cita_id, cliente_id, tecnico_id, calificacion, comentario) VALUES (?, ?, ?, ?, ?, ?)',
      [randomUUID(), cita.id, req.user.sub, cita.tecnico_id, calificacion, texto]
    );
    const [[stats]] = await connection.execute(
      'SELECT AVG(calificacion) AS promedio, COUNT(*) AS total FROM reseñas WHERE tecnico_id = ?',
      [cita.tecnico_id]
    );
    await connection.execute(
      'UPDATE perfiles_tecnico SET calificacion_prom = ?, nro_reseñas = ? WHERE usuario_id = ?',
      [stats.promedio, stats.total, cita.tecnico_id]
    );
    await connection.commit();
    res.status(201).json({ ok: true, data: { calificacion, comentario: texto, puede_calificar: false } });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ ok: false, message: 'Ya calificaste este servicio. Actualiza la página para ver tu reseña.' });
    }
    next(error);
  } finally {
    connection?.release();
  }
});

// Obtener detalle completo de una reserva del cliente (o técnico asignado)
router.get('/:id', authenticateToken, async (req, res, next) => {
  try {
    const userId = req.user.sub;

    const [rows] = await pool.execute(
      `SELECT
         c.id,
         inf.diagnostico, inf.solucion, r.calificacion, r.comentario,
         c.incidencia_id,
         c.cliente_id,
         c.tecnico_id,
         u_tec.nombre_completo AS tecnico_nombre,
         u_tec.correo AS tecnico_correo,
         u_tec.telefono AS tecnico_telefono,
         m.nombre AS modalidad,
         m.codigo AS modalidad_codigo,
         c.inicia_en,
         c.termina_en,
         c.estado AS estado_reserva,
         EXISTS(SELECT 1 FROM constancias_yape y WHERE y.cita_id=c.id) AS tiene_constancia,
         (c.cliente_id = ? AND c.tecnico_id <> c.cliente_id AND titular.estado = 'ACTIVO') AS es_titular,
         c.precio_est_min,
         c.precio_est_max,
         c.precio_acordado,
         c.creado_en,
         i.descripcion AS incidencia_descripcion,
         te.nombre AS tipo_equipo,
         cp.nombre AS categoria
       FROM citas c
       LEFT JOIN informes_servicio inf ON inf.cita_id = c.id
       LEFT JOIN reseñas r ON r.cita_id = c.id
       INNER JOIN incidencias i ON i.id = c.incidencia_id
       LEFT JOIN tipos_equipo te ON te.id = i.tipo_equipo_id
       LEFT JOIN categorias_problema cp ON cp.id = i.categoria_id
       INNER JOIN usuarios titular ON titular.id = c.cliente_id
       INNER JOIN usuarios u_tec ON u_tec.id = c.tecnico_id
       INNER JOIN modalidades_servicio m ON m.id = c.modalidad_id
       WHERE c.id = ? AND (c.cliente_id = ? OR c.tecnico_id = ?)
       LIMIT 1`,
      [userId, req.params.id, userId, userId]
    );

    if (!rows.length) {
      return res.status(404).json({ ok: false, message: 'Reserva no encontrada.' });
    }

    const cita = rows[0];

    const [adjuntos] = await pool.execute(
      `SELECT url_archivo FROM adjuntos_incidencia WHERE incidencia_id = ?`,
      [cita.incidencia_id]
    );

    const [historial] = await pool.execute(
      `SELECT
         h.id,
         h.estado_anterior,
         h.estado_nuevo,
         h.cambiado_en,
         u.nombre_completo AS cambiado_por_nombre
       FROM historial_estado_cita h
       LEFT JOIN usuarios u ON u.id = h.cambiado_por
       WHERE h.cita_id = ?
       ORDER BY h.cambiado_en ASC`,
      [req.params.id]
    );

    const desbloqueado = ['ACEPTADA', 'COMPLETADA'].includes(cita.estado_reserva);

    return res.json({
      ok: true,
      data: {
        ...cita,
        tiene_constancia: Boolean(cita.tiene_constancia && cita.cliente_id === userId),
        puede_calificar: Boolean(cita.es_titular) &&
          cita.estado_reserva === 'COMPLETADA' && cita.calificacion == null,
        estado: cita.estado_reserva,
        tecnico_correo: desbloqueado ? cita.tecnico_correo : null,
        tecnico_telefono: desbloqueado ? cita.tecnico_telefono : null,
        datos_tecnico_desbloqueados: desbloqueado,
        fotos: adjuntos.map((a) => a.url_archivo),
        historial
      }
    });
  } catch (error) {
    next(error);
  }
});

export default router;