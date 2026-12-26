# Documentos de Legal por WhatsApp Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Sin subagentes (regla de Bryce).

**Goal:** crear cronogramas y contratos por WhatsApp con borrador, correcciones y aprobación.
**Architecture:** `POST /api/legal/documentos` en Golden Legal (Bearer de la persona) arma el archivo; `documentos-legal.ts` aquí conversa, guarda el borrador en `whatsapp_team_drafts` y manda el archivo.
**Tech Stack:** Next 16, Supabase, docxtemplater, exceljs, vitest.
**Spec:** ../specs/2026-12-26-documentos-legal-whatsapp-design.md

## Global Constraints
- Sin migraciones ni dependencias nuevas. Textos en español.
- `command = { tipo: "legal", doc: "contrato"|"cronograma", listo, entrada, huella }`; vence a las 24 h.

## Review Focus
- Otro cliente con un borrador vigente: empieza de cero.
- El expediente cambia entre borrador y aprobación: no se guarda.
- Doble toque en Aprobar: guarda una vez.
- Golden Legal caído al aprobar: el borrador sigue activo y se puede reintentar.
- Botón de una versión vieja: no aprueba la vieja.

### Task 1: Golden Legal, cronograma
- [ ] `src/lib/legal/schedule-request.ts`: `buildScheduleRequest(raw) => { document, kind, operation }`, extraído de `/api/export-excel` (sus pruebas siguen pasando).
- [ ] `src/lib/documentos/cronograma.ts`: `prepararCronograma(entrada, base?) => {estado:'faltan',faltantes} | {estado:'listo',request,guardar,resumen,avisos}`. Pruebas: faltantes, lote, casa, con interés, última cuota distinta, código sugerido.

### Task 2: Golden Legal, contrato y ruta
- [ ] `src/lib/documentos/contrato.ts`: `prepararContratoChat(entrada, ex?)`. Pide Sr./Sra. y medio de cada pago como la app.
- [ ] `src/lib/documentos/entrada.ts`: `aplicarCambios(previa, cambios)`, `huella(valor)`.
- [ ] `src/app/api/legal/documentos/route.ts`: acciones `borrador`, `guardar`, `definitivo`; 401 sin Bearer, 403 sin rol, 409 si la huella cambió.

### Task 3: CRM, conversación y borrador
- [ ] `sesion.ts`: `tokenDeLaPersona(userId)`. `meta-api.ts`: `sendDocumentFile({... archivo, mime, filename, caption})`.
- [ ] `documentos-legal.ts`: herramientas `borrador_contrato`, `borrador_cronograma`, `mostrar_aprobacion`; `ejecutorDocumentos(ctx)`.

### Task 4: CRM, botones
- [ ] `equipo.ts`: envía archivo y botones `doc:si|corregir|cancelar:<id>`; `decidirDocumento`. Pruebas de cada línea de Review Focus.
