# Publicar ElectroLab Virtual en Render

La aplicación utiliza PostgreSQL para conservar usuarios, módulos, contenidos, actividades, entregas, notas y sesiones después de reinicios. El despliegue no incluye cuentas de demostración.

## Antes de publicar

1. Crea un repositorio **privado y vacío** en GitHub, por ejemplo `electrolab-virtual`. El repositorio local ya está inicializado en esta carpeta y el proyecto está listo para subir. Desde PowerShell, conecta el remoto y publica la rama `main`:

   ```powershell
   Set-Location "C:\Users\Usuario\Desktop\sitema de eletronica\aula-electronica"
   git remote add origin https://github.com/TU_USUARIO/electrolab-virtual.git
   git push -u origin main
   ```

   Sustituye `TU_USUARIO` por tu usuario de GitHub. Si Git solicita autenticación, complétala en el navegador; no pongas contraseñas en el comando.
2. Desde Render, crea un **Blueprint** y conecta ese repositorio. Render leerá el archivo `render.yaml`.
3. El Blueprint solicita `TEACHER_USERNAME` y `TEACHER_PASSWORD`. El nombre debe tener entre 3 y 30 caracteres válidos; la contraseña, entre 12 y 72 caracteres. Configura esos valores como secretos privados en Render y no los compartas en el repositorio ni por chat.
4. El Blueprint está configurado con los planes gratuitos para la web y PostgreSQL. El servicio web gratuito se duerme tras 15 minutos sin tráfico y puede tardar cerca de un minuto en iniciar al recibir una visita. La base gratuita tiene un límite de 1 GB, vence 30 días después de crearla y no ofrece copias de seguridad; hay 14 días adicionales para actualizarla antes de que Render elimine los datos. Úsalo solo para una prueba temporal, no para el semestre ni para datos importantes.
5. Confirma la creación de los recursos y espera a que el despliegue indique que está listo. La ruta `/health` debe responder `{"ok":true}`.

Render genera `SESSION_SECRET` automáticamente. `DATABASE_URL` se enlaza al PostgreSQL del Blueprint. Para proteger la cuenta docente, el primer arranque crea ese usuario solo si todavía no existe; los despliegues siguientes conservan la contraseña almacenada. Guarda la contraseña docente en un gestor seguro.

## Después del despliegue

1. Abre la URL HTTPS del servicio y crea una cuenta de estudiante desde el registro público.
2. Inicia sesión como docente con las credenciales privadas configuradas y publica un módulo.
3. Comprueba que un estudiante puede ver el contenido, entregar una actividad y consultar únicamente su información; verifica también la calificación desde el panel docente.
4. Comparte con el docente y los estudiantes la URL pública. Cualquiera que tenga el enlace podrá crear una cuenta estudiantil; solo la cuenta docente provisionada puede administrar el curso.

Los archivos adjuntos actuales se guardan en PostgreSQL junto con su entrega, con un máximo de 5 MB por archivo. En el plan gratuito, exporta cualquier información que necesites conservar antes de que venza la base; Render no ofrece copias de seguridad para esa base gratuita. No publiques credenciales del docente ni `SESSION_SECRET`.

Los datos que existían únicamente en la memoria del servidor local no se pueden migrar; al publicar, vuelve a crear en Render los módulos y contenidos que necesites.

## Actualizaciones

Al enviar cambios al repositorio conectado, Render puede desplegarlos automáticamente. Las tablas se crean de forma idempotente al iniciar. Para conservar datos después del período gratuito, actualiza PostgreSQL antes de la fecha de vencimiento.
