/* Lectores de estados de cuenta.

   Cada banco acomoda su PDF a su manera, así que hay un lector por banco. Todos
   reciben lo mismo —los pedacitos de texto que saca pdf.js, con su posición— y
   devuelven lo mismo:

     { banco, tarjeta4, inicio, fin, saldo, anterior, renglones, cuadra, faltante }

   renglones: [{ fecha, desc, monto }]  · monto > 0 es cargo, < 0 es abono.
   fecha: 'aaaa-mm-dd' (la fecha de la OPERACIÓN, que es la que la persona
   recuerda y la que registra; la de cargo llega uno o dos días después).

   `cuadra` dice si la suma de los renglones da exactamente lo que el banco dice
   que cambió el saldo. Si no cuadra, el lector se saltó algo y la app lo avisa
   en vez de dar por bueno un cotejo incompleto.

   Para agregar un banco: escribir su función y meterla en LECTORES. Funciona
   igual en el navegador y en Node (las pruebas). */
(function (raiz) {
  'use strict';

  const MESES = { ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6,
                  jul: 7, ago: 8, sep: 9, oct: 10, nov: 11, dic: 12 };

  function dos(n) { return (n < 10 ? '0' : '') + n; }

  // '17-nov-2026' → '2026-11-17'
  function fechaCorta(t) {
    // '17-nov-2026' (Plata) o '17 NOV 2026' (Nu)
    const m = String(t).trim().toLowerCase().match(/^(\d{1,2})[- ]([a-zé]{3})\.?[- ](\d{4})$/);
    if (!m || !MESES[m[2]]) return null;
    return m[3] + '-' + dos(MESES[m[2]]) + '-' + dos(+m[1]);
  }

  // '$3,307.16' / '3,307.16' → 3307.16
  function numero(t) {
    const s = String(t).replace(/[$,\s]/g, '');
    if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
    return Math.round(parseFloat(s) * 100) / 100;
  }

  function redondea(n) { return Math.round(n * 100) / 100; }

  // El menos de los PDF a veces es "−" (U+2212), no "-".
  function esSigno(t) { return t === '+' || t === '-' || t === '−'; }
  function signo(t) { return t === '+' ? 1 : -1; }

  /* Junta los pedacitos en renglones: mismo número de página y casi la misma
     altura. Dentro del renglón, de izquierda a derecha. */
  function lineas(items) {
    const porPagina = {};
    items.forEach(function (it) {
      const s = String(it.str || '').trim();
      if (!s) return;
      (porPagina[it.page] = porPagina[it.page] || []).push({ s: s, x: it.x, y: it.y });
    });
    const salida = [];
    Object.keys(porPagina).map(Number).sort(function (a, b) { return a - b; }).forEach(function (p) {
      const pedazos = porPagina[p].sort(function (a, b) { return b.y - a.y || a.x - b.x; });
      let actual = null;
      pedazos.forEach(function (z) {
        if (actual && Math.abs(actual.y - z.y) <= 2) actual.celdas.push(z);
        else { actual = { pagina: p, y: z.y, celdas: [z] }; salida.push(actual); }
      });
    });
    salida.forEach(function (l) {
      l.celdas.sort(function (a, b) { return a.x - b.x; });
      l.textos = l.celdas.map(function (c) { return c.s; });
      l.texto = l.textos.join(' ');
    });
    return salida;
  }

  /* ---------- Plata ---------- */
  function plata(L) {
    const todo = L.map(function (l) { return l.texto; }).join('\n');
    if (!/Banco Plata|PLATA/.test(todo) || !/Cargos, abonos y compras regulares/.test(todo)) return null;

    const r = { banco: 'Plata', renglones: [] };
    const tj = todo.match(/N[úu]mero de Tarjeta\s+\d{6}X+(\d{4})/);
    r.tarjeta4 = tj ? tj[1] : '';

    L.forEach(function (l) {
      const t = l.texto;
      let m;
      if (!r.inicio && (m = t.match(/^Periodo\s+(\d{1,2}-\w{3}-\d{4})\s+al\s+(\d{1,2}-\w{3}-\d{4})/))) {
        r.inicio = fechaCorta(m[1]); r.fin = fechaCorta(m[2]);
      }
      if (r.saldo === undefined && (m = t.match(/^Pago para no generar intereses\s+\$([\d,]+\.\d{2})$/))) {
        r.saldo = numero(m[1]);
      }
      if (r.anterior === undefined && (m = t.match(/^Adeudo del periodo anterior\s+\$([\d,]+\.\d{2})/))) {
        r.anterior = numero(m[1]);
      }

      /* Un movimiento: fecha · fecha · descripción · signo · monto · moneda ·
         tipo de cambio · signo · $monto en pesos. Se lee desde las orillas
         porque la descripción puede venir partida en varios pedazos. */
      const c = l.textos;
      if (c.length >= 9 && fechaCorta(c[0]) && fechaCorta(c[1])) {
        const n = c.length;
        const pesos = numero(c[n - 1]);
        if (esSigno(c[n - 2]) && !isNaN(pesos) && /^[A-Z]{3}$/.test(c[n - 4]) &&
            esSigno(c[n - 6]) && !isNaN(numero(c[n - 5]))) {
          const desc = c.slice(2, n - 6).join(' ').replace(/\s+/g, ' ').trim();
          const moneda = c[n - 4];
          r.renglones.push({
            fecha: fechaCorta(c[0]), desc: desc,
            monto: redondea(signo(c[n - 2]) * pesos),
            moneda: moneda, original: moneda === 'MXN' ? null : numero(c[n - 5])
          });
        }
      }
    });

    if (!r.inicio || r.saldo === undefined) return null;
    if (r.anterior === undefined) r.anterior = 0;
    const suma = redondea(r.renglones.reduce(function (s, x) { return s + x.monto; }, 0));
    r.faltante = redondea(r.saldo - r.anterior - suma) || 0;
    r.cuadra = Math.abs(r.faltante) < 0.005;
    return r;
  }

  /* ---------- Nu ----------
     Renglón: fecha operación · fecha cargo · descripción · "RFC: …" · ±$monto.
     Debajo de algunos vienen renglones sueltos ("Cambio (MXN 1 = $0.74)",
     "Tarjeta virtual **** 6351", "Abono (con cuenta Nu)") que no son
     movimientos y se ignoran: no empiezan con dos fechas. La primera página
     va a dos columnas y pdf.js junta en un renglón cosas de las dos, por eso
     aquí las etiquetas se buscan en cualquier parte del renglón. La sección de
     "a meses sin intereses" tampoco: trae una sola fecha, y esas compras ya
     vienen repetidas en los cargos regulares. */
  function nu(L) {
    const todo = L.map(function (l) { return l.texto; }).join('\n');
    if (!/Nubank|Tarjeta de Cr[ée]dito Nu/.test(todo) || !/CARGOS, ABONOS Y COMPRAS REGULARES/.test(todo)) return null;

    const r = { banco: 'Nu', renglones: [] };
    const tj = todo.match(/N[úu]mero de tarjeta:\s*X{4}-X{4}-X{4}-(\d{4})/i);
    r.tarjeta4 = tj ? tj[1] : '';
    const FECHA = /(\d{2} [A-Z]{3} \d{4})/;

    L.forEach(function (l) {
      const t = l.texto;
      let m;
      if (!r.inicio && l.pagina === 1 && (m = t.match(/(\d{2} [A-Z]{3} \d{4}) al\b/))) r.inicio = fechaCorta(m[1]);
      if (!r.fin && (m = t.match(/Fecha de corte:\s*(\d{2} [A-Z]{3} \d{4})/))) r.fin = fechaCorta(m[1]);
      if (r.saldo === undefined && (m = t.match(/PAGO PARA NO GENERAR INTERESES\s*=\s*\$([\d,]+\.\d{2})/))) r.saldo = numero(m[1]);
      if (r.anterior === undefined && (m = t.match(/Adeudo del periodo anterior\s*=\s*\$([\d,]+\.\d{2})/))) r.anterior = numero(m[1]);

      const c = l.textos;
      if (c.length >= 4 && fechaCorta(c[0]) && fechaCorta(c[1]) && FECHA.test(c[0])) {
        const ult = c[c.length - 1].replace(/\s/g, '');
        const mm = ult.match(/^([+\-−])\$([\d,]+\.\d{2})$/);
        if (!mm) return;
        const desc = c.slice(2, c.length - 1).filter(function (x) { return !/^RFC:/i.test(x); })
                      .join(' ').replace(/\s*\|?\s*RFC:.*$/i, '').replace(/\s+/g, ' ').trim();
        r.renglones.push({ fecha: fechaCorta(c[0]), desc: desc,
                           monto: redondea(signo(mm[1]) * numero(mm[2])), moneda: 'MXN', original: null });
      }
    });

    if (!r.inicio || !r.fin || r.saldo === undefined) return null;
    if (r.anterior === undefined) r.anterior = 0;
    const suma = redondea(r.renglones.reduce(function (s, x) { return s + x.monto; }, 0));
    r.faltante = redondea(r.saldo - r.anterior - suma) || 0;
    r.cuadra = Math.abs(r.faltante) < 0.005;
    return r;
  }

  const LECTORES = [plata, nu];

  function leer(items) {
    const L = lineas(items);
    for (let i = 0; i < LECTORES.length; i++) {
      const r = LECTORES[i](L);
      if (r) return r;
    }
    return null;
  }

  /* Del PDF a los pedacitos de texto. `pdfjs` es la librería ya cargada. */
  async function itemsDePdf(pdfjs, bytes) {
    const doc = await pdfjs.getDocument({ data: bytes }).promise;
    const items = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const tc = await (await doc.getPage(p)).getTextContent();
      tc.items.forEach(function (it) {
        if (it.str) items.push({ page: p, str: it.str, x: it.transform[4], y: it.transform[5] });
      });
    }
    return items;
  }

  const api = { leer: leer, itemsDePdf: itemsDePdf, lineas: lineas, fechaCorta: fechaCorta, numero: numero };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.Estados = api;
})(typeof self !== 'undefined' ? self : this);
