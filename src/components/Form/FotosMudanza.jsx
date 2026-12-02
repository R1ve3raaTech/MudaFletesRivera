import { useRef, useState, useCallback } from 'react';
import { Camera, ImagePlus, X, CheckCircle, AlertCircle, Loader2 } from 'lucide-react';
import supabase from '../../supabaseClient';
import { obtenerTokenTurnstile } from '../../lib/turnstile';
import {
    comprimirFoto, formatearPeso,
    MAX_FOTOS, MAX_BYTES_TOTAL, MAX_BYTES_ARCHIVO,
} from './comprimirImagen';
import styles from './FotosMudanza.module.css';

const BUCKET = 'cotizaciones-fotos';
// Si la verificacion anti-spam no contesta en este tiempo, se deja de esperar.
const ESPERA_MAX_MS = 20000;

/**
 * Adjunto opcional de fotos de la mudanza.
 *
 * Las fotos se suben apenas el cliente las elige, NO al enviar: al enviar, el
 * formulario manda al usuario a WhatsApp y el navegador congela esta pestaña,
 * así que una subida que arrancara en ese momento se cortaría a media.
 *
 * Si la firma de subida falla (por ejemplo, la Edge Function todavía no está
 * desplegada), la foto se queda igual en memoria: se ve en pantalla y sale en
 * el PDF. Lo único que se pierde es la copia en el servidor.
 */
