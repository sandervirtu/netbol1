# ClavePortal · Seller y canje

Proyecto independiente. Usa Node.js 24 y SQLite sin dependencias de npm. Un servidor atiende dos dominios y comparte la base de datos.

## Archivos

| Archivo | Función |
| --- | --- |
| `server.mjs` | Arranque, dos dominios, sesiones, administración, recargas, pedidos y canje |
| `database.mjs` | SQLite, tablas y transacciones |
| `provider.mjs` | Adaptador de compra y canje. Incluye modo de prueba y modo real |
| `views.mjs` | **Diseño HTML**. Textos, campos, tarjetas y tablas de administración, vendedores y canje |
| `static/style.css` | **Diseño visual**. Colores, tipografía, botones, tamaños y adaptación a celular |
| `package.json` | Configuración de Node y comandos |
| `.env.example` | Variables de entorno de ejemplo. Copiar como `.env` para ejecutar |
| `.gitignore` | Excluye secretos, datos locales y dependencias |
| `test/flow.test.mjs` | Prueba el flujo completo con datos simulados |
| `README.md` | Esta guía |

## Arrancar en tu computadora

1. Descomprime el ZIP, abre una terminal dentro de `portal-codigos` y verifica que `node -v` diga 24 o superior.
2. Copia `.env.example` a `.env` (en PowerShell, `Copy-Item .env.example .env`). Escribe tu correo y una contraseña de mínimo 12 caracteres en `ADMIN_EMAIL` y `ADMIN_PASSWORD`. Se usan para crear la primera cuenta al iniciar con una base nueva.
3. Ejecuta `npm start`. Abre [Seller](http://localhost:3000) y [Canje](http://127.0.0.1:3000). Para ejecutar la prueba, usa `npm test`.

El administrador crea una cuenta vendedora, acredita saldo indicando una referencia y configura los precios mayoristas. La vendedora inicia sesión con esa cuenta, compra códigos con su saldo y entrega al cliente el código y la dirección de canje. El saldo usa USD internos en centavos. Los precios iniciales de 0,60 y 5,00 USD son ejemplos editables, independientes del saldo en USDT del proveedor.

En modo `demo`, todos los códigos son simulados. El resultado del canje muestra usos restantes sin abrir un servicio de terceros.

## Subir a GitHub

Crea un repositorio vacío. Sube estos archivos conservando las carpetas y los nombres (incluidos `.env.example` y `.gitignore`). Puedes hacerlo con la opción **Add file → Upload files** o con Git desde la carpeta descomprimida:

```sh
git init -b main
git add .
git commit -m "Primera versión de seller y canje"
git remote add origin https://github.com/TU-USUARIO/TU-REPOSITORIO.git
git push -u origin main
```

## Publicar los dominios

GitHub guarda el código. Para ejecutarlo, usa un servidor con Node.js 24 y disco persistente. Ejecuta **una sola instancia** del proceso Node, con un gestor que lo reinicie si se detiene. Copia `.env.example` a `.env` en el servidor. Define `SELLER_URL=https://tu-dominio-seller.com` y `REDEEM_URL=https://tu-dominio-canje.com`. En cada dominio, apunta un registro DNS al servidor. Configura un proxy HTTPS que conserve el encabezado `Host` y envíe ambas webs al mismo puerto de Node. Ejemplo de Caddyfile (sustituye ambos dominios):

```text
tu-dominio-seller.com, tu-dominio-canje.com {
    reverse_proxy 127.0.0.1:3000 {
        header_up X-Real-IP {remote_host}
    }
}
```

Con el proxy conectado al puerto local y sobrescribiendo **X-Real-IP**, puedes agregar `TRUST_PROXY=1` a `.env` para limitar intentos por IP. Sin esa opción se usa la IP de la conexión directa. Conserva la carpeta `data` en un volumen persistente con acceso restringido y respalda SQLite mediante la API de respaldo o con el servicio detenido. `.env` y los datos del portal son privados.

## Conectar un proveedor autorizado

Deja primero `PROVIDER_MODE=demo` mientras validas tu despliegue. Para realizar compras reales con una cuenta seller autorizada, configura `PROVIDER_MODE=live`, `PROVIDER_BASE_URL` (la URL HTTPS base oficial de Seller API, sin `/v1`), `PROVIDER_API_KEY` y `PROVIDER_LINK_HOSTS` (hosts de canje autorizados, separados por comas, sin protocolos ni rutas). La integración sigue los ejemplos de la documentación que compartiste. Requiere probar respuestas reales y los dos planes con el proveedor antes de abrir ventas. Usa una base nueva para producción, conservando los datos de prueba por separado.

Los pedidos descuentan saldo interno una vez y usan el mismo identificador en reintentos. Si el proveedor no confirma una compra, el pedido queda pendiente. Revisa los registros del proveedor antes de resolver una compra incierta. En el canje, las fallas de enlace se muestran al cliente y el servidor no reintenta automáticamente la generación porque podría consumir otro uso. Esta versión mantiene los últimos 100 pedidos y 500 códigos en el panel; los anteriores quedan en la base.
