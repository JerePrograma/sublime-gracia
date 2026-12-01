# Sublime Gracia

Aplicación web para un solo salón. Mantener simples los flujos de reserva, agenda, clientas y stock.

- Usar el perfil propio con `.\scalaris.ps1 start -Project .\sublime-gracia` desde la raíz de Scalaris.
- Mantener la reserva pública y el panel privado sobre la misma agenda. Verificar disponibilidad y permisos en el servidor.
- Conservar los turnos anteriores, evitar horarios superpuestos e impedir cantidades negativas de stock.
- Usar hora local de Argentina. Los tratamientos y horarios de demostración no representan la agenda real.
- Mantener las credenciales y los datos de clientas fuera del control de versiones. Verificar con una base de prueba aislada.
- Documentar la puesta en marcha, las decisiones de alcance y los resultados locales en `README.md`.
- Al cerrar cada cambio verificado, dejar su commit en `main` y actualizar `origin/main` si está configurado. Incluir sólo archivos de la tarea.
