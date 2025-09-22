# App de Estudio — SPA Offline (HTML/CSS/JS puro)

**Última actualización:** 2025-09-22  
**Arquitectura:** `index.html`, `styles.css`, `app.js`, `sw.js` (opcional PWA)

Esta aplicación permite **importar preguntas y flashcards (CSV)**, **gestionar un banco**, **rendir exámenes con feedback inmediato** y **estudiar con tarjetas**. Funciona **100% offline** y persiste datos en el navegador usando **LocalStorage** o **IndexedDB** (configurable).

---

## ✨ Funcionalidades clave
- **Cargar**: importar CSV de **Preguntas** y **Flashcards**. Validación de cabeceras, tipos y filas con error (muestra línea y motivo). Modo **Agregar** o **Reemplazar**.
- **Banco**: listar, filtrar (asignatura, tipo, dificultad), buscar por texto/etiquetas, ver detalle, **editar** y **eliminar**.
- **Examen**: elegir asignatura, número de preguntas (por defecto 10), tiempo (min) (por defecto 10), aleatorizar.  
  Feedback **inmediato** por pregunta (**✅ Correcto** / **❌ Incorrecto**) + **justificación**. Resumen final (puntaje, %, tiempo, falladas con explicación). “**Reintentar solo falladas**”.
- **Flashcards**: vista frente/dorso, **barra espaciadora** para voltear, **Sé/No sé**, barajar, filtrar por asignatura/etiquetas, **% dominadas** en sesión.
- **Configuración**: tema (primario/secundario, claro/oscuro), proveedor de almacenamiento (**LocalStorage** o **IndexedDB**), **backup** (exportar/importar JSON: preguntas + flashcards + settings).
- **Offline**: `sw.js` cachea los archivos estáticos para uso sin conexión.
- **Accesibilidad/UX**: navegación por teclado, `aria-*`, `aria-live` para feedback, foco visible, contraste AA, estados vacíos, toasts/alertas, responsive.

---

## 🚀 Cómo usar
1. Abrí `index.html` en tu navegador. La app es una **SPA** y no requiere servidor.
2. (Opcional) Para PWA/offline: serví con un http server simple (por políticas de SW) la primera vez para registrar `sw.js`. Luego podrás usarla offline.  
   - Ejemplo (Python): `python3 -m http.server 8080` y abrí `http://localhost:8080/`.
3. Ve a **Cargar** y **importá los CSV de ejemplo**:
   - [`/data/preguntas-ejemplo.csv`](./data/preguntas-ejemplo.csv)
   - [`/data/flashcards-ejemplo.csv`](./data/flashcards-ejemplo.csv)
4. Probá **Banco**, **Examen** (sin tocar nada usa 10 preguntas/10 min) y **Flashcards**.
5. En **Configuración**, personalizá **tema** y **almacenamiento**; usá **Exportar backup** para guardar todo en un `.json` y **Importar backup** para restaurar.

> **Nota:** La **asignatura es obligatoria** en todo registro. El examen se inicia **por asignatura**.

---

## 📄 Formatos CSV admitidos

### CSV — Preguntas
**Cabeceras obligatorias (en este orden):**  
```
id,asignatura,tipo,enunciado,opciones,respuestas_correctas,justificacion,dificultad,etiquetas
```
- `tipo`: `mc` (multiple choice) | `vf` (verdadero/falso) | `matching` (unir término con significado)  
- `opciones`:
  - `mc`: opciones separadas por `||` (p. ej. `A) ...||B) ...||C) ...`).
  - `vf`: usar `Verdadero||Falso` (o vacío; se infiere).
  - `matching`: pares `termino=>definicion` separados por `||`.
- `respuestas_correctas`:
  - `mc`: índices correctos separados por `|` (0-based) o letras `A|C`.
  - `vf`: `V` o `F`.
  - `matching`: pares correctos `termino=>definicion` (mismo formato que `opciones`).
- `dificultad`: `facil` | `media` | `dificil` (opcional).
- `etiquetas`: separadas por `|` (opcional).

