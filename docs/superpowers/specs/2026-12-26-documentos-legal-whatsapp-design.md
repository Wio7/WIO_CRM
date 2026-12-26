# Documentos de Legal por WhatsApp (diseño aprobado, 2026-12-26)

**Para qué:** el equipo de Legal pide un documento por WhatsApp (texto o audio), la IA pide solo lo que
falta, manda el borrador, lo corrige las veces que haga falta y, con el botón Aprobar, sale el definitivo.
A quién se le envía después lo decide Legal.

**Esta entrega:** cronograma (Excel) y contrato (Word). Después: cartas notariales, fichas y pedidos.
**No hace:** enviar nada al cliente, cambiar cláusulas, PDF, poner vouchers en el Word (eso sigue en la app).

## Enfoques
1. **Elegido:** el asistente de WhatsApp (este repo) conversa y Golden Legal genera los archivos. Un solo juego de modelos y cálculos.
2. Copiar los modelos aquí: habría que corregir todo dos veces.
3. Que la IA escriba el contrato: podría cambiar cláusulas o montos.

## Reglas
- La IA solo llena campos. El modelo, los montos en letras y las cuotas los calcula Golden Legal.
- Todo corre con la sesión de la persona: la base decide qué puede ver y guardar.
- Solo el botón Aprobar guarda. Un "está bien" escrito vuelve a mostrar el botón.
- Se aprueba exactamente lo que se vio: si los datos cambiaron entre medio, no se guarda y se pide otro borrador.
- Los datos de un cliente nunca pasan al borrador de otro.
- El archivo se sube a WhatsApp directamente: no se crea ningún enlace público.
- Al aprobar: el cronograma se guarda como en la app; el contrato de una separación se registra como en la app.
  El contrato manual no tiene registro en la app hoy y aquí tampoco.
