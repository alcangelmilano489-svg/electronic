import test from "node:test";
import assert from "node:assert/strict";
import expressSession from "express-session";
import connectPgSimple from "connect-pg-simple";
import { DataType, newDb } from "pg-mem";
import { createApp, initializeDatabase } from "../server.js";

async function createTestServer() {
  const database = newDb();
  database.public.registerFunction({
    name: "to_timestamp",
    args: [DataType.text],
    returns: DataType.timestamp,
    implementation: (seconds) => new Date(Number(seconds) * 1000)
  });
  const Pool = database.adapters.createPg().Pool;
  const pool = new Pool();
  await initializeDatabase(pool, {
    TEACHER_USERNAME: "profesor",
    TEACHER_PASSWORD: "contraseña-segura-123",
    TEACHER_NAME: "Germán Vargas"
  });
  await pool.query(`CREATE TABLE user_sessions (
    sid varchar PRIMARY KEY,
    sess text NOT NULL,
    expire timestamp NOT NULL
  )`);
  let server;
  let baseUrl;
  const start = async () => {
    const PgSessionStore = connectPgSimple(expressSession);
    const app = createApp({
      pool,
      sessionStore: new PgSessionStore({ pool, createTableIfMissing: false, tableName: "user_sessions" })
    });
    server = await new Promise((resolve) => {
      const listeningServer = app.listen(0, "127.0.0.1", () => resolve(listeningServer));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    return baseUrl;
  };
  await start();
  return {
    pool,
    get baseUrl() {
      return baseUrl;
    },
    restart: async () => {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      return start();
    },
    close: async () => {
      if (server?.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await pool.end();
    }
  };
}

async function post(baseUrl, path, body, cookie) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {})
    },
    body: JSON.stringify(body)
  });
  return response;
}

async function login(baseUrl, username, password) {
  const response = await post(baseUrl, "/api/login", { username, password });
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie").split(";")[0];
}

test("persists learning data and restricts student views to their own grades", async (t) => {
  const server = await createTestServer();
  t.after(server.close);

  const health = await fetch(`${server.baseUrl}/health`);
  assert.equal(health.status, 200);

  const homepage = await fetch(`${server.baseUrl}/`);
  assert.equal(homepage.status, 200);
  assert.match(await homepage.text(), /Aula Virtual — Electrónica/);

  const classroom = await fetch(`${server.baseUrl}/aula.html`);
  assert.equal(classroom.status, 200);
  assert.match(await classroom.text(), /Panel — ElectroLab Virtual/);

  const registered = await post(server.baseUrl, "/api/registro", {
    username: "alumna01",
    fullName: "Alumna Uno",
    password: "clave-estudiante-123"
  });
  assert.equal(registered.status, 201);
  const studentCookie = registered.headers.get("set-cookie").split(";")[0];
  await server.restart();
  const restoredSession = await fetch(`${server.baseUrl}/api/me`, { headers: { cookie: studentCookie } });
  assert.equal(restoredSession.status, 200);
  const student = await restoredSession.json();
  assert.equal(student.username, "alumna01");
  assert.equal((await post(server.baseUrl, "/api/registro", {
    username: "alumna01",
    fullName: "Alumna Duplicada",
    password: "clave-estudiante-123"
  })).status, 409);

  assert.equal((await fetch(`${server.baseUrl}/api/estudiantes`, { headers: { cookie: studentCookie } })).status, 403);
  const teacherCookie = await login(server.baseUrl, "profesor", "contraseña-segura-123");
  const moduleResponse = await post(server.baseUrl, "/api/modulos", {
    nombre: "Electrónica básica",
    creditos: 3
  }, teacherCookie);
  assert.equal(moduleResponse.status, 201);
  const module = await moduleResponse.json();

  const activityResponse = await post(server.baseUrl, "/api/actividades", {
    titulo: "Circuito en serie",
    descripcion: "Explica el procedimiento",
    moduloId: module.id,
    fechaEntrega: "2030-01-01"
  }, teacherCookie);
  assert.equal(activityResponse.status, 201);
  const activity = await activityResponse.json();

  const submissionResponse = await post(server.baseUrl, `/api/entregas/${activity.id}`, {
    respuesta: "Procedimiento entregado"
  }, studentCookie);
  assert.equal(submissionResponse.status, 201);
  const submission = await submissionResponse.json();

  assert.equal((await post(server.baseUrl, `/api/entregas/${submission.id}/nota`, { nota: 90 }, studentCookie)).status, 403);
  assert.equal((await post(server.baseUrl, `/api/entregas/${submission.id}/nota`, { nota: 101 }, teacherCookie)).status, 400);
  assert.equal((await post(server.baseUrl, `/api/entregas/${submission.id}/nota`, {
    nota: 90,
    observacion: "Buen trabajo"
  }, teacherCookie)).status, 200);

  const gradeResponse = await post(server.baseUrl, "/api/notas", {
    estudianteId: student.id,
    moduloId: module.id,
    valor: 95
  }, teacherCookie);
  assert.equal(gradeResponse.status, 201);
  const grades = await fetch(`${server.baseUrl}/api/notas`, { headers: { cookie: studentCookie } });
  const gradeData = await grades.json();
  assert.equal(gradeData.length, 1);
  assert.equal(gradeData[0].valor, 95);

  const secondStudent = await post(server.baseUrl, "/api/registro", {
    username: "alumna02",
    fullName: "Alumna Dos",
    password: "clave-estudiante-123"
  });
  assert.equal(secondStudent.status, 201);
  const secondStudentCookie = secondStudent.headers.get("set-cookie").split(";")[0];
  const otherGrades = await fetch(`${server.baseUrl}/api/notas`, { headers: { cookie: secondStudentCookie } });
  assert.deepEqual(await otherGrades.json(), []);
  const otherSubmissions = await fetch(`${server.baseUrl}/api/entregas/mis`, { headers: { cookie: secondStudentCookie } });
  assert.deepEqual(await otherSubmissions.json(), []);

  const ownSubmissions = await fetch(`${server.baseUrl}/api/entregas/mis`, { headers: { cookie: studentCookie } });
  const ownSubmissionData = await ownSubmissions.json();
  assert.equal(ownSubmissionData.length, 1);
  assert.equal(ownSubmissionData[0].nota, 90);

  const savedUser = await server.pool.query("SELECT username, role FROM app_users WHERE username = $1", ["alumna01"]);
  const savedActivity = await server.pool.query("SELECT title FROM activities WHERE id = $1", [activity.id]);
  assert.equal(savedUser.rows[0].role, "estudiante");
  assert.equal(savedActivity.rows[0].title, "Circuito en serie");
});
