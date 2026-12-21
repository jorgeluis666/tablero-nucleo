# tablero-nucleo

Núcleo compartido de los tableros `<marca>.limaretail.com`. **Lo que se cambia aquí llega a todos los tableros**:
cada tablero descarga el núcleo cuando se publica y lo incrusta en su HTML antes de cifrarlo.

Módulos:

| Módulo | Qué hace | Datos |
|---|---|---|
| **GA4 · Google Analytics** (`modulos/ga4`) | tráfico del sitio, o cruzado con Google Ads y el CRM | GA4, leído al publicar |
| **Enlaces UTM** (`modulos/utm`) | arma la dirección etiquetada de cada anuncio (campaña → conjunto → anuncio) | ninguno: se arma en el navegador |

## El proceso: un cambio, todos los tableros

1. Cambia el módulo aquí, por ejemplo `modulos/ga4/ga4.js`.
2. `npm test`.
3. Abre un PR. Al fusionarlo en `main`, el workflow **Núcleo** corre las pruebas y vuelve a publicar los
   tableros adoptados (`tableros.json`).
   - Sin el secret `TABLEROS_TOKEN`, cada tablero toma el cambio en su publicación diaria programada.
4. Listo. No se toca ningún repo de marca.

Para probar un cambio en un solo tablero antes de soltarlo en todos, sube una rama del núcleo y define en ese
repo la variable de Actions `NUCLEO_REF` con el nombre de la rama (o un tag). Los demás siguen en `main`.
Lanza **Núcleo → Run workflow** con la marca para publicar solo esa.

## Cómo funciona

```
repo de la marca (público)                      tablero-nucleo
├── index.html, js/…  (lo propio)               ├── lib/lr-modulos.js        registro de módulos
├── js/nucleo-fuentes.js  (opcional)  ◄──────── ├── modulos/<id>/            js, css, modulo.json, sync.mjs
├── tablero.config.json                         ├── build/incrustar.cjs      lo mete en el HTML
└── workflow de publicación                     └── scripts/datos.mjs        lee los datos al publicar
      1. checkout del núcleo en nucleo/
      2. node nucleo/scripts/datos.mjs   → data/<id>.local.json  (no se sube: está en .gitignore)
      3. node scripts/build.js           → incrusta núcleo + datos, y cifra
```

- **`LRModulos`** (`lib/lr-modulos.js`): cada módulo se registra solo. Pone su botón en la barra lateral y su
  `<section class="view">`. La navegación de la marca lo abre con dos líneas que pone `adoptar.mjs`.
- **Fuentes**: el núcleo no conoce a ninguna marca. Si un módulo necesita algo propio del tablero (el gasto de
  Google Ads, las filas del CRM), lo pide por nombre con `LRModulos.fuente('adsMeses')`. Cada marca lo declara
  en `js/nucleo-fuentes.js`. Si no lo declara, el módulo funciona con menos (GA4 muestra solo el tráfico).
- **Si la marca ya tiene su propia vista** con el mismo id (por ejemplo, su propio `view-utm` de antes del
  núcleo), manda la de la marca: el núcleo no monta la suya ni la toca. Así un módulo puede llegar al núcleo
  antes de quitar la copia de cada tablero, sin duplicarse.
- **Datos**: se leen al publicar y viajan solo dentro del HTML cifrado. Los repos de marca son públicos, así
  que ningún dato de cliente se sube a git.

## Adoptar un tablero (una sola vez por marca)

En una rama del repo de la marca:

```
node ../tablero-nucleo/scripts/adoptar.mjs <carpeta-del-tablero> --marca "Nombre"
```

Deja:
- `js/navigation.js`: registra las vistas del núcleo y las abre.
- `scripts/build.js`: incrusta el núcleo antes de cifrar. Sin `nucleo/` (un build local) el tablero sale igual,
  sin esos módulos.
- El workflow de publicación: descarga el núcleo, lee sus datos y se publica a diario.
- `tablero.config.json` y `.gitignore`.

Es todo o nada. Si algo no encaja (no hay `navigation.js`, ningún workflow corre `build.js`), no escribe
nada y dice qué falta.

`--check` muestra lo que haría sin escribir. `--ref origin/main` revisa la rama remota.

Después de fusionar en la marca, pon `"adoptado": true` en `tableros.json`.

### tablero.config.json

```json
{
  "marca": "Tierra Films",
  "moneda": "S/.",
  "modulos": {
    "ga4": { "activo": true, "despuesDe": "view-leads", "descripcion": "Tráfico × Ads × CRM" }
  }
}
```

