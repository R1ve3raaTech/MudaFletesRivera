// Compresión de fotos en el navegador, sin dependencias.
// Las fotos de celular pesan entre 3 y 5 MB; subirlas tal cual gasta los datos
// del cliente y llena el storage. Acá se reducen con canvas antes de salir.
//
// Orientación: las fotos verticales de iPhone traen la rotación en los
// metadatos EXIF, no en los píxeles. Se decodifica con <img> (igual que
// cargarImagen en CotizadorForm) porque desde Safari 13.1 / Chrome 81 el valor
// inicial de image-orientation es 'from-image' y drawImage respeta el EXIF.
// NO se usa createImageBitmap: ahí el valor por defecto es 'none' y Safari
// anterior a la 16.4 ignora las opciones, así que las fotos salían acostadas.

export const MAX_BYTES_ARCHIVO = 10 * 1024 * 1024; // 10 MB por foto original
export const MAX_BYTES_TOTAL = 10 * 1024 * 1024;   // 10 MB sumando lo comprimido
export const MAX_FOTOS = 7;

// Tope de píxeles: una foto de 48 MP ocupa ~192 MB al decodificarse y tumba
// la pestaña en celulares de gama baja. 30 MP deja pasar cualquier cámara
// normal (12 MP = 4032x3024) y corta las exageradas.
const MAX_PIXELES = 30e6;

// Versión que se sube y se guarda
const LADO_SUBIDA = 1600;
const CALIDAD_SUBIDA = 0.72;

// Versión que se incrusta en el PDF: más chica, para que el PDF siga muy por
// debajo del tope de 5 MB que valida la Edge Function al recibirlo.
const LADO_PDF = 900;
const CALIDAD_PDF = 0.58;

export const formatearPeso = (bytes) => {
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
};

// Decodifica el archivo en un <img>, respetando la orientación EXIF.
const decodificar = (file) => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    // Explícito por si algún navegador trae otro valor heredado.
    img.style.imageOrientation = 'from-image';
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('formato')); };
    img.src = url;
});

const nuevoCanvas = (ancho, alto) => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(ancho));
    canvas.height = Math.max(1, Math.round(alto));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    return { canvas, ctx };
};

// Reducir de un solo golpe (4032 -> 1600) usa filtrado bilineal y deja la foto
// con bordes dentados. Bajar a la mitad por pasos se ve bastante mejor.
const redimensionar = (fuente, ladoMaximo) => {
    const escala = Math.min(1, ladoMaximo / Math.max(fuente.width, fuente.height));
    const anchoFinal = Math.max(1, Math.round(fuente.width * escala));
    const altoFinal = Math.max(1, Math.round(fuente.height * escala));

    let actual = fuente;
    let ancho = fuente.width;
    let alto = fuente.height;
    // Mientras falte más de la mitad para llegar al destino, se baja a la mitad.
    while (ancho / 2 > anchoFinal) {
        const { canvas, ctx } = nuevoCanvas(ancho / 2, alto / 2);
        ctx.drawImage(actual, 0, 0, canvas.width, canvas.height);
        actual = canvas;
        ancho = canvas.width;
        alto = canvas.height;
    }

    const { canvas, ctx } = nuevoCanvas(anchoFinal, altoFinal);
    // Fondo blanco: si la imagen trae transparencia, en JPEG saldría negra.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(actual, 0, 0, canvas.width, canvas.height);
    return canvas;
};

const aBlob = (canvas, calidad) => new Promise((resolve, reject) => {
    canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('formato'))),
        'image/jpeg',
        calidad,
    );
});

/**
 * Comprime una foto en dos tamaños: el que se sube y el que va al PDF.
 *
 * Lanza Error con message:
 *   'pesada'  → el original pasa de 10 MB (lleva .peso)
 *   'enorme'  → demasiados megapíxeles para procesarla sin tumbar el navegador
 *   'video'   → el selector devolvió un video (solo aceptamos fotos)
 *   'formato' → el navegador no pudo leerla (HEIC viejo de iPhone, por ejemplo)
 */
export async function comprimirFoto(file) {
    // El selector de Android a veces devuelve videos aunque el accept sea
    // image/*; acá se cortan, que además es la regla del formulario.
    if (file.type.startsWith('video/')) throw new Error('video');

    if (file.size > MAX_BYTES_ARCHIVO) {
        const err = new Error('pesada');
        err.peso = file.size;
        throw err;
    }

    const img = await decodificar(file);
    if (img.naturalWidth * img.naturalHeight > MAX_PIXELES) throw new Error('enorme');

    const lienzoSubida = redimensionar(img, LADO_SUBIDA);
    const lienzoPdf = redimensionar(img, LADO_PDF);
    const blob = await aBlob(lienzoSubida, CALIDAD_SUBIDA);
    const pdfDataUrl = lienzoPdf.toDataURL('image/jpeg', CALIDAD_PDF);

    return {
        blob,
        bytes: blob.size,
        ancho: lienzoPdf.width,
        alto: lienzoPdf.height,
        // La miniatura en pantalla reutiliza el dataURL del PDF (ya es chico),
        // así no hay ObjectURL que haya que revocar después.
        preview: pdfDataUrl,
        pdfDataUrl,
    };
}
