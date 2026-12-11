"""Aggiunge il numero d'ordine in fondo a ogni calzino nei PDF di stampa GIÀ FATTI di un giorno (scheda Stampe del giorno).

Serve per i PDF generati prima del numero (o da un giro col codice vecchio): le immagini e il profilo colore restano
quelli del PDF, sopra ogni pagina si aggiunge solo il numero, specchiato, come fa ora mattino.py.
Le pagine si assegnano agli ordini rifacendo il conto del giro: ordini del PDF (numero nel nome, esclusi --problemi)
in ordine di arrivo, una pagina per pezzo, i calzini corti di DUE_PER_PAGINA a due per pagina.
Se il conto non torna con le pagine del PDF quel PDF NON si tocca.

  python numera_pdf.py --giorno 2026-12-11 --dal 2026-12-10T04:00:00Z --al 2026-12-11T04:01:00Z \
      --pdf "Ciucciami - 7909-7921.pdf" [--pdf ...] [--problemi CIC-7944 ...] [--prefisso prova-numeri]

Con --prefisso i PDF numerati vanno in <prefisso>/<giorno>/ (la scheda non li mostra), senza al posto di quelli del giorno.
Python 3.9: niente sintassi 3.10+.
"""
import argparse
import io
import re
import sys
from pathlib import Path

import requests
from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen import canvas

import libreria_calzini
import mattino as m


def pagine_attese(negozio, ordini, problemi):
    """[(numero, mezzo)] una voce per pezzo, come le mette in fila il giro; mezzo = calzino corto (due per pagina)."""
    voci = []
    for o in ordini:
        if o['name'] in problemi:
            continue
        for l in m.righe_ddt(o):
            if negozio in m.NEGOZI_DTF and m.capo_dtf(l):
                continue
            ha_file = m.url_file_stampa(l) or (libreria_calzini.e_calzino(negozio, l) and not libreria_calzini.personalizzata(l))
            if not ha_file:
                continue
            mezzo = any(t in l['title'].lower() for t in m.DUE_PER_PAGINA)
            voci += [(str(m.numero_ordine(o['name'])), mezzo)] * max(1, int(l['unfulfilledQuantity'] or 1))
    # Come accoppia(): i calzini corti a due a due, il secondo nella metà bassa della pagina del primo
    pagine, aperta = [], None
    for numero, mezzo in voci:
        if not mezzo:
            pagine.append([numero, None])
        elif aperta is None:
            aperta = len(pagine)
            pagine.append([numero, None])
        else:
            pagine[aperta][1] = numero
            aperta = None
    return pagine


def immagine_pagina(pagina):
    imgs = pagina.images
    if not imgs:
        raise RuntimeError('pagina senza immagine')
    return max(imgs, key=lambda x: x.image.size[0] * x.image.size[1]).image


def numera(dati_pdf, pagine):
    reader = PdfReader(io.BytesIO(dati_pdf))
    if len(reader.pages) != len(pagine):
        raise RuntimeError(f'{len(reader.pages)} pagine nel PDF, {len(pagine)} dal conto degli ordini')
    W, H = m.PAGINA_STAMPA
    sopra = io.BytesIO()
    c = canvas.Canvas(sopra, pagesize=m.PAGINA_STAMPA)
    colori = {}
    for pagina, (numero, sotto) in zip(reader.pages, pagine):
        chiave = tuple(sorted(str(x) for x in pagina['/Resources'].get('/XObject', {}).values()))
        if chiave not in colori:   # la stessa grafica ripetuta si legge una volta sola
            colori[chiave] = m.colori_numero(immagine_pagina(pagina))
        m.disegna_numeri(c, numero, sotto, colori[chiave])
        c.showPage()
    c.save()
    numeri = PdfReader(io.BytesIO(sopra.getvalue()))
    # Da un PDF letto di nuovo: leggere le immagini qui sopra le lascia decompresse nel lettore
    writer = PdfWriter(clone_from=PdfReader(io.BytesIO(dati_pdf)))
    for pagina, n in zip(writer.pages, numeri.pages):
        pagina.merge_page(n)
        pagina.compress_content_streams()
    writer.compress_identical_objects()   # il profilo colore una volta sola
    out = io.BytesIO()
    writer.write(out)
    if len(PdfReader(io.BytesIO(out.getvalue())).pages) != len(pagine):
        raise RuntimeError('PDF numerato con un numero di pagine diverso')
    return out.getvalue()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--giorno', required=True)
    ap.add_argument('--dal', required=True)
    ap.add_argument('--al', required=True)
    ap.add_argument('--pdf', action='append', required=True)
    ap.add_argument('--problemi', action='append', default=[])
    ap.add_argument('--prefisso', default='')
    ap.add_argument('--env', type=Path, default=m.QUI / '.env')
    args = ap.parse_args()
    m.carica_env(args.env)
    m.registra_font()
    negozi = {n['id']: n for n in m.dati_gestionale()['negozi']}
    negozio_di = {v: k for k, v in m.NEGOZI_FILE_STAMPA.items()}
    ordini = {}
    errori = 0
    for nome in args.pdf:
        try:
            r = re.match(r'^(.+?) - (\d+)(?:-(\d+))?\.pdf$', nome)
            i = negozio_di.get(r.group(1)) if r else None
            if i is None:
                raise RuntimeError('nome non riconosciuto')
            if i not in ordini:
                ordini[i] = sorted(m.Shopify(negozi[i]).ordini_da_stampare((args.dal, args.al)), key=lambda o: o['createdAt'])
            da, a = int(r.group(2)), int(r.group(3) or r.group(2))
            dentro = [o for o in ordini[i] if da <= m.numero_ordine(o['name']) <= a]
            pagine = pagine_attese(i, dentro, set(args.problemi))
            percorso = f'{args.giorno}/{nome}'
            dl = requests.get(m.chiama_file_mattino('scarica', percorso=percorso)['link'], timeout=(30, 1800))
            dl.raise_for_status()
            nuovo = numera(dl.content, pagine)
            dest = '/'.join(x for x in (args.prefisso.strip('/'), percorso) if x)
            link = m.chiama_file_mattino('carica', percorsi=[dest])['link'][dest]
            up = requests.put(link, data=nuovo, timeout=(30, 1800), headers={'Content-Type': 'application/pdf', 'x-upsert': 'true'})
            if not up.ok:
                raise RuntimeError(f'caricamento HTTP {up.status_code} {up.text[:120]}')
            print(f"   {nome}: " + ' '.join(x + (f'/{y}' if y else '') for x, y in pagine), flush=True)
            print(f'OK {nome}: {len(pagine)} pagine, {len(dl.content) // 1024 ** 2} → {len(nuovo) // 1024 ** 2} MB → {dest}', flush=True)
        except Exception as e:
            errori += 1
            print(f'NON TOCCATO {nome}: {type(e).__name__}: {str(e)[:200]}', flush=True)
    print(f'Fine: {len(args.pdf) - errori} numerati, {errori} non toccati', flush=True)
    return 1 if errori else 0


if __name__ == '__main__':
    sys.exit(main())
