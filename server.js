import express from "express";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import bcrypt from "bcrypt";
import { Pool } from "pg";
import { rateLimit } from "express-rate-limit";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MAX_GRADE = 100;
const PgSessionStore = connectPgSimple(session);
const PUBLIC_DIR = resolve(fileURLToPath(new URL(".", import.meta.url)), "public");
const SESSION_SECRET = process.env.SESSION_SECRET || randomBytes(32).toString("hex");

export async function initializeDatabase(pool, env = process.env) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_users (
      id BIGSERIAL PRIMARY KEY,
      username VARCHAR(30) NOT NULL UNIQUE,
      full_name VARCHAR(80) NOT NULL,
      role VARCHAR(20) NOT NULL CHECK (role IN ('estudiante', 'docente')),
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS modules (
      id BIGSERIAL PRIMARY KEY,
      name VARCHAR(80) NOT NULL,
      name_key VARCHAR(80) NOT NULL UNIQUE,
      credits NUMERIC(8, 2) NOT NULL CHECK (credits > 0),
      created_by VARCHAR(80) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS contents (
      id BIGSERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      module_id BIGINT NOT NULL REFERENCES modules(id),
      url TEXT NOT NULL DEFAULT '',
      created_by VARCHAR(80) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS activities (
      id BIGSERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      module_id BIGINT NOT NULL REFERENCES modules(id),
      due_date TEXT NOT NULL DEFAULT '',
      created_by VARCHAR(80) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS submissions (
      id BIGSERIAL PRIMARY KEY,
      activity_id BIGINT NOT NULL,
      student_id BIGINT NOT NULL REFERENCES app_users(id),
      student_name VARCHAR(80) NOT NULL,
      file JSONB NOT NULL DEFAULT '""'::jsonb,
      response TEXT NOT NULL DEFAULT '',
      grade NUMERIC(5, 2),
      observation TEXT NOT NULL DEFAULT '',
      submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (activity_id, student_id)
    );
    CREATE TABLE IF NOT EXISTS grades (
      id BIGSERIAL PRIMARY KEY,
      student_id BIGINT NOT NULL REFERENCES app_users(id),
      module_id BIGINT NOT NULL REFERENCES modules(id),
      value NUMERIC(5, 2) NOT NULL CHECK (value >= 0 AND value <= 100),
      observation TEXT NOT NULL DEFAULT '',
      posted_by VARCHAR(80) NOT NULL,
      posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const username = env.TEACHER_USERNAME?.trim().toLowerCase();
  const password = env.TEACHER_PASSWORD;
  if ((username && !password) || (!username && password)) {
    throw new Error("Configura juntos TEACHER_USERNAME y TEACHER_PASSWORD para crear la cuenta docente inicial.");
  }
  if (username && (!/^[a-z0-9._-]{3,30}$/.test(username) || password.length < 12 || password.length > 72)) {
    throw new Error("TEACHER_USERNAME debe tener 3-30 caracteres y TEACHER_PASSWORD entre 12 y 72 caracteres.");
  }
  if (!username) {
    const existing = await pool.query("SELECT id FROM app_users WHERE role = 'docente' LIMIT 1");
    if (existing.rowCount === 0) {
      throw new Error("No existe una cuenta docente. Configura TEACHER_USERNAME y TEACHER_PASSWORD para crearla.");
    }
    return;
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const teacherName = typeof env.TEACHER_NAME === "string" && env.TEACHER_NAME.trim()
    ? env.TEACHER_NAME.trim().slice(0, 80)
    : "Germán Vargas";
  const created = await pool.query(
    `INSERT INTO app_users (username, full_name, role, password_hash)
     VALUES ($1, $2, 'docente', $3)
     ON CONFLICT (username) DO NOTHING
     RETURNING id`,
    [username, teacherName, passwordHash]
  );
  if (created.rowCount === 0) {
    const existing = await pool.query("SELECT role FROM app_users WHERE username = $1", [username]);
    if (existing.rows[0]?.role !== "docente") {
      throw new Error("TEACHER_USERNAME ya pertenece a una cuenta que no es docente.");
    }
  }
}

export function createApp({ pool, sessionStore } = {}) {
  if (!pool) throw new Error("createApp requiere una conexión PostgreSQL.");
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "7mb" }));
  app.use(express.urlencoded({ extended: true, limit: "7mb" }));
  app.use(session({
    store: sessionStore || new PgSessionStore({
      pool,
      createTableIfMissing: true,
      tableName: "user_sessions"
    }),
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: 1000 * 60 * 60 * 2
    }
  }));

  const asyncHandler = (handler) => (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
  const requireAuth = (req, res, next) => {
    if (!req.session.user) return res.status(401).json({ error: "No autenticado" });
    next();
  };
  const requireRole = (...roles) => (req, res, next) => {
    if (!req.session.user) return res.status(401).json({ error: "No autenticado" });
    if (!roles.includes(req.session.user.role)) return res.status(403).json({ error: "Sin permiso" });
    next();
  };
  const authRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Demasiados intentos. Espera unos minutos e inténtalo de nuevo." }
  });

  app.get("/health", (req, res) => res.json({ ok: true }));
  app.get("/", (req, res) => res.redirect("/login.html"));

  app.post("/api/login", authRateLimit, asyncHandler(async (req, res) => {
    const { username, password } = req.body || {};
    const normalizedUsername = typeof username === "string" ? username.trim().toLowerCase() : "";
    const result = await pool.query(
      "SELECT id, username, full_name AS \"fullName\", role, password_hash FROM app_users WHERE username = $1",
      [normalizedUsername]
    );
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(typeof password === "string" ? password : "", user.password_hash))) {
      return res.status(401).json({ error: "Usuario o contraseña incorrectos." });
    }
    req.session.user = { id: Number(user.id), username: user.username, fullName: user.fullName, role: user.role };
    res.json({ ok: true });
  }));

  app.post("/api/registro", authRateLimit, asyncHandler(async (req, res) => {
    const { username, fullName, password } = req.body || {};
    if (typeof username !== "string" || typeof fullName !== "string" || typeof password !== "string") {
      return res.status(400).json({ error: "Completa todos los campos." });
    }
    const normalizedUsername = username.trim().toLowerCase();
    const normalizedFullName = fullName.trim();
    if (!/^[a-z0-9._-]{3,30}$/.test(normalizedUsername)) {
      return res.status(400).json({ error: "El usuario debe tener entre 3 y 30 caracteres: letras, números, punto, guion o guion bajo." });
    }
    if (normalizedFullName.length < 2 || normalizedFullName.length > 80) {
      return res.status(400).json({ error: "Ingresa un nombre de entre 2 y 80 caracteres." });
    }
    if (password.length < 8 || password.length > 72) {
      return res.status(400).json({ error: "La contraseña debe tener entre 8 y 72 caracteres." });
    }
    try {
      const passwordHash = await bcrypt.hash(password, 10);
      const result = await pool.query(
        `INSERT INTO app_users (username, full_name, role, password_hash)
         VALUES ($1, $2, 'estudiante', $3)
         RETURNING id, username, full_name AS "fullName", role`,
        [normalizedUsername, normalizedFullName, passwordHash]
      );
      const user = result.rows[0];
      req.session.user = { id: Number(user.id), username: user.username, fullName: user.fullName, role: user.role };
      res.status(201).json({ ok: true });
    } catch (error) {
      if (error.code === "23505") return res.status(409).json({ error: "Ese nombre de usuario ya está registrado." });
      throw error;
    }
  }));

  app.get("/api/me", (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: "No autenticado" });
    res.json(req.session.user);
  });
  app.post("/api/logout", (req, res, next) => {
    req.session.destroy((error) => {
      if (error) return next(error);
      res.json({ ok: true });
    });
  });

  app.get("/api/modulos", requireAuth, asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT id, name AS nombre, credits AS creditos, created_by AS "creadoPor",
              created_at AS "creadoEn" FROM modules ORDER BY id`
    );
    res.json(result.rows.map((row) => ({ ...row, id: Number(row.id), creditos: Number(row.creditos) })));
  }));
  app.post("/api/modulos", requireRole("docente"), asyncHandler(async (req, res) => {
    const { nombre, creditos } = req.body || {};
    const nombreLimpio = typeof nombre === "string" ? nombre.trim() : "";
    const valorCreditos = Number(creditos);
    if (!nombreLimpio || nombreLimpio.length > 80 || !Number.isFinite(valorCreditos) || valorCreditos <= 0 || Math.round(valorCreditos * 100) / 100 !== valorCreditos) {
      return res.status(400).json({ error: "Ingresa un nombre y una cantidad de créditos positiva (máximo 2 decimales)." });
    }
    try {
      const result = await pool.query(
        `INSERT INTO modules (name, name_key, credits, created_by)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name AS nombre, credits AS creditos, created_by AS "creadoPor",
                   created_at AS "creadoEn"`,
        [nombreLimpio, nombreLimpio.toLowerCase(), valorCreditos, req.session.user.fullName]
      );
      const modulo = result.rows[0];
      res.status(201).json({ ...modulo, id: Number(modulo.id), creditos: Number(modulo.creditos) });
    } catch (error) {
      if (error.code === "23505") return res.status(409).json({ error: "Ya existe un módulo con ese nombre." });
      throw error;
    }
  }));

  app.get("/api/contenidos", requireAuth, asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT c.id, c.title AS titulo, c.description AS descripcion,
              m.name AS modulo, c.module_id AS "moduloId", m.credits AS creditos,
              c.url, c.created_by AS "creadoPor", c.created_at AS "creadoEn"
       FROM contents c JOIN modules m ON m.id = c.module_id ORDER BY c.id`
    );
    res.json(result.rows.map((row) => ({ ...row, id: Number(row.id), moduloId: Number(row.moduloId), creditos: Number(row.creditos) })));
  }));
  app.post("/api/contenidos", requireRole("docente"), asyncHandler(async (req, res) => {
    const { titulo, descripcion, moduloId, url } = req.body || {};
    const moduleId = Number(moduloId);
    const title = typeof titulo === "string" ? titulo.trim() : "";
    const module = await pool.query("SELECT id FROM modules WHERE id = $1", [moduleId]);
    if (!title || !module.rows[0]) return res.status(400).json({ error: "Completa el título y selecciona un módulo." });
    const normalizedUrl = typeof url === "string" ? url.trim() : "";
    if (normalizedUrl) {
      try {
        const parsedUrl = new URL(normalizedUrl);
        if (!["http:", "https:"].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) throw new Error();
      } catch {
        return res.status(400).json({ error: "El enlace debe ser una URL HTTP o HTTPS válida." });
      }
    }
    const result = await pool.query(
      `INSERT INTO contents (title, description, module_id, url, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, title AS titulo, description AS descripcion, module_id AS "moduloId",
                 url, created_by AS "creadoPor", created_at AS "creadoEn"`,
      [title, typeof descripcion === "string" ? descripcion.trim() : "", moduleId, normalizedUrl, req.session.user.fullName]
    );
    const item = result.rows[0];
    const moduleInfo = await pool.query("SELECT name, credits FROM modules WHERE id = $1", [moduleId]);
    res.status(201).json({
      ...item, id: Number(item.id), modulo: moduleInfo.rows[0].name,
      moduloId: Number(item.moduloId), creditos: Number(moduleInfo.rows[0].credits)
    });
  }));

  app.get("/api/actividades", requireAuth, asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT a.id, a.title AS titulo, a.description AS descripcion,
              m.name AS modulo, a.module_id AS "moduloId", m.credits AS creditos,
              a.due_date AS "fechaEntrega", a.created_by AS "creadoPor",
              a.created_at AS "creadoEn"
       FROM activities a JOIN modules m ON m.id = a.module_id ORDER BY a.id`
    );
    res.json(result.rows.map((row) => ({ ...row, id: Number(row.id), moduloId: Number(row.moduloId), creditos: Number(row.creditos) })));
  }));
  app.post("/api/actividades", requireRole("docente"), asyncHandler(async (req, res) => {
    const { titulo, descripcion, moduloId, fechaEntrega } = req.body || {};
    const moduleId = Number(moduloId);
    const title = typeof titulo === "string" ? titulo.trim() : "";
    const module = await pool.query("SELECT id FROM modules WHERE id = $1", [moduleId]);
    if (!title || !module.rows[0]) return res.status(400).json({ error: "Completa el título y selecciona un módulo." });
    const result = await pool.query(
      `INSERT INTO activities (title, description, module_id, due_date, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, title AS titulo, description AS descripcion, module_id AS "moduloId",
                 due_date AS "fechaEntrega", created_by AS "creadoPor", created_at AS "creadoEn"`,
      [title, typeof descripcion === "string" ? descripcion.trim() : "", moduleId,
        typeof fechaEntrega === "string" ? fechaEntrega : "", req.session.user.fullName]
    );
    const item = result.rows[0];
    const moduleInfo = await pool.query("SELECT name, credits FROM modules WHERE id = $1", [moduleId]);
    res.status(201).json({
      ...item, id: Number(item.id), modulo: moduleInfo.rows[0].name,
      moduloId: Number(item.moduloId), creditos: Number(moduleInfo.rows[0].credits)
    });
  }));

  app.post("/api/entregas/:actividadId", requireRole("estudiante"), asyncHandler(async (req, res) => {
    const actividadId = Number(req.params.actividadId);
    const activity = await pool.query("SELECT id FROM activities WHERE id = $1", [actividadId]);
    if (!activity.rows[0]) return res.status(404).json({ error: "Actividad no encontrada" });
    const { archivo, respuesta } = req.body || {};
    let archivoGuardado = "";
    if (typeof archivo === "string") {
      if (archivo.length > 2048) return res.status(400).json({ error: "El enlace o nombre del archivo es demasiado largo." });
      archivoGuardado = archivo.trim();
    } else if (archivo != null) {
      const { nombre, base64 } = archivo;
      if (typeof nombre !== "string" || typeof base64 !== "string") {
        return res.status(400).json({ error: "El archivo adjunto no es válido." });
      }
      const nombreSeguro = nombre.trim().replace(/[\\/\x00-\x1f]/g, "_");
      const contenidoValido = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64);
      const contenido = contenidoValido ? Buffer.from(base64, "base64") : null;
      if (!nombreSeguro || nombreSeguro.length > 255 || !contenido || contenido.length === 0 || contenido.length > 5 * 1024 * 1024 || contenido.toString("base64") !== base64) {
        return res.status(400).json({ error: "Adjunta un archivo válido de hasta 5 MB." });
      }
      archivoGuardado = { nombre: nombreSeguro, base64 };
    }
    const respuestaLimpia = typeof respuesta === "string" ? respuesta.trim() : "";
    if (respuestaLimpia.length > 5000) return res.status(400).json({ error: "La respuesta no puede superar los 5000 caracteres." });
    if (!archivoGuardado && !respuestaLimpia) return res.status(400).json({ error: "Adjunta un archivo o escribe una respuesta." });
    try {
      const result = await pool.query(
        `INSERT INTO submissions (activity_id, student_id, student_name, file, response)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, activity_id AS "actividadId", student_id AS "estudianteId",
                   student_name AS estudiante, file AS archivo, response AS respuesta,
                   grade AS nota, observation AS observacion, submitted_at AS "entregadoEn"`,
        [actividadId, req.session.user.id, req.session.user.fullName, JSON.stringify(archivoGuardado), respuestaLimpia]
      );
      const submission = result.rows[0];
      res.status(201).json({
        ...submission, id: Number(submission.id), actividadId: Number(submission.actividadId),
        estudianteId: Number(submission.estudianteId),
        nota: submission.nota == null ? null : Number(submission.nota)
      });
    } catch (error) {
      if (error.code === "23505") return res.status(400).json({ error: "Ya entregaste esta actividad" });
      throw error;
    }
  }));

  app.get("/api/entregas/mis", requireRole("estudiante"), asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT id, activity_id AS "actividadId", student_id AS "estudianteId",
              student_name AS estudiante, file AS archivo, response AS respuesta,
              grade AS nota, observation AS observacion, submitted_at AS "entregadoEn"
       FROM submissions WHERE student_id = $1 ORDER BY id`,
      [req.session.user.id]
    );
    res.json(result.rows.map((row) => ({
      ...row, id: Number(row.id), actividadId: Number(row.actividadId),
      estudianteId: Number(row.estudianteId), nota: row.nota == null ? null : Number(row.nota)
    })));
  }));
  app.get("/api/entregas/actividad/:actividadId", requireRole("docente"), asyncHandler(async (req, res) => {
    const actividadId = Number(req.params.actividadId);
    const activity = await pool.query("SELECT id FROM activities WHERE id = $1", [actividadId]);
    if (!activity.rows[0]) return res.status(404).json({ error: "Actividad no encontrada" });
    const result = await pool.query(
      `SELECT id, activity_id AS "actividadId", student_id AS "estudianteId",
              student_name AS estudiante, file AS archivo, response AS respuesta,
              grade AS nota, observation AS observacion, submitted_at AS "entregadoEn"
       FROM submissions WHERE activity_id = $1 ORDER BY id`,
      [actividadId]
    );
    res.json(result.rows.map((row) => ({
      ...row, id: Number(row.id), actividadId: Number(row.actividadId),
      estudianteId: Number(row.estudianteId), nota: row.nota == null ? null : Number(row.nota)
    })));
  }));
  app.post("/api/entregas/:entregaId/nota", requireRole("docente"), asyncHandler(async (req, res) => {
    const entregaId = Number(req.params.entregaId);
    const { nota, observacion } = req.body || {};
    if (nota == null || nota === "") return res.status(400).json({ error: "Ingresa una nota entre 0 y 100." });
    const valor = Number(nota);
    if (!Number.isFinite(valor) || valor < 0 || valor > MAX_GRADE) {
      return res.status(400).json({ error: "La nota debe ser un número entre 0 y 100." });
    }
    const result = await pool.query(
      `UPDATE submissions SET grade = $2, observation = $3 WHERE id = $1
       RETURNING id, activity_id AS "actividadId", student_id AS "estudianteId",
                 student_name AS estudiante, file AS archivo, response AS respuesta,
                 grade AS nota, observation AS observacion, submitted_at AS "entregadoEn"`,
      [entregaId, valor, typeof observacion === "string" ? observacion.trim() : ""]
    );
    if (!result.rows[0]) return res.status(404).json({ error: "Entrega no encontrada" });
    const submission = result.rows[0];
    res.json({
      ...submission, id: Number(submission.id), actividadId: Number(submission.actividadId),
      estudianteId: Number(submission.estudianteId), nota: Number(submission.nota)
    });
  }));

  app.get("/api/estudiantes", requireRole("docente"), asyncHandler(async (req, res) => {
    const result = await pool.query(
      `SELECT id, username, full_name AS "fullName" FROM app_users
       WHERE role = 'estudiante' ORDER BY id`
    );
    res.json(result.rows.map((row) => ({ ...row, id: Number(row.id) })));
  }));
  app.get("/api/notas", requireAuth, asyncHandler(async (req, res) => {
    const studentOnly = req.session.user.role === "estudiante";
    const result = await pool.query(
      `SELECT g.id, g.student_id AS "estudianteId", m.name AS modulo,
              g.module_id AS "moduloId", m.credits AS creditos, g.value AS valor,
              g.observation AS observacion, g.posted_by AS "puestoPor",
              g.posted_at AS "puestoEn"
       FROM grades g JOIN modules m ON m.id = g.module_id
       ${studentOnly ? "WHERE g.student_id = $1" : ""}
       ORDER BY g.id`,
      studentOnly ? [req.session.user.id] : []
    );
    res.json(result.rows.map((row) => ({
      ...row, id: Number(row.id), estudianteId: Number(row.estudianteId),
      moduloId: Number(row.moduloId), creditos: Number(row.creditos), valor: Number(row.valor)
    })));
  }));

  app.delete("/api/contenidos/:id", requireRole("docente"), asyncHandler(async (req, res) => {
    const result = await pool.query("DELETE FROM contents WHERE id = $1 RETURNING id", [Number(req.params.id)]);
    if (!result.rows[0]) return res.status(404).json({ error: "No encontrado" });
    res.json({ ok: true });
  }));
  app.delete("/api/actividades/:id", requireRole("docente"), asyncHandler(async (req, res) => {
    const result = await pool.query("DELETE FROM activities WHERE id = $1 RETURNING id", [Number(req.params.id)]);
    if (!result.rows[0]) return res.status(404).json({ error: "No encontrado" });
    res.json({ ok: true });
  }));
  app.post("/api/notas", requireRole("docente"), asyncHandler(async (req, res) => {
    const { estudianteId, moduloId, valor, observacion } = req.body || {};
    const studentId = Number(estudianteId);
    const moduleId = Number(moduloId);
    const grade = Number(valor);
    const [student, module] = await Promise.all([
      pool.query("SELECT id FROM app_users WHERE id = $1 AND role = 'estudiante'", [studentId]),
      pool.query("SELECT id, name, credits FROM modules WHERE id = $1", [moduleId])
    ]);
    if (!Number.isInteger(studentId) || !student.rows[0] || !module.rows[0]) {
      return res.status(400).json({ error: "Selecciona un estudiante y un módulo." });
    }
    if (valor == null || valor === "") return res.status(400).json({ error: "Ingresa una nota entre 0 y 100." });
    if (!Number.isFinite(grade) || grade < 0 || grade > MAX_GRADE) {
      return res.status(400).json({ error: "La nota debe ser un número entre 0 y 100." });
    }
    const result = await pool.query(
      `INSERT INTO grades (student_id, module_id, value, observation, posted_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, student_id AS "estudianteId", module_id AS "moduloId",
                 value AS valor, observation AS observacion, posted_by AS "puestoPor",
                 posted_at AS "puestoEn"`,
      [studentId, moduleId, grade, typeof observacion === "string" ? observacion.trim() : "", req.session.user.fullName]
    );
    const item = result.rows[0];
    res.status(201).json({
      ...item, id: Number(item.id), estudianteId: Number(item.estudianteId),
      moduloId: Number(item.moduloId), valor: Number(item.valor),
      modulo: module.rows[0].name, creditos: Number(module.rows[0].credits)
    });
  }));

  app.use(express.static(PUBLIC_DIR));
  app.get("/", (req, res) => res.sendFile(resolve(PUBLIC_DIR, "login.html")));
  app.use((error, req, res, next) => {
    console.error("Error en solicitud:", error);
    if (res.headersSent) return next(error);
    res.status(500).json({ error: "Ocurrió un error interno. Inténtalo de nuevo." });
  });
  return app;
}

async function startServer() {
  if (!process.env.DATABASE_URL) throw new Error("Falta configurar DATABASE_URL.");
  if (process.env.NODE_ENV === "production" && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32)) {
    throw new Error("SESSION_SECRET debe configurarse con al menos 32 caracteres en producción.");
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  await initializeDatabase(pool);
  const app = createApp({ pool });
  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, "0.0.0.0", () => {
    console.log(`ElectroLab Virtual escuchando en el puerto ${port}`);
  });
  const shutdown = () => {
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startServer().catch((error) => {
    console.error("No se pudo iniciar ElectroLab Virtual:", error);
    process.exitCode = 1;
  });
}
