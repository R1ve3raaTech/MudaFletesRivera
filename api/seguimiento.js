// Cron diario (Vercel): seguimiento de solicitudes del día anterior.
// Lista los clientes que cotizaron ayer con su WhatsApp para poder
// contactarlos si no escribieron. Correo solo a la administradora.
// Requiere las mismas variables de entorno que recordatorios.js.

const EMAIL_PRINCIPAL = 'thecamil999@gmail.com';

// Las fotos de la mudanza se guardan 20 dias y despues se borran solas.
const DIAS_RETENCION_FOTOS = 20;
const BUCKET_FOTOS = 'cotizaciones-fotos';

// Borra las fotos vencidas del bucket.
//
// Se LISTA el bucket en vez de consultar la tabla a proposito: como las fotos
// se suben apenas el cliente las elige, quedan huerfanas las de quien sube y
// despues abandona el formulario. Esas nunca llegaron a la tabla, asi que una
// limpieza guiada por la base de datos no las borraria nunca.
async function limpiarFotosVencidas(url, key) {
    const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
    const corte = Date.now() - DIAS_RETENCION_FOTOS * 86400000;
    const vencidas = [];

    for (let pagina = 0; pagina < 5; pagina++) {
        const r = await fetch(`${url}/storage/v1/object/list/${BUCKET_FOTOS}`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                prefix: '',
                limit: 1000,            // el valor por defecto es 100
                offset: pagina * 1000,
                sortBy: { column: 'created_at', order: 'asc' },
            }),
        });
        if (!r.ok) return { error: `No se pudo listar ${BUCKET_FOTOS}` };
        const lote = await r.json();
        if (!Array.isArray(lote) || !lote.length) break;
        for (const o of lote) {
            if (o.created_at && new Date(o.created_at).getTime() < corte) vencidas.push(o.name);
        }
        // Van ordenadas por fecha: si el lote completo ya es reciente, listo.
        if (lote.length < 1000) break;
    }

    let borradas = 0;
    for (let i = 0; i < vencidas.length; i += 100) {
        const trozo = vencidas.slice(i, i + 100);
        const del = await fetch(`${url}/storage/v1/object/${BUCKET_FOTOS}`, {
            method: 'DELETE',
            headers,
            body: JSON.stringify({ prefixes: trozo }),
        });
        if (del.ok) borradas += trozo.length;
    }

    // La columna queda apuntando a archivos que ya no existen: se limpia.
    if (borradas) {
        const corteIso = new Date(corte).toISOString();
        await fetch(
            `${url}/rest/v1/cotizaciones?created_at=lt.${corteIso}&fotos=not.is.null`,
            { method: 'PATCH', headers: { ...headers, Prefer: 'return=minimal' }, body: JSON.stringify({ fotos: null }) },
        );
    }

    return { borradas };
}

export default async function handler(req, res) {
    if (process.env.CRON_SECRET &&
        req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
        return res.status(401).json({ error: 'No autorizado' });
    }

    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_KEY;
    if (!url || !key) return res.status(500).json({ error: 'Faltan variables de entorno de Supabase' });

    const ayer = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const hoy = new Date().toISOString().slice(0, 10);

    const r = await fetch(
        `${url}/rest/v1/cotizaciones?created_at=gte.${ayer}T00:00:00&created_at=lt.${hoy}T00:00:00&order=created_at.asc&select=nombre,origen,destino,fecha_mudanza,urgente,pdf_url,acceso,fotos,created_at`,
        { headers: { apikey: key, Authorization: `Bearer ${key}` } }
    );
    if (!r.ok) return res.status(502).json({ error: 'Error consultando Supabase' });
    const solicitudes = await r.json();

    // Va antes del retorno temprano: la limpieza tiene que correr todos los
    // dias, haya o no solicitudes nuevas.
    const limpieza = await limpiarFotosVencidas(url, key);

    if (!solicitudes.length) {
        return res.status(200).json({ ok: true, solicitudes: 0, detalle: 'Sin solicitudes ayer', limpieza });
    }

    const cuerpo = {};
    solicitudes.forEach((s, i) => {
        const est = s.acceso?.estimacion ? ` · Estimado: ₡${s.acceso.estimacion}` : '';
        cuerpo[`${i + 1}. ${s.nombre}`] =
            `Mudanza ${s.fecha_mudanza}${s.urgente ? ' URGENTE' : ''} — ${s.origen} → ${s.destino}${est}${s.pdf_url ? ` · PDF: ${s.pdf_url}` : ''} · ${s.fotos?.length ?? 0} foto(s)`;
    });

    const envio = await fetch(`https://formsubmit.co/ajax/${EMAIL_PRINCIPAL}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            // FormSubmit rechaza peticiones sin origen web
            Origin: 'https://mudafletesrivera.com',
            Referer: 'https://mudafletesrivera.com/',
        },
        body: JSON.stringify({
            _subject: `Seguimiento: ${solicitudes.length} solicitud(es) de ayer por confirmar`,
            _template: 'table',
            'Que hacer': 'Verifica en WhatsApp si estos clientes ya escribieron y quedaron cotizados.',
            ...cuerpo,
        }),
    });

    return res.status(200).json({ ok: envio.ok, solicitudes: solicitudes.length, limpieza });
}
