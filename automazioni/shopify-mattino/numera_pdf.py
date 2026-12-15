"""Aggiunge il numero d'ordine in fondo a ogni calzino nei PDF di stampa GIÀ FATTI di un giorno (scheda Stampe del giorno).

Serve per i PDF generati prima del numero (o da un giro col codice vecchio): le immagini e il profilo colore restano
quelli del PDF, sopra ogni pagina si aggiunge solo il numero, specchiato, come fa ora mattino.py.
Le pagine si assegnano agli ordini rifacendo il conto del giro: ordini del PDF (numero nel nome, esclusi --problemi)
in ordine di arrivo, una pagina per pezzo, i calzini corti di DUE_PER_PAGINA a due per pagina.
Se il conto non torna con le pagine del PDF quel PDF NON si tocca.

  python numera_pdf.py --giorno 2026-12-11 --dal 2026-12-10T04:00:00Z --al 2026-12-11T04:01:00Z \
      --pdf "Ciucciami - 7909-7921.pdf" [--pdf ...] [--problemi CIC-7944 ...] [--prova]

Con --prova i PDF numerati vanno in prova-server/<giorno>/numerati/ (la scheda non li mostra), senza al posto di quelli del giorno.
Python 3.9: niente sintassi 3.10+.
"""
import argparse
import gc
import io
import re
import sys
import tempfile
from pathlib import Path

import requests
from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen import canvas

import libreria_calzini
import mattino as m
import nomi_bienjugado

SEGNO = '/CSNumerato'   # nei metadati del PDF numerato: non si numera due volte


def pagine_attese(negozio, ordini, problemi, dettaglio=None, righe_fuori=frozenset()):
    """[(numero, mezzo)] una voce per pezzo, come le mette in fila il giro; mezzo = calzino corto (due per pagina).
    righe_fuori: righe (m.nome_riga) che il giro ha lasciato fuori, es. calzino non nella libreria."""
    voci = []
    for o in ordini:
        if o['name'] in problemi:
            continue
        for l in m.righe_ddt(o):
            if negozio in m.NEGOZI_DTF and m.capo_dtf(l):
                continue
            ha_file = m.url_file_stampa(l) or (libreria_calzini.e_calzino(negozio, l) and not libreria_calzini.personalizzata(l)) \
                or (negozio == 'bienjugado' and nomi_bienjugado.nome_cliente(l))
            if dettaglio is not None:
                dettaglio.append(f"{o['name']} {o['createdAt']} | {l['title']} | {l['variantTitle']} | q{l['quantity']}/u{l['unfulfilledQuantity']} | "
                                 f"url={'s' if m.url_file_stampa(l) else 'n'} calz={libreria_calzini.e_calzino(negozio, l)} pers={libreria_calzini.personalizzata(l)}")
            if not ha_file or m.nome_riga(o, l) in righe_fuori:
                continue
            # Personalizzato (nome in basso): la metà bassa non è vuota e il giro lo mette su una pagina intera
            mezzo = any(t in l['title'].lower() for t in m.DUE_PER_PAGINA) and not libreria_calzini.personalizzata(l)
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


class GiaNumerato(Exception):
    pass


def numera(sorgente, destinazione, pagine):
    """Da file a file (i PDF arrivano a 170 MB: in memoria il server si ferma)."""
    reader = PdfReader(sorgente)
    info = reader.metadata or {}
    if info.get(SEGNO) or m.SEGNO_NUMERATO in str(info.get('/Keywords') or ''):   # numerato qui o già dal giro
        raise GiaNumerato()
    if len(reader.pages) != len(pagine):
        raise RuntimeError(f'{len(reader.pages)} pagine nel PDF, {len(pagine)} dal conto degli ordini')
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
    del reader   # leggere le immagini le lascia decompresse nel lettore
    gc.collect()
    numeri = PdfReader(io.BytesIO(sopra.getvalue()))
    writer = PdfWriter(clone_from=PdfReader(sorgente))
    for pagina, n in zip(writer.pages, numeri.pages):
        pagina.merge_page(n)
        pagina.compress_content_streams()
    writer.compress_identical_objects()   # il profilo colore una volta sola
    writer.add_metadata({SEGNO: '1'})
    with open(destinazione, 'wb') as f:
        writer.write(f)
    del writer
    gc.collect()
    if len(PdfReader(destinazione).pages) != len(pagine):
        raise RuntimeError('PDF numerato con un numero di pagine diverso')


def negozio_pdf(nome):
    """(negozio, primo, ultimo) dal nome di un PDF di stampa ("Ciucciami - 7909-7921.pdf"), None se non lo è."""
    r = re.match(r'^(.+?) - (\d+)(?:-(\d+))?\.pdf$', nome)
    i = {v: k for k, v in m.NEGOZI_FILE_STAMPA.items()}.get(r.group(1)) if r else None
    return (i, int(r.group(2)), int(r.group(3) or r.group(2))) if i else None