**Ejemplo (3 filas):**
```
1,Seguridad Física,mc,"¿Cuál enuncia correctamente? El mantenimiento concurrente permite trabajos sin interrumpir servicios críticos","A) Permite trabajos sin interrumpir||B) No pertenece a controles físicos||C) Es exclusivo de seguridad lógica||D) Solo RR.HH.",0,"Propio de diseños resilientes.","media","mantenimiento|operaciones"
2,Seguridad Física,vf,"Las cerraduras biométricas eliminan la necesidad de políticas de acceso",,"F","Las políticas siguen siendo necesarias por auditoría y excepciones.","facil","biometría"
3,Seguridad Física,matching,"Unir término con significado","CCTV=>Videovigilancia||UPS=>Energía ininterrumpida||Mantrap=>Control secuencial","CCTV=>Videovigilancia||UPS=>Energía ininterrumpida||Mantrap=>Control secuencial","—","media","físico|infraestructura"
```

### CSV — Flashcards
**Cabeceras obligatorias (en este orden):**  
```
id,asignatura,frente,dorso,explicacion,etiquetas
```
**Ejemplo (1 fila):**
```
101,Seguridad Física,"Mantrap","Acceso por compartimentos secuenciales","Evita tailgating y controla un ingreso a la vez.","control_acceso|físico"
```

> **Importante:** El parser soporta comillas y comas; si tu texto contiene comas o saltos de línea, **encerralo entre comillas**.

---

## 💾 Almacenamiento (LocalStorage vs IndexedDB)
- **LocalStorageProvider**: simple, rápido para pocos datos (hasta ~5MB). Recomendado para ejercicios chicos.
- **IndexedDBProvider**: escalable para **volumen grande** de preguntas/flashcards. Recomendado para bancos extensos.  
Podés cambiar el **proveedor** en **Configuración**; la app migra datos cuando corresponde (si implementaste la migración en `app.js`).

---

## 🧰 Backup/Restauración
- **Exportar backup**: genera un `.json` con **preguntas**, **flashcards** y **settings**.
- **Importar backup**: restaura el mismo `.json`. Útil para **migrar** entre navegadores o compartir con compañeros.

---

## ♿ Accesibilidad y atajos
- Foco visible y roles `aria-*`.
- `aria-live="polite"` para feedback **Correcto/Incorrecto**.
- **Atajos**:
  - **Flashcards**: Barra espaciadora → voltear; `S` → Sé; `N` → No sé.
  - **Examen**: números **1..9** seleccionan opción; **Enter** → Responder; **→** Siguiente; **M** Marcar.
  - **Tabs**: `Alt + 1..5` para ir a Cargar / Banco / Examen / Flashcards / Configuración.

---

## ✅ Criterios de aceptación (QA)
- Importo los CSV de ejemplo y no hay errores.
- Puedo filtrar en Banco por **asignatura** y **tipo** y ver **justificaciones**.
- Iniciar examen sin tocar nada usa **10 preguntas** y **10 minutos**.
- Cada respuesta muestra **feedback inmediato** + **justificación**.
- Al terminar, veo **puntaje**, **%**, **falladas** con explicación y puedo **reintentar**.
- Flashcards: **volteo con espacio** y marco **Sé/No sé**.
- Tema y datos **persisten** al recargar.
- **Exportar/Importar JSON** funciona.
- **Offline** operativo con `sw.js`.

---

## 🐞 Solución de problemas
- **“No se registró el Service Worker”**: por política del navegador, serví los archivos con un http server (no `file://`), registrá `sw.js` una vez; luego funcionará offline.
- **Errores de CSV**: revisá las **cabeceras** y el **formato** (tipos válidos `mc|vf|matching`). El reporte indica “línea” y “campo”.
- **No veo opciones en VF**: podés dejar `opciones` vacío; la app infiere `Verdadero||Falso`.
- **Matching no valida**: verificá que los pares estén en formato `termino=>definicion` y que `respuestas_correctas` coincida.

---

## 📂 Estructura sugerida
```
/ (raíz)
├── index.html
├── styles.css
├── app.js
├── sw.js                 # opcional (PWA/offline)
├── README.md
└── /data
    ├── preguntas-ejemplo.csv
    └── flashcards-ejemplo.csv
```

¡Éxitos y buenos estudios! 🎓
