-- Limpieza del Prototipo B (Sprint 0). Ejecutar solo si todavia existen.
drop function if exists public.sync_push(jsonb);
drop table if exists public.proto_sales;
