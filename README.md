# Sublime Gracia Salón

Agenda y stock para un salón de belleza. Las clientas reservan desde el celular y la responsable ve las reservas en la misma agenda donde anota las que llegan por teléfono, WhatsApp o en persona.

En el celular, el panel tiene una barra inferior con **Agenda**, **Clientas**, **Stock**, **Servicios** y **Caja**. La agenda abre en el día actual. Desde ahí podés cambiar la fecha, publicar horarios y anotar un turno.

## Probar en esta computadora

Ejecutá estos comandos desde esta carpeta con Node.js 24.18.0.

```powershell
npm ci
npm run build
npm run demo
```

Abrí [Reserva de turnos](http://127.0.0.1:4173/) o [Panel del salón](http://127.0.0.1:4173/panel). La clave del panel de demostración es `sublime-demo`. La demostración se abre en esta computadora con el catálogo del salón, turnos e inventario ficticios. Los datos de prueba se regeneran al reiniciarla.

## Usarlo con datos del salón

Copiá `.env.example` a `.env` y completá `ADMIN_PASSWORD` con una clave propia de al menos 12 caracteres. Una vez construido el frontend, ejecutá `npm start`. La primera ejecución crea la base en `data/salon.sqlite` e incorpora los servicios de los flyers. Para desarrollo con recarga, usá `npm run dev`.

- **Servicios.** Cada opción dura una hora. Desde el panel podés crear un servicio y editar su nombre y su precio en pesos argentinos. La reserva conserva la suma de los precios vigentes al reservar. Si algún servicio todavía no tenía precio, ingresá el total al cobrar. Los turnos anteriores a esta versión conservan su historial y quedan sin precio de referencia.
- **Agenda.** Elegí una fecha, tocá **Publicar horarios** e indicá el rango de atención. De 09:00 a 18:00 se publican los inicios de 09:00 a 17:00. Para anotar una reserva, elegí un horario disponible y marcá todos los tratamientos. Al cancelar, se liberan las horas futuras de esa reserva. El panel conserva los turnos atendidos, cancelados y las ausencias.
- **Clientas.** Podés crear una ficha, editar el nombre o el teléfono y consultar sus visitas. Cada reserva guarda los datos con los que se tomó el turno. Si actualizás la ficha, las visitas siguen asociadas a la misma clienta.
- **Stock.** Cargá la cantidad actual, unidad y mínimo de cada producto. El indicador muestra **Agotado** para cero y **Reponer** cuando la cantidad llega al mínimo. Actualizá unidades con los botones o desde la edición del producto.
- **Caja.** Al marcar un turno como atendido, tocá **Cobrar** en la agenda o buscalo en los pendientes de Caja. Confirmá el importe efectivamente cobrado. **Registrar gasto** permite cargar un egreso con su concepto. El resultado de cada día es la suma cobrada menos los gastos registrados, con fecha de Buenos Aires. Si hubo un error, **Anular** registra la contrapartida hoy y conserva el movimiento original.

En **Servicios**, **Stock** y **Clientas**, la acción **Eliminar** da de baja el registro. Desde la lista de eliminados podés reactivarlo con sus datos, cantidades e historial. Una nueva reserva con el teléfono de una ficha eliminada conserva el vínculo y la ficha permanece en ese estado hasta que la reactives.

Los horarios se interpretan en la zona de Buenos Aires. Corte y lifting a las 09:00 duran dos horas y bloquean los inicios de las 09:00, 10:00 y 11:00. El siguiente turno puede empezar a las 12:00 si está publicado. Una combinación necesita horas de atención consecutivas. Si un turno termina justo al cierre, puede reservarse siempre que sus horas de atención estén publicadas y el horario de cierre esté libre de otras reservas.

## Mantenimiento

React con TypeScript en `src/`, una API Express con TypeScript en `server/` y un archivo SQLite local. La agenda y el inventario usan la misma base. El servidor vuelve a comprobar todas las horas y guarda la reserva en una transacción. `npm test` verifica la hora final inclusiva, la cancelación, la disponibilidad con pausas y los intentos simultáneos.

El alcance es un solo salón con una agenda y una responsable. Node.js permite compartir TypeScript entre las dos pantallas y la API. SQLite evita operar un segundo servicio y alcanza para un proceso del servidor con un volumen persistente. Mantener esta configuración de una sola instancia mientras se use esa base. La evolución del esquema se aplica en orden desde el servidor según la versión registrada en SQLite.

Al actualizar una base anterior, se conservan los turnos, sus horarios originales y el historial. La disponibilidad publicada se convierte en horas completas dentro de los rangos anteriores. Si una franja anterior ocupa sólo parte de una hora, la responsable puede completar ese horario desde el panel.

La entrega corre localmente. Para compartir las reservas con clientas, ejecutar el servidor en hosting con disco persistente y acceso HTTPS, configurar `SECURE_COOKIES=true` y verificar el flujo con dos dispositivos. `GET /api/health` permite comprobar que el servicio responde. Los registros de clientas quedan en el panel autenticado.

Para respaldar una instalación en funcionamiento, creá una copia consistente con `VACUUM INTO` de SQLite. Este ejemplo usa la ruta por defecto y un nombre de destino nuevo.

```powershell
node --input-type=module -e "import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync('data/salon.sqlite'); db.prepare('VACUUM INTO ?').run('data/salon-respaldo.sqlite'); db.close()"
```

Para verificar la copia, arrancá una instancia local con esa copia en `DATABASE_PATH`, en otro puerto, y comprobá que se vean la agenda y los productos. La creación y restauración se verificaron en local con datos ficticios.
## Publicar desde una PC con Windows

La PC aloja la aplicación y su base. Configurá un túnel dedicado en Cloudflare con una ruta de aplicación publicada que apunte a `http://127.0.0.1:4187`. Instalá el conector oficial `cloudflared.exe` en el equipo. Usá la cuenta habitual de Windows para la instalación.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\deploy\windows\Instalar.ps1
```

Si Node.js 24.18.0 con npm está fuera del PATH, agregá `-NodeHome "C:\ruta\a\node"`. El instalador exporta el commit actual, instala las dependencias del archivo de bloqueo, ejecuta las pruebas y compila la aplicación. En la primera ejecución, elegí la clave del panel y pegá en la entrada oculta el comando de conexión de Windows que muestra Cloudflare. Las dos credenciales quedan cifradas para tu usuario de Windows.

La agenda queda en `%LOCALAPPDATA%\Scalaris\SublimeGracia\datos\salon.sqlite`. Para un respaldo en caliente, usá el procedimiento SQLite de la sección anterior con esa ruta. La aplicación y el túnel arrancan en segundo plano al instalar y al iniciar sesión. Para atender reservas, la PC debe permanecer encendida, con Internet y con esa sesión abierta. Podés bloquear la pantalla.

Verificá por HTTPS que `/api/health` devuelva `{"ok":true}`, abrí `/panel` y publicá los horarios de atención. La agenda nueva empieza vacía. Para desactivar el inicio automático, quitá los dos accesos «Sublime Gracia» de la carpeta Inicio de tu usuario y cerrá sesión.

Para actualizar una instalación existente, ejecutá desde el checkout de la versión que querés publicar y con el mismo usuario de Windows:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\deploy\windows\Actualizar.ps1
```

El actualizador prepara la versión mientras la agenda sigue disponible. Durante el cambio pausa el acceso, guarda un respaldo consistente en `%LOCALAPPDATA%\Scalaris\SublimeGracia\respaldos`, ensaya la migración sobre una copia y comprueba la agenda local antes de reabrir el túnel. Si informa que la recuperación requiere revisión manual, conservá el directorio de respaldo que indica el mensaje.

La identificación de los supervisores se prueba en Windows con `powershell.exe -NoProfile -File .\tests\windows\actualizador.tests.ps1`. La prueba usa accesos directos temporales y procesos aislados. Si un supervisor activo no coincide con el acceso de Inicio, el actualizador informa cuál requiere revisión antes de interrumpir la agenda.
