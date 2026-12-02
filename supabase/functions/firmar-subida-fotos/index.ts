// Edge Function: firmar-subida-fotos
// ---------------------------------------------------------------------------
// Entrega URLs firmadas para que el navegador suba las fotos de la mudanza
// DIRECTO al bucket privado 'cotizaciones-fotos', sin que los bytes pasen por
// acá.
//
// Esto NO reabre la subida anónima que cerró docs/seguridad-antispam.sql: el
// rol 'anon' sigue sin ninguna política de INSERT en storage.objects. Lo que
// autoriza la subida es un token firmado con la service_role, atado a una ruta
// concreta y de un solo uso, que solo se entrega después de pasar Turnstile.
//
// Se llama UNA vez por sesión del formulario, con la primera foto: pedir una
// firma por foto gastaría el límite anti-spam en el tercer intento.
//
// Desplegar:  supabase functions deploy firmar-subida-fotos

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { verificarTurnstile, cors, json } from '../_shared/turnstile.ts';
import { dentroDelLimite, registrarEnvio } from '../_shared/rateLimit.ts';

const BUCKET = 'cotizaciones-fotos';
const MAX_FOTOS = 7;

Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
    if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405);

    let payload: Record<string, unknown>;
    try {
        payload = await req.json();
    } catch {
        return json({ error: 'Solicitud malformada' }, 400);
    }

    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    const ok = await verificarTurnstile(payload.token, ip);
    if (!ok) return json({ error: 'Verificación anti-spam fallida' }, 403);

    const admin = createClient(
        Deno.env.get('SUPABASE_URL')!,
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    // Ruta propia para el límite: así pedir fotos no le come los 3 envíos de
    // 'enviar-cotizacion' a quien está llenando el formulario de verdad.
    if (!(await dentroDelLimite(admin, ip, 'firmar-subida-fotos'))) {
        return json({ error: 'Demasiadas subidas. Probá de nuevo en unos minutos.' }, 429);
    }
    await registrarEnvio(admin, ip, 'firmar-subida-fotos');

    // Rutas nuevas siempre: createSignedUploadUrl falla si el objeto ya existe.
    //
    // El UUID va COMPLETO a propósito. 'enviar-cotizacion' firma los enlaces de
    // lectura de las rutas que le mande el navegador, así que una ruta corta y
    // adivinable dejaría que alguien pidiera las fotos de otro cliente. Con el
    // UUID entero hay 122 bits y adivinar deja de ser posible.
    const hoy = new Date().toISOString().slice(0, 10);
    const lote = crypto.randomUUID();

    const ranuras: { path: string; token: string }[] = [];
    for (let i = 1; i <= MAX_FOTOS; i++) {
        const path = `${hoy}-${lote}-${i}.jpg`;
        const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path);
        if (error || !data?.token) {
            console.error('No se pudo firmar la subida de una foto:', error);
            continue;
        }
        ranuras.push({ path, token: data.token });
    }

    if (!ranuras.length) return json({ error: 'No se pudieron preparar las subidas' }, 500);

    return json({ ok: true, ranuras });
});
