import styles from './FirmaCamil.module.css';

// Firma de autoria del desarrollador. Se monta una sola vez, al final del
// Footer compartido, siempre debajo del aviso de derechos del cliente.
export default function FirmaCamil() {
    return <div className={styles.firma}>
        <a href="https://camil.dev" target="_blank" rel="noopener noreferrer">
            <img src="/logo-camil.png" alt="" width="22" height="22" />
            <span>Powered by <strong>camil.dev</strong></span>
        </a>
    </div>;
}