- `activo: false` apaga un módulo en esa marca.
- `despuesDe` elige dónde va su botón. Por defecto va al final.
- `descripcion` cambia el subtítulo del botón.

## GA4

Dos modos, según lo que tenga el tablero:

| Modo | Cuándo | Qué muestra |
|---|---|---|
| **Cruce** | la marca declara `adsMeses` (y opcionalmente las fuentes del CRM) | clic de Google Ads → sesión GA4 → evento clave → lead → venta, por campaña, palabra clave y página |
| **Tráfico** | sin fuentes | sesiones, canales, páginas de destino, campañas UTM y eventos clave |

### Conectarlo a una marca

1. En Google Cloud, crea una cuenta de servicio y descarga su clave JSON. Una sola cuenta sirve para todas las marcas.
2. En GA4 → Administrar → Gestión de acceso a la propiedad, agrega el correo de la cuenta de servicio con el rol **Lector**.
3. En el repo de la marca → Settings → Secrets and variables → Actions, crea:
   - `GA4_PROPERTY_ID`: el id numérico de la propiedad (Administrar → Detalles de la propiedad), no el `G-XXXX`.
   - `GA4_CREDENTIALS`: el JSON completo de la cuenta de servicio.
4. Vuelve a publicar el tablero.

Si faltan los secrets, el tablero se publica igual y el módulo explica cómo conectarlo. Si GA4 falla al publicar,
el tablero también se publica, y el workflow deja un aviso.

### Fuentes que lee (todas opcionales)

| Fuente | Qué es |
|---|---|
| `adsMeses()` | meses de Google Ads: `{ key, campaigns:[{ name, cost, clicks, impressions, conversions }] }` |
| `adsPalabras(mes)` | palabras clave del mes: `[{ keyword, campaign, cost, clicks, … }]` |
| `crmFilas()` / `crmCargar()` | filas del CRM `{ mes, campana, leads, calificados, ventas, monto }` y cómo cargarlas |
| `crmResumen()` | resumen del CRM leído al publicar |
| `crmNombre` | cómo se llama el CRM en los textos |
| `eventoDatos` | evento de `window` que avisa que los datos de la marca están listos |

Ejemplo: `js/nucleo-fuentes.js` de Tierra Films.

## Enlaces UTM

Arma la dirección de cada anuncio con sus etiquetas, en tres niveles: campaña, conjunto y anuncio.
- `utm_campaign` = marca + nombre de la campaña. La marca sale de `tablero.config.json`.
- `utm_term` = nombre del conjunto. En Google puede ir como `{keyword}`, que Google reemplaza por la palabra clave.
- `utm_content` = nombre del anuncio.
- No guarda nada: al recargar la página empieza de cero. Exporta CSV por plataforma.

Para mostrar solo algunas plataformas: `"utm": { "plataformas": ["meta", "google"] }` en `tablero.config.json`
(por defecto Meta, Google y TikTok).

Nexus tiene una copia gemela (`public/tablero/js/utm-builder.js`): un arreglo en `construirUrl()` hay que
llevarlo también allá.

## Agregar un módulo nuevo

1. Crea `modulos/<id>/` con `modulo.json`, `<id>.js` y, si hace falta, `<id>.css` y `sync.mjs`.
   - En el JS, `LRModulos.registrar({ id, titulo, descripcion, icono, html, init, abrir })`.
   - Los estilos van con prefijo `#view-<id>` y usan las variables de la marca con respaldo: `var(--brand, #2563eb)`.
     Las dos familias de tableros no comparten todas las clases.
2. `"porDefecto": true` lo activa en todos los tableros adoptados. Si es `false`, cada marca lo pide en su
   `tablero.config.json`.
3. Si necesita datos al publicar, declara en `modulo.json` el `sync.mjs`, el archivo y los secrets.
   `datos.mjs` lo corre con `--salida <archivo>`, y el módulo lo lee con `LRModulos.datos('<id>')`.
4. Pruebas en `tests/`, `npm test`, PR.

## Pendiente

- **TLM**: ningún workflow corre `scripts/build.js`.
- **Royal Baby**: tiene otra arquitectura (sin `VIEW_META`) y su propio GA4 de e-commerce.
- **Power KPI** (`app.powerkpi.pe`, el mismo código que Nexus `public/tablero`): Nexus no tiene conector de GA4.
  Llevar módulos del núcleo allá requiere un conector OAuth en el backend de Nexus y copiar el JS del núcleo a
  `public/tablero` en su paquete de despliegue.