export default function FotosMudanza({ fotos, setFotos }) {
    const [error, setError] = useState('');
    const [ocupado, setOcupado] = useState(false);
    const inputCamara = useRef(null);
    const inputGaleria = useRef(null);
    const pedido = useRef(null);       // la peticion en curso, compartida
    const ranuras = useRef(null);      // URLs firmadas, pedidas una sola vez
    const ranurasUsadas = useRef(0);   // una ranura no se puede reutilizar
    const proximoId = useRef(1);       // id estable para la lista de React

    const bytesUsados = fotos.reduce((a, f) => a + f.bytes, 0);

    // Pide de una vez las 7 ranuras de subida. Una sola llamada por sesión:
    // el límite anti-spam es por ruta, no conviene llamar una vez por foto.
    //
    // Va con tope de tiempo porque Turnstile puede quedarse sin resolver nunca
    // (sin error, simplemente callado) y entonces la foto se quedaba con el
    // indicador girando para siempre. Preferimos rendirnos y dejarla en local:
    // igual sale en el PDF, que es lo que la empresa recibe.
    const obtenerRanuras = useCallback(async () => {
        if (!pedido.current) {
            pedido.current = (async () => {
                const token = await obtenerTokenTurnstile();
                const { data, error: fnError } = await supabase.functions.invoke('firmar-subida-fotos', {
                    body: { token },
                });
                if (fnError || !data?.ranuras?.length) throw fnError || new Error('Sin ranuras');
                return data.ranuras;
            })();
        }
        const limite = new Promise((_, rechazar) =>
            setTimeout(() => rechazar(new Error('Tardo demasiado')), ESPERA_MAX_MS));
        ranuras.current = await Promise.race([pedido.current, limite]);
        return ranuras.current;
    }, []);

    const subir = useCallback(async (id, blob) => {
        try {
            const lista = await obtenerRanuras();
            // Cada URL firmada sirve una sola vez: se consume en orden y no se
            // devuelve al montón aunque el cliente borre esa foto.
            const ranura = lista[ranurasUsadas.current];
            if (!ranura) throw new Error('Sin ranura libre');
            ranurasUsadas.current += 1;
            const { error: upError } = await supabase.storage
                .from(BUCKET)
                .uploadToSignedUrl(ranura.path, ranura.token, blob, { contentType: 'image/jpeg' });
            if (upError) throw upError;
            setFotos(prev => prev.map(f => (
                f.id === id ? { ...f, estado: 'guardada', path: ranura.path } : f
            )));
        } catch (e) {
            // No se le avisa al cliente: la foto igual sale en el PDF, que es
            // lo que la empresa recibe. Solo queda sin copia en el servidor.
            console.error('No se pudo guardar la foto en el servidor:', e);
            setFotos(prev => prev.map(f => (f.id === id ? { ...f, estado: 'local' } : f)));
        }
    }, [obtenerRanuras, setFotos]);

    const agregar = async (lista) => {
        const archivos = Array.from(lista || []);
        if (!archivos.length) return;
        setError('');
        setOcupado(true);

        // Se parte del estado actual y se va acumulando, porque dentro del
        // bucle el estado de React todavía no refleja las fotos recién puestas.
        let cantidad = fotos.length;
        let usados = bytesUsados;
        const nuevas = [];
        let aviso = '';

        for (const file of archivos) {
            if (cantidad >= MAX_FOTOS) {
                aviso = `Solo se pueden adjuntar ${MAX_FOTOS} fotos.`;
                break;
            }
            try {
                const { blob, bytes, preview, pdfDataUrl, ancho, alto } = await comprimirFoto(file);
                if (usados + bytes > MAX_BYTES_TOTAL) {
                    aviso = `Ya llevás ${formatearPeso(usados)} en fotos y el máximo es ${formatearPeso(MAX_BYTES_TOTAL)}. Quitá alguna para agregar otra.`;
                    break;
                }
                const id = `foto-${proximoId.current}`;
                proximoId.current += 1;
                // ancho y alto son del tamaño que va al PDF: sin ellos,
                // generarPDF descarta la foto por no saber qué proporción darle.
                nuevas.push({ id, blob, bytes, preview, pdfDataUrl, ancho, alto, estado: 'subiendo', path: null });
                usados += bytes;
                cantidad += 1;
            } catch (e) {
                if (e.message === 'pesada') {
                    aviso = `Esa foto pesa ${formatearPeso(e.peso)} y el máximo por foto es ${formatearPeso(MAX_BYTES_ARCHIVO)}.`;
                } else if (e.message === 'enorme') {
                    aviso = 'Esa foto tiene una resolución demasiado alta. Tomala con la cámara del teléfono.';
                } else if (e.message === 'video') {
                    aviso = 'Por ahora solo se pueden adjuntar fotos, no videos.';
                } else {
                    aviso = 'No pudimos leer esa foto. Si es de un iPhone, tomala con el botón de cámara.';
                }
            }
        }

        if (nuevas.length) {
            setFotos(prev => [...prev, ...nuevas]);
            nuevas.forEach(f => subir(f.id, f.blob));
        }
        if (aviso) setError(aviso);
        setOcupado(false);
    };

    const quitar = (id) => {
        setError('');
        setFotos(prev => prev.filter(f => f.id !== id));
    };

    // El valor se limpia enseguida: en iOS, una captura nueva reemplaza a la
    // anterior y sin esto volver a elegir el mismo archivo no dispara change.
    const alElegir = (e) => {
        const archivos = Array.from(e.target.files || []);
        e.target.value = '';
        agregar(archivos);
    };

    const lleno = fotos.length >= MAX_FOTOS;
    const guardadas = fotos.filter(f => f.estado !== 'subiendo').length;

    return (
        <div className={styles.bloque}>
            <div className={styles.cabecera}>
                <label id="fotosLabel">
                    Fotos de lo que vas a mover <span className={styles.sub}>(opcional)</span>
                </label>
                <p className={styles.ayuda}>
                    Mandanos fotos de los muebles, el acceso o las gradas: con eso el
                    precio que te damos es mucho más certero. Se guardan solo 20 días.
                </p>
            </div>

            <div className={styles.acciones} role="group" aria-labelledby="fotosLabel">
                <button
                    type="button"
                    className={styles.botonFoto}
                    onClick={() => inputCamara.current.click()}
                    disabled={lleno || ocupado}
                >
                    <Camera size={18} aria-hidden="true" /> Tomar foto
                </button>
                <button
                    type="button"
                    className={styles.botonFoto}
                    onClick={() => inputGaleria.current.click()}
                    disabled={lleno || ocupado}
                >
                    <ImagePlus size={18} aria-hidden="true" /> Elegir de galería
                </button>
                <span className={styles.contador}>
                    {fotos.length} de {MAX_FOTOS}
                    {fotos.length > 0 && ` · ${formatearPeso(bytesUsados)} de ${formatearPeso(MAX_BYTES_TOTAL)}`}
                </span>
            </div>

            {/* capture abre la cámara del sistema; va aparte de la galería
                porque capture y multiple no funcionan juntos. */}
            <input
                ref={inputCamara}
                type="file"
                accept="image/*"
                capture="environment"
                className={styles.inputOculto}
                onChange={alElegir}
                tabIndex={-1}
                aria-hidden="true"
            />
            <input
                ref={inputGaleria}
                type="file"
                accept="image/*"
                multiple
                className={styles.inputOculto}
                onChange={alElegir}
                tabIndex={-1}
                aria-hidden="true"
            />

            {fotos.length > 0 && (
                <ul className={styles.tira}>
                    {fotos.map((f, i) => (
                        <li key={f.id} className={styles.mini}>
                            <img src={f.preview} alt={`Foto ${i + 1} de la mudanza`} />
                            {f.estado === 'subiendo' && (
                                <span className={styles.subiendo} aria-label="Guardando foto">
                                    <Loader2 size={18} aria-hidden="true" />
                                </span>
                            )}
                            <button
                                type="button"
                                className={styles.quitar}
                                onClick={() => quitar(f.id)}
                                aria-label={`Quitar foto ${i + 1}`}
                            >
                                <X size={14} aria-hidden="true" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}

            {error && (
                <p className={styles.aviso}>
                    <AlertCircle size={17} aria-hidden="true" /> {error}
                </p>
            )}

            {!error && guardadas > 0 && (
                <p className={styles.listo}>
                    <CheckCircle size={17} aria-hidden="true" />
                    {guardadas === 1 ? '1 foto lista' : `${guardadas} fotos listas`}, van adjuntas en tu cotización.
                </p>
            )}
        </div>
    );
}
