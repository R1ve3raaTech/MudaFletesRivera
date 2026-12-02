-- ============================================================
--  FOTOS DE LA MUDANZA — MudaFletesRivera
--  Pegar y ejecutar en:  Supabase → SQL Editor → New query
--
--  ORDEN: este archivo va DE ÚLTIMO, después de seguridad-rls.sql,
--  seguridad-storage.sql y seguridad-antispam.sql. Esos tres se pisan entre
--  sí a propósito (antispam borra políticas que rls creó), así que correrlos
--  fuera de orden deja el blindaje a medias.
--
--  Objetivo: que el cotizador pueda recibir fotos opcionales de lo que el
--  cliente va a mover, sin aflojar nada de lo ya cerrado.
-- ============================================================


-- ────────────────────────────────────────────────────────────
-- 1) Bucket aparte para las fotos
-- ────────────────────────────────────────────────────────────
-- Se crea uno nuevo en lugar de permitir imágenes en 'cotizaciones' por dos
-- razones:
--   • 'cotizaciones' sigue aceptando SOLO application/pdf, que es lo que hace
--     que la Edge Function 'firmar-pdf' (con su regex .pdf) tenga sentido.
--   • El límite de tamaño acá puede ser mucho más bajo: las fotos se comprimen
--     en el navegador y llegan pesando entre 200 y 400 KB. 1,5 MB deja margen
--     de sobra y baja el techo de lo que alguien podría meter a la fuerza.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('cotizaciones-fotos', 'cotizaciones-fotos', false, 1572864, array['image/jpeg'])
on conflict (id) do update
set
    public = false,
    file_size_limit = 1572864,                  -- 1,5 MB máx por foto
    allowed_mime_types = array['image/jpeg'];   -- el navegador siempre reconvierte a JPEG


-- ────────────────────────────────────────────────────────────
-- 2) Políticas: NINGUNA para anon. A propósito.
-- ────────────────────────────────────────────────────────────
-- No se crea política de INSERT para 'anon', igual que después de
-- seguridad-antispam.sql. El navegador sube sin tener permiso de RLS porque
-- la Edge Function 'firmar-subida-fotos' le entrega una URL firmada con la
-- service_role: ese token vale para UNA ruta concreta y una sola vez, y solo
-- se emite después de pasar Turnstile y el límite por IP.
--
-- O sea: el candado que puso seguridad-antispam.sql sigue puesto. Si algún día
-- aparece acá una política "anon sube fotos", es un error.

drop policy if exists "anon sube fotos" on storage.objects;


-- ────────────────────────────────────────────────────────────
-- 3) Columna con las rutas de las fotos
-- ────────────────────────────────────────────────────────────
alter table public.cotizaciones
    add column if not exists fotos jsonb;

comment on column public.cotizaciones.fotos is
    'Arreglo de nombres de archivo dentro del bucket cotizaciones-fotos (máx 7). Las fotos se borran a los 20 días desde api/seguimiento.js.';


-- ────────────────────────────────────────────────────────────
-- 4) Verificación
-- ────────────────────────────────────────────────────────────
-- El bucket nuevo debe salir privado, con 1,5 MB y solo image/jpeg:
--   select id, public, file_size_limit, allowed_mime_types
--   from storage.buckets where id in ('cotizaciones', 'cotizaciones-fotos');
--
-- 'anon' no debe tener NINGUNA política sobre storage.objects:
--   select policyname, cmd, roles from pg_policies
--   where tablename = 'objects' and schemaname = 'storage';
--
-- La columna debe existir:
--   select column_name, data_type from information_schema.columns
--   where table_name = 'cotizaciones' and column_name = 'fotos';


-- ============================================================
--  RECORDATORIO — falta desplegar las Edge Functions:
--    supabase functions deploy firmar-subida-fotos
--    supabase functions deploy enviar-cotizacion
--  Hasta que eso pase, el formulario acepta fotos y las mete en el PDF,
--  pero no las guarda en el servidor.
-- ============================================================