def numera_giorno(giorno, nomi_pdf, dal, al, problemi=(), anche=(), prova=False, scrivi=print, righe_fuori=frozenset()):
    """Numera i PDF di stampa del giorno nel gestionale. Torna (numerati, non toccati).
    anche: ordini fuori dalla fascia (rimandati del giro prima); prova: in prova-server/<giorno>/numerati/."""
    negozi = {n['id']: n for n in m.dati_gestionale()['negozi']}
    ordini = {}
    fatti, falliti = [], []
    for nome in nomi_pdf:
        try:
            chi = negozio_pdf(nome)
            if chi is None:
                raise RuntimeError('nome non riconosciuto')
            i, da, a = chi
            if i not in ordini:
                s = m.Shopify(negozi[i])
                trovati = s.ordini_da_stampare((dal, al))
                altri = [x for x in anche if x not in {o['name'] for o in trovati}]
                trovati += s.ordini_per_nome(altri) if altri else []
                # Solo quelli col tag del giro e pagati: gli altri non hanno file di stampa
                ordini[i] = sorted([o for o in trovati if m.TAG_AUTOMAZIONE in {t.lower() for t in o['tags']}
                                    and o['displayFinancialStatus'] in m.PAGAMENTI_DA_STAMPARE], key=lambda o: o['createdAt'])
            dentro = [o for o in ordini[i] if da <= m.numero_ordine(o['name']) <= a]
            dettaglio = []
            pagine = pagine_attese(i, dentro, set(problemi), dettaglio, set(righe_fuori))
            percorso = f'{giorno}/{nome}'
            dest = f'prova-server/{giorno}/numerati/{nome}' if prova else percorso
            with tempfile.TemporaryDirectory() as tmp:
                sorgente, nuovo = Path(tmp) / 'sorgente.pdf', Path(tmp) / 'numerato.pdf'
                with requests.get(m.chiama_file_mattino('scarica', percorso=percorso)['link'], timeout=(30, 1800), stream=True) as dl:
                    dl.raise_for_status()
                    with open(sorgente, 'wb') as f:
                        for pezzo in dl.iter_content(1 << 20):
                            f.write(pezzo)
                try:
                    numera(sorgente, nuovo, pagine)
                except GiaNumerato:
                    scrivi(f'Numeri: {nome} già numerato, lasciato com\'è')
                    fatti.append(nome)
                    continue
                except Exception:
                    scrivi('\n'.join(f'      {x}' for x in dettaglio))
                    raise
                link = m.chiama_file_mattino('carica', percorsi=[dest])['link'][dest]
                with open(nuovo, 'rb') as f:
                    up = requests.put(link, data=f, timeout=(30, 1800), headers={'Content-Type': 'application/pdf', 'x-upsert': 'true'})
                if not up.ok:
                    raise RuntimeError(f'caricamento HTTP {up.status_code} {up.text[:120]}')
                scrivi(f"Numeri: {nome}, {len(pagine)} pagine: " + ' '.join(x + (f'/{y}' if y else '') for x, y in pagine))
                fatti.append(nome)
            gc.collect()
        except Exception as e:
            falliti.append(nome)
            scrivi(f'ATTENZIONE: {nome} senza numeri, PDF non toccato ({type(e).__name__}: {str(e)[:200]})')
    return fatti, falliti


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--giorno', required=True)
    ap.add_argument('--dal', required=True)
    ap.add_argument('--al', required=True)
    ap.add_argument('--pdf', action='append', required=True)
    ap.add_argument('--problemi', action='append', default=[])
    ap.add_argument('--anche', action='append', default=[])
    ap.add_argument('--fuori', action='append', default=[], help='riga lasciata fuori dal giro, come nel riepilogo: "CIC-8038, Calzini - ... (Verde / L)"')
    ap.add_argument('--prova', action='store_true', help='i PDF numerati in prova-server/<giorno>/numerati/, la scheda non li mostra')
    ap.add_argument('--env', type=Path, default=m.QUI / '.env')
    args = ap.parse_args()
    m.carica_env(args.env)
    m.registra_font()
    fatti, falliti = numera_giorno(args.giorno, args.pdf, args.dal, args.al, args.problemi, args.anche, args.prova,
                                   lambda t: print(t, flush=True), set(args.fuori))
    print(f'Fine: {len(fatti)} numerati, {len(falliti)} non toccati', flush=True)
    return 0   # mai 1: il servizio lanciato una volta sola ripartirebbe da capo


if __name__ == '__main__':
    sys.exit(main())
