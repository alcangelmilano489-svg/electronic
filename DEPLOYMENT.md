# Publicar ElectroLab Virtual en Render

La aplicación utiliza PostgreSQL para conservar usuarios, módulos, contenidos, actividades, entregas, notas y sesiones después de reinicios. El despliegue no incluye cuentas de demostración.

## Antes de publicar

1. El código se publica en la rama `main` de [alcangelmilano489-svg/electronic](https://github.com/alcangelmilano489-svg/electronic), incluidas las carpetas `public/` y `test/`.
2. En Render, selecciona **New > Blueprint**, conecta ese repositorio, elige la rama `main` y aplica el Blueprint. Deja **Root Directory** vacío para usar la raíz del repositorio y la ruta del Blueprint como `render.yaml`.
3. Configura los valores solicitados por Render:
   - `TEACHER_USERNAME`: requerido al crear la primera cuenta docente; de 3 a 30 caracteres, solo letras minúsculas, números, punto, guion o guion bajo.
   - `TEACHER_PASSWORD`: requerido junto al nombre de usuario; de 12 a 72 caracteres. Usa un secreto único y privado.
4. El Blueprint crea el servicio web Node.js y PostgreSQL en el plan gratuito y enlaza `DATABASE_URL` automáticamente. También genera `SESSION_SECRET` y establece `NODE_ENV=production`. Render asigna `PORT`; no lo configures manualmente. `TEACHER_NAME` es opcional y tiene un valor predeterminado.
5. Espera a que el servicio quede **Live**. Abre la URL `onrender.com` que Render muestra (el nombre configurado es `electrolab-virtual`) y verifica que `/health` responda `{"ok":true}`. La ruta `/` muestra el inicio de sesión.

La aplicación requiere `DATABASE_URL` y, en producción, `SESSION_SECRET` de al menos 32 caracteres. En una base nueva también requiere `TEACHER_USERNAME` y `TEACHER_PASSWORD` para crear la cuenta docente inicial. No publiques estos valores ni los compartas en el repositorio o por chat. Cuando la cuenta ya existe, los despliegues siguientes conservan su contraseña almacenada.

### Configuración manual (Web Service)

Si no usas Blueprint, crea primero una base PostgreSQL gratuita en la región Oregon y copia su **Internal Database URL**. Crea luego un **Web Service** desde el repositorio y configura: rama `main`, raíz vacía, runtime Node, build command `npm ci`, start command `npm start`, plan Free y health check path `/health`. Añade `DATABASE_URL` con la URL interna, `SESSION_SECRET` aleatorio de al menos 32 caracteres, `NODE_ENV=production`, `TEACHER_USERNAME` y `TEACHER_PASSWORD`; Render proporciona `PORT`. Define `TEACHER_NAME` solo si quieres cambiar el nombre predeterminado.

El servicio web gratuito se suspende tras 15 minutos sin tráfico y puede tardar cerca de un minuto en reactivarse. La base gratuita tiene límite de 1 GB, vence 30 días después de crearla y no ofrece copias de seguridad; úsala solo para pruebas temporales, no para datos importantes.

## Después del despliegue

1. Abre la URL HTTPS del servicio y crea una cuenta de estudiante desde el registro público.
2. Inicia sesión como docente con las credenciales privadas configuradas y publica un módulo.
3. Comprueba que un estudiante puede ver el contenido, entregar una actividad y consultar únicamente su información; verifica también la calificación desde el panel docente.
4. Comparte con el docente y los estudiantes la URL pública. Cualquiera que tenga el enlace podrá crear una cuenta estudiantil; solo la cuenta docente provisionada puede administrar el curso.

Los archivos adjuntos actuales se guardan en PostgreSQL junto con su entrega, con un máximo de 5 MB por archivo. En el plan gratuito, exporta cualquier información que necesites conservar antes de que venza la base; Render no ofrece copias de seguridad para esa base gratuita. No publiques credenciales del docente ni `SESSION_SECRET`.

Los datos que existían únicamente en la memoria del servidor local no se pueden migrar; al publicar, vuelve a crear en Render los módulos y contenidos que necesites.

## Actualizaciones

Al enviar cambios al repositorio conectado, Render puede desplegarlos automáticamente. Las tablas se crean de forma idempotente al iniciar. Para conservar datos después del período gratuito, actualiza PostgreSQL antes de la fecha de vencimiento.
