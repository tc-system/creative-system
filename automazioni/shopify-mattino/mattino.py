#!/usr/bin/env python3
"""Automazione del mattino: cartella del giorno, PDF dei DDT, file di stampa di Ciucciami e Box Factory Lab, tag "stampato".

Senza --applica è una prova: crea i PDF ma non scrive nulla su Shopify.
Il tag si mette solo dopo aver riaperto e controllato i PDF salvati.

Uso:  python mattino.py --cartella "/Users/Shared/Creative System" [--applica] [--env percorso/.env]
Esce con codice 1 se qualcosa non è andato: il registro dice cosa, e ogni DDT ha il suo problema scritto in cima.
"""
import argparse
import datetime as dt
import hashlib
import io
import json
import os
import re
import shutil
import sys
import tempfile
import time
import traceback
from pathlib import Path
from zoneinfo import ZoneInfo

import requests
from PIL import Image, ImageCms
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DecodedStreamObject, DictionaryObject, NameObject, NumberObject, TextStringObject
from reportlab import rl_config
from reportlab.graphics.barcode.code128 import Code128
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import cm
from reportlab.lib.utils import ImageReader, simpleSplit
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

import bello
import libreria_calzini
import nomi_bienjugado

API = '2026-10'
ROMA = ZoneInfo('Europe/Rome')
QUI = Path(__file__).parent
MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre']

# Il tag dell'automazione è diverso da quello manuale, così si distinguono. Nessuno dei due va ristampato
TAG_AUTOMAZIONE = 'auto-stampato'
TAG_GIA_STAMPATI = {'stampato', TAG_AUTOMAZIONE}
# Negozi con il PDF dei file di stampa (uno per negozio, "<nome> - 6373-6425.pdf").
# Tutti usano Customily con file 23x43. Asteroidi arriverà dopo averlo studiato
NEGOZI_FILE_STAMPA = {'ciucciamilcalzino': 'Ciucciami', 'boxfactorylab': 'Box Factory Lab', 'bienjugado': 'Bienjugado'}
# Bienjugado vende anche t-shirt, felpe e calzini non stampati: tra le "righe senza file" vanno solo
# i calzini da stampare (es. i Fun, non ancora su Customily)
SENZA_FILE_SOLO = {'bienjugado': 'Calzini Padel'}
# Box Factory Lab: il file serve solo a calzini, polsini e patch personalizzate (le t-shirt vanno nei fogli DTF).
# Tutto il resto (Ronin Tape, patch ricamate...) non ha file e non va nel riepilogo
BFL_CON_FILE = ('calzin', 'calze', 'polsin')
# Negozi con i fogli DTF delle t-shirt (grafica, nome, bandiera), fatti da dtf.py con la libreria nella cartella condivisa
NEGOZI_DTF = {'boxfactorylab': 'Box Factory Lab'}
# DDT tutti in un PDF solo per giorno («Box Factory Lab - DDT 2301-2340.pdf»), calzini e non insieme, in ordine
# di numero: niente DDT accanto a ogni PDF di stampa né «DDT altri ordini» (richiesta utente 2026-12-23)
NEGOZI_DDT_UNICO = {'boxfactorylab', 'bienjugado'}
# Cartella della libreria DTF dentro "Creative System": la pulizia della domenica non la tocca mai
CARTELLA_PROTETTA = 'Box Factory Lab DTF'
ATTR_FILE_STAMPA = '_customily-production-url'
# Calzini Bienjugado Fun senza "Stampa Nome": Customily non fa il file, si usa quello generato da noi
# (<cartella>/<grafica>/<colore>.png, 23x43). Solo sul Mac in sede, dove il NAS è collegato
CARTELLA_STAMPA_FUN = '~/NAS/DATI/Bienjugado/abbigliamento sito/calzini/Fun/customily/stampa'   # CS_STAMPA_FUN per cambiarla
PREFISSO_FUN = 'Calzini Padel Fun - '
PAGINA_STAMPA = (23 * cm, 43 * cm)
MAIL_VECCHIA_DOPO_MINUTI = 30
# Solo gli ordini pagati hanno file di stampa e tag. Gli altri finiscono lo stesso nel PDF dei DDT,
# con la fascia "ORDINE NON PAGATO", una volta sola: tornano, come ordini normali, quando vengono pagati
PAGAMENTI_DA_STAMPARE = {'PAID', 'PARTIALLY_REFUNDED'}
STATI_PAGAMENTO = {'PENDING': 'in sospeso', 'AUTHORIZED': 'autorizzato, non incassato', 'PARTIALLY_PAID': 'pagato in parte',
                   'REFUNDED': 'rimborsato', 'VOIDED': 'annullato', 'EXPIRED': 'scaduto', 'UNPAID': 'non pagato'}
# Customily genera il file qualche tempo dopo l'ordine: entro queste ore un file mancante non è un problema
ORE_ATTESA_FILE = 6
# Un ordine non passa MAI al giorno dopo (richiesta utente 2026-12-21). Il file di Customily arriva in ritardo sugli ordini
# appena fatti: il giro lo aspetta, poi riprova, poi usa la libreria dei calzini. Quello che manca ancora si riprova
# da solo la mattina stessa (recupera) ed esce in "<negozio> - Calzini recuperati.pdf"
MINUTI_ATTESA_FILE = 20      # il controllo delle 5:30 (sql/automazione-mattino-esito.sql) deve trovare il giro finito
TENTATIVI = 4
MINUTI_TRA_RECUPERI = 5
ORE_RECUPERO = 4
RECUPERATI = 'Calzini recuperati'
# Campi di servizio da non stampare sul DDT: tutti gli altri restano visibili, così non si perde nulla.
# Il nome da stampare, la sua posizione e i loghi non sono in questi elenchi.
CAMPI_NASCOSTI = {'stampa nome', 'stampe', 'cosa vuoi personalizzare?', 'quante bandiere vuoi stampare?'}
INIZIO_CAMPI_NASCOSTI = ('stampa nome (', 'stampa nome alto (', 'stampa nome basso (', 'stampa logo ', 'stampa bandiera (', 'scegli il font', 'image-swatches')

ORDINI_DA_STAMPARE = 'query($after:String){orders(first:100,after:$after,sortKey:CREATED_AT,query:"fulfillment_status:unfulfilled -status:cancelled -tag:stampato -tag:auto-stampato"){pageInfo{hasNextPage endCursor}nodes{id}}}'
# Rigenerazione di un giorno già fatto: gli ordini col tag dell'automazione creati nella fascia del giro
ORDINI_GIA_STAMPATI = 'query($after:String,$q:String!){orders(first:100,after:$after,sortKey:CREATED_AT,query:$q){pageInfo{hasNextPage endCursor}nodes{id}}}'
ORDINE = '''query($id:ID!){order(id:$id){
  id name createdAt cancelledAt tags displayFulfillmentStatus displayFinancialStatus note
  shippingAddress{name company address1 address2 zip city provinceCode country countryCodeV2}
  billingAddress{name company address1 address2 zip city provinceCode country countryCodeV2}
  lineItems(first:100){nodes{title variantTitle quantity unfulfilledQuantity requiresShipping
    image{url(transform:{maxWidth:160})} customAttributes{key value} variant{selectedOptions{name value}} product{handle}}}
}}'''
# Bienjugado: sul DDT le righe dell'articolo sono ricomposte (modello, uomo/donna, tessuto, colore, taglia, grafica, nome)
# e servono le opzioni della variante e i tag del prodotto
NEGOZI_DDT_ARTICOLI = {'bienjugado'}
# Bienjugado e Box Factory Lab: articoli in ordine di tipo (t-shirt, short, felpe, pantaloni, resto, calzini)
# e una casella da spuntare accanto alla quantità
NEGOZI_DDT_ORDINATI = {'bienjugado', 'boxfactorylab'}
ORDINE_ARTICOLI = ORDINE.replace('product{handle}', 'product{handle tags productType}')
NEGOZIO = '{shop{name contactEmail primaryDomain{host} billingAddress{address1 address2 zip city provinceCode country countryCodeV2}} currentAppInstallation{accessScopes{handle}}}'
AGGIUNGI_TAG = 'mutation($id:ID!,$tags:[String!]!){tagsAdd(id:$id,tags:$tags){userErrors{message}}}'


def leggi_data(testo):
    """Data ISO di Shopify o Supabase. Python 3.9 non accetta la Z né decimali di lunghezza variabile."""
    testo = testo.replace('Z', '+00:00')
    m = re.match(r'(.*?)(\.\d+)?([+-]\d\d:\d\d)$', testo)
    decimali = (m.group(2) or '.0')[1:].ljust(6, '0')[:6]
    return dt.datetime.fromisoformat(f'{m.group(1)}.{decimali}{m.group(3)}')


def carica_env(percorso):
    if percorso.exists():
        for riga in percorso.read_text().splitlines():
            if '=' in riga and not riga.lstrip().startswith('#'):
                k, v = riga.split('=', 1)
                os.environ.setdefault(k.strip(), v.strip())
    mancanti = [k for k in ('CS_SUPABASE_URL', 'CS_ANON_KEY', 'CS_AUTOMAZIONE_KEY') if not os.environ.get(k)]
    if mancanti:
        sys.exit(f'Mancano le impostazioni: {", ".join(mancanti)}')


def chiama_gestionale(funzione, **parametri):
    r = requests.post(f"{os.environ['CS_SUPABASE_URL']}/rest/v1/rpc/{funzione}",
                      headers={'apikey': os.environ['CS_ANON_KEY'], 'Content-Type': 'application/json'},
                      json={'p_chiave': os.environ['CS_AUTOMAZIONE_KEY'], **parametri}, timeout=120)
    r.raise_for_status()
    d = r.json()
    if not d.get('success'):
        raise RuntimeError(d.get('error') or 'Gestionale non raggiungibile')
    return d


def chiama_file_mattino(azione, **parametri):
    """Funzione file-mattino: link di caricamento e pulizia dei file nella scheda "File del mattino"."""
    r = requests.post(f"{os.environ['CS_SUPABASE_URL']}/functions/v1/file-mattino",
                      headers={'apikey': os.environ['CS_ANON_KEY'], 'Content-Type': 'application/json'},
                      json={'chiave': os.environ['CS_AUTOMAZIONE_KEY'], 'azione': azione, **parametri}, timeout=120)
    d = r.json() if r.headers.get('content-type', '').startswith('application/json') else {}
    if not r.ok or not d.get('success'):
        raise RuntimeError(d.get('error') or f'HTTP {r.status_code}')
    return d


def carica_nel_gestionale(cartella, reg, solo=None):
    """Copia la cartella del giorno (con la sottocartella DTF) nella scheda "File del mattino".
    I file restano anche qui: se il caricamento non riesce si stampa come sempre dalla cartella condivisa.
    solo: carica soltanto questi file, gli altri nel gestionale non si toccano."""
    file = sorted(p for p in cartella.rglob('*') if p.is_file() and not p.name.startswith('.') and p.suffix != '.part')
    if solo is not None:
        file = [p for p in file if p in solo]
    if not file:
        return []
    # Mattine di prova del server: in prova-server/, che la scheda non mostra
    prefisso = os.environ.get('CS_PREFISSO_GESTIONALE', '').strip('/')
    percorso = {p: '/'.join(x for x in (prefisso, p.relative_to(cartella.parent).as_posix()) if x) for p in file}
    link = chiama_file_mattino('carica', percorsi=list(percorso.values()))['link']
    falliti = []
    for p in file:
        try:
            with p.open('rb') as f:
                r = requests.put(link[percorso[p]], data=f, timeout=(30, 1800),
                                 headers={'Content-Type': CONTENT_TYPE.get(p.suffix.lower(), 'application/octet-stream'), 'x-upsert': 'true'})
            if not r.ok:
                raise RuntimeError(f'HTTP {r.status_code} {r.text[:120]}')
        except Exception as e:
            falliti.append(f'{p.name} ({type(e).__name__}: {str(e)[:120]})')
    reg.scrivi(f"File del mattino nel gestionale: {len(file) - len(falliti)} di {len(file)} caricati")
    return falliti


ORDINI_SITI = '1 - Ordini sito'   # con l'1 davanti (come K1), le altre cartelle senza numero
NOMI_ORDINI_SITI = ('ordini sito', 'ordini siti')


def cartella_ordini_siti(reg):
    """Cartellina dei fogli DTF in "1. Stampare" sul NAS (CS_CARTELLA_STAMPARE, solo sul Mac in sede).
    Va bene anche con un numero davanti; se manca si crea.
    None se la variabile non c'è (server) o il NAS non è collegato."""
    radice = os.environ.get('CS_CARTELLA_STAMPARE')
    if not radice:
        return None
    radice = Path(radice).expanduser()
    try:
        if not radice.is_dir():
            reg.scrivi(f'ATTENZIONE: "{radice}" non raggiungibile')
            return None
        for p in radice.iterdir():
            if p.is_dir() and re.sub(r'^\d{1,3}\s*-\s*', '', p.name).strip().lower() in NOMI_ORDINI_SITI:
                return p
        p = radice / ORDINI_SITI
        p.mkdir()
        return p
    except OSError as e:   # es. macOS nega il NAS al servizio delle 5: i fogli restano nella cartella del giorno
        reg.scrivi(f'ATTENZIONE: "{radice}" non accessibile ({type(e).__name__}: {e.strerror or e})')
        return None


def scarica_libreria(base, reg):
    """Server del mattino: copia la libreria DTF dal gestionale (bucket dtf-libreria) nella cartella locale,
    scaricando solo i file nuovi o cambiati e togliendo quelli spariti. Sul Mac in sede non serve."""
    remoti = chiama_file_mattino('libreria')['file']
    base.mkdir(parents=True, exist_ok=True)
    scaricati = 0
    for f in remoti:
        dest = base / f['percorso']
        data = leggi_data(f['data']).timestamp() if f.get('data') else 0
        if dest.is_file() and dest.stat().st_size == f['peso'] and dest.stat().st_mtime >= data:
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(dest.name + '.part')
        with requests.get(f['link'], stream=True, timeout=(30, 600)) as g:
            g.raise_for_status()
            with tmp.open('wb') as out:
                for pezzo in g.iter_content(1024 * 1024):
                    out.write(pezzo)
        tmp.rename(dest)
        scaricati += 1
    nomi = {f['percorso'] for f in remoti}
    tolti = 0
    for p in base.rglob('*'):
        if p.is_file() and p.relative_to(base).as_posix() not in nomi:
            p.unlink()
            tolti += 1
    reg.scrivi(f"Libreria DTF dal gestionale: {len(remoti)} file, {scaricati} scaricati, {tolti} tolti")


CONTENT_TYPE = {'.json': 'application/json', '.pdf': 'application/pdf', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.jpg': 'image/jpeg', '.png': 'image/png'}


class Registro:
    """Scrive l'output sia nel file di registro sia nella scheda Automazioni del Centro di controllo.
    Se il gestionale non risponde il lavoro continua: il registro è un di più, l'allarme lo dà il controllo delle 5:30."""

    def __init__(self, nome):
        self.righe, self.id = [], None
        try:
            self.id = chiama_gestionale('tc_automazione_inizio', p_nome=nome)['id']
        except Exception as e:
            print(f'Registro non disponibile: {e}', file=sys.stderr)

    def scrivi(self, testo):
        print(testo, flush=True)
        self.righe.append(testo)

    def chiudi(self, stato, riepilogo=None):
        if self.id is None:
            return
        try:
            chiama_gestionale('tc_automazione_fine', p_id=self.id, p_stato=stato, p_riepilogo=riepilogo, p_output='\n'.join(self.righe))
        except Exception as e:
            print(f'Registro non aggiornato: {e}', file=sys.stderr)


def dati_gestionale():
    return chiama_gestionale('tc_mattino_dati')


def invia_esito(ok, negozi, messaggio=None):
    return chiama_gestionale('tc_mattino_esito', p_ok=ok, p_negozi=negozi, p_messaggio=messaggio)


class Shopify:
    def __init__(self, negozio):
        if not negozio.get('token'):
            raise RuntimeError('token mancante')
        self.url = f"https://{negozio['dominio']}/admin/api/{API}/graphql.json"
        self.headers = {'Content-Type': 'application/json', 'X-Shopify-Access-Token': negozio['token']}
        self.ordine = ORDINE_ARTICOLI if negozio.get('id') in NEGOZI_DDT_ARTICOLI | NEGOZI_DDT_ORDINATI else ORDINE

    def chiama(self, query, **variabili):
        for tentativo in range(6):
            r = requests.post(self.url, headers=self.headers, json={'query': query, 'variables': variabili}, timeout=60)
            if r.status_code == 429 or r.status_code >= 500:
                time.sleep(2 ** tentativo)
                continue
            r.raise_for_status()
            d = r.json()
            if any((e.get('extensions') or {}).get('code') == 'THROTTLED' for e in d.get('errors', [])):
                time.sleep(2 ** tentativo)
                continue
            if d.get('errors'):
                raise RuntimeError(d['errors'][0].get('message', 'errore Shopify'))
            return d['data']
        raise RuntimeError('Shopify non risponde')

    def ordini_da_stampare(self, fascia=None):
        ordini, dopo = [], None
        while True:
            if fascia:
                q = f"tag:{TAG_AUTOMAZIONE} -status:cancelled created_at:>='{fascia[0]}' created_at:<'{fascia[1]}'"
                pagina = self.chiama(ORDINI_GIA_STAMPATI, after=dopo, q=q)['orders']
            else:
                pagina = self.chiama(ORDINI_DA_STAMPARE, after=dopo)['orders']
            for n in pagina['nodes']:
                o = self.chiama(self.ordine, id=n['id'])['order']
                if fascia:
                    # Come erano al giro: anche se nel frattempo sono stati evasi, tutte le righe da spedire
                    if o and not o['cancelledAt'] and TAG_AUTOMAZIONE in {t.lower() for t in o['tags']}:
                        for l in o['lineItems']['nodes']:
                            l['unfulfilledQuantity'] = l['quantity']
                        ordini.append(o)
                    continue
                # Il filtro di Shopify non basta: si ricontrolla ordine per ordine prima di stampare
                if (o and not o['cancelledAt'] and o['displayFulfillmentStatus'] == 'UNFULFILLED'
                        and not TAG_GIA_STAMPATI & {t.lower() for t in o['tags']}):
                    ordini.append(o)
            if not pagina['pageInfo']['hasNextPage']:
                return ordini
            dopo = pagina['pageInfo']['endCursor']

    def ordini_per_nome(self, nomi):
        """Ordini precisi (rimandati del giro prima, non pagati), come in una rigenerazione: tutte le righe da spedire."""
        ordini = []
        for nome in nomi:
            pagina = self.chiama(ORDINI_GIA_STAMPATI, after=None, q=f'name:{nome} -status:cancelled')['orders']
            for n in pagina['nodes']:
                o = self.chiama(self.ordine, id=n['id'])['order']
                if o and not o['cancelledAt'] and o['name'] == nome:
                    for l in o['lineItems']['nodes']:
                        l['unfulfilledQuantity'] = l['quantity']
                    ordini.append(o)
        return ordini


# ── Disegno ──

def registra_font():
    pdfmetrics.registerFont(TTFont('Noto', QUI / 'fonts' / 'NotoSans-Regular.ttf'))
    pdfmetrics.registerFont(TTFont('NotoB', QUI / 'fonts' / 'NotoSans-Bold.ttf'))


def data_lunga(d):
    return f'{d.day} {MESI[d.month - 1]} {d.year}'


def indirizzo(a):
    if not a:
        return []
    citta = ' '.join(x for x in (a.get('zip'), a.get('city'), a.get('provinceCode')) if x)
    paese = 'Italia' if a.get('countryCodeV2') == 'IT' else a.get('country')
    return [x for x in (a.get('name'), a.get('company'), a.get('address1'), a.get('address2'), citta, paese) if x]


def miniatura(url, cache):
    if not url:
        return None
    if url not in cache:
        try:
            r = requests.get(url, timeout=30)
            r.raise_for_status()
            im = Image.open(io.BytesIO(r.content)).convert('RGBA')
            fondo = Image.new('RGB', im.size, 'white')
            fondo.paste(im, mask=im.getchannel('A'))
            b = io.BytesIO()
            fondo.save(b, 'JPEG', quality=85)
            b.seek(0)
            cache[url] = ImageReader(b)
        except Exception:
            cache[url] = None   # La miniatura è un di più: senza si stampa lo stesso
    return cache[url]


def e_aggiunta(l):
    """Riga di servizio del prodotto principale, come "Stampa Nome": il documento di Shopify non la mostra."""
    return l['title'] == 'Stampa Nome' or any(a['key'].startswith(('_gpo_parent', '_customily-upsell-id')) for a in l['customAttributes'])


def nome_non_pagato(l, righe):
    """Il nome scritto dal cliente se è rimasto sul calzino senza "Stampa Nome" pagato, altrimenti None.
    Customily tiene i nomi ("Stampa 1", "Stampa 2") e li mette nel file anche quando il cliente toglie l'opzione
    da 2 € (CIC-8889, 2026-12-23). Pagato = "Stampa Nome (...)" acceso o la riga "Stampa Nome" con lo stesso codice."""
    attr = {a['key']: (a['value'] or '').strip() for a in l['customAttributes']}
    codice = attr.get('_customily-upsell-main-id')
    if not codice:
        return None
    if any(k.lower().startswith('stampa nome') and v.lower() not in ('', 'off', 'no', 'false') for k, v in attr.items()):
        return None
    if any(a['key'] == '_customily-upsell-id' and a['value'] == codice for r in righe for a in r['customAttributes']):
        return None
    nomi = list(dict.fromkeys(v for k, v in attr.items() if re.fullmatch(r'stampa \d+', k.strip().lower()) and v))
    return ' / '.join(nomi) or None


def righe_ddt(o):
    return [l for l in o['lineItems']['nodes'] if l['requiresShipping'] and l['unfulfilledQuantity'] > 0 and not e_aggiunta(l)]


# Il primo gruppo che trova una sua parola nel titolo (poi nel tipo di prodotto, poi nei tag) decide il posto.
# Calzini e short prima di t-shirt e pantaloni: "Calzini T-shirt Fun" e "pantaloncini" non si confondono.
GRUPPI_ARTICOLI = [(5, ('calzin', 'calza', 'calze', 'sock')),
                   (1, ('short', 'pantaloncin', 'bermuda')),
                   (2, ('felp', 'hoodie', 'sweatshirt', 'crewneck')),
                   (3, ('pantalon', 'jogger', 'trouser', 'pants', 'leggings')),
                   (0, ('t shirt', 'tshirt', 'tee', 'maglietta', 'magliett'))]
POSTO_RESTO = 4


def posto_articolo(l):
    """0 t-shirt, 1 short, 2 felpe, 3 pantaloni, 4 tutto il resto, 5 calzini."""
    prodotto = l.get('product') or {}
    for testo in (l['title'], prodotto.get('productType'), ' '.join(prodotto.get('tags') or [])):
        parole = f" {re.sub(r'[^a-z0-9]+', ' ', (testo or '').lower())} "
        for posto, chiavi in GRUPPI_ARTICOLI:
            if any(f' {k}' in parole for k in chiavi):
                return posto
    return POSTO_RESTO


def attributi_visibili(l):
    def visibile(a):
        k = a['key'].strip().lower()
        return not k.startswith('_') and k not in CAMPI_NASCOSTI and not k.startswith(INIZIO_CAMPI_NASCOSTI)
    return [a for a in l['customAttributes'] if visibile(a)]


def patch_ricamata(titolo):
    """Le patch ricamate non hanno file di produzione: solo le "personalizzate" ne hanno bisogno."""
    t = ' '.join(titolo.lower().split())
    return t.startswith('patch') and 'personalizzat' not in t


def serve_file(negozio, titolo):
    """La riga, senza file, va nel riepilogo "file non generati" solo se quel prodotto un file lo deve avere."""
    t = ' '.join(titolo.lower().split())
    if negozio == 'boxfactorylab':
        return any(x in t for x in BFL_CON_FILE) or (t.startswith('patch') and 'personalizzat' in t)
    return titolo.startswith(SENZA_FILE_SOLO.get(negozio, '')) and not patch_ricamata(titolo)


def nome_riga(o, l):
    """"CIC-8038, Calzini - ... (Verde / L) x2": come la riga compare nel riepilogo del giro."""
    variante = l.get('variantTitle') if l.get('variantTitle') not in (None, '', 'Default Title') else ''
    return f"{o['name']}, {l['title']}" + (f" ({variante})" if variante else '') \
        + (f" x{l['unfulfilledQuantity']}" if l['unfulfilledQuantity'] > 1 else '')


# Righe che il giro lascia fuori dai PDF di stampa (il resto dell'ordine si stampa) e ordini lasciati fuori del tutto
MOTIVI_RIGA_FUORI = ('non è nella libreria dei calzini', 'prodotto non più su Shopify', 'nome non composto')


def fuori_dal_giro(output):
    """Dal registro di un giro: (righe senza pagina come nome_riga, ordini senza nessuna pagina per un file non riuscito)."""
    righe = set(re.findall(r'^\[ \] (.+?): (?:' + '|'.join(map(re.escape, MOTIVI_RIGA_FUORI)) + ')', output or '', re.M))
    ordini = set(re.findall(r'^ATTENZIONE: (\S+?), .*?: file di stampa non riuscito', output or '', re.M))
    return righe, ordini


def senza_file_motivo(o, l, motivo=None):
    """Riga del riepilogo per un file non prodotto: ordine, prodotto, perché e (se c'è) la personalizzazione."""
    if motivo:
        pass   # dato da chi chiama (es. calzino che non è nella libreria)
    elif any(a['key'].startswith('_customily') for a in l['customAttributes']):
        motivo = 'Customily non ha dato il file di produzione'
    else:
        motivo = 'prodotto senza file automatico (non è su Customily), da preparare a mano'
    testo = f"{nome_riga(o, l)}: {motivo}"
    # I link (loghi caricati dal cliente) non si leggono su carta: basta sapere che c'è il file
    pers = [f"{a['key'].strip()}: {'file caricato dal cliente' if e_link(a['value']) else ' '.join(a['value'].split())}"
            for a in attributi_visibili(l) if (a['value'] or '').strip()]
    return testo + (f". Personalizzazione: {'; '.join(pers)}" if pers else '')


def e_link(valore):
    return (valore or '').startswith(('http://', 'https://'))


def scarica_logo(url, cache):
    """Il logo caricato dal cliente: None se non è un'immagine leggibile."""
    if url not in cache:
        try:
            r = requests.get(url, timeout=30)
            r.raise_for_status()
            im = Image.open(io.BytesIO(r.content)).convert('RGBA')
            im.thumbnail((400, 400))
            fondo = Image.new('RGB', im.size, 'white')
            fondo.paste(im, mask=im.getchannel('A'))
            b = io.BytesIO()
            fondo.save(b, 'JPEG', quality=85)
            b.seek(0)
            cache[url] = ImageReader(b)
        except Exception:
            cache[url] = None
    return cache[url]


CORPO = 9.25


def stato_pagamento(o):
    s = o['displayFinancialStatus']
    return STATI_PAGAMENTO.get(s, s.lower().replace('_', ' '))


def nota(o):
    return (o.get('note') or '').strip()


def disegna_nota(c, o, SX, DX, y):
    """Nota del cliente in un riquadro sotto gli indirizzi, ben visibile. Ritorna la nuova y."""
    testo = nota(o)
    if not testo:
        return y
    righe = [x for r in testo.splitlines() for x in (simpleSplit(r, 'NotoB', CORPO, DX - SX - 20) or [''])]
    if len(righe) > 14:
        righe = righe[:13] + ["... la nota continua sull'ordine"]
    alto = 26 + len(righe) * 14
    y -= 12
    c.setLineWidth(1.6)
    c.rect(SX, y - alto, DX - SX, alto, stroke=1, fill=0)
    c.setFont('NotoB', 7.5)
    c.drawString(SX + 10, y - 14, 'NOTE DEL CLIENTE')
    c.setFont('NotoB', CORPO)
    for i, r in enumerate(righe):
        c.drawString(SX + 10, y - 30 - i * 14, r)
    c.setFont('Noto', CORPO)
    return y - alto


CELESTE, ROSA, EVIDENZIATORE = (0.62, 0.84, 0.97), (0.98, 0.74, 0.86), (1, 0.95, 0.62)
CHIAVI_NOME = ('testo da stampare', 'riga superiore', 'riga inferiore')
CHIAVE_POSIZIONE = 'dove vuoi stampare il nome?'


def semplice(testo):
    """Riga di testo normale: pezzi (testo, font, sfondo) e sfondo dell'intera riga."""
    return ([(testo, 'Noto', None)], None)


def righe_articolo(l):
    """Bienjugado. Riga 1: modello, tessuto e UOMO/DONNA in celeste o rosa. Riga 2: colore in grassetto, taglia.
    Riga 3: grafica. Riga 4: nome da stampare e dove, tutta evidenziata. Poi gli altri campi (es. bandiera).
    Ritorna le righe e i campi personalizzati già usati."""
    opz = {x['name'].strip().lower(): x['value'].strip() for x in ((l.get('variant') or {}).get('selectedOptions') or [])}
    if not opz and l.get('variantTitle'):
        opz = {'variante': l['variantTitle']}
    modello, _, suffisso = l['title'].partition(' - ')
    parole = modello.split()
    genere = next((w.upper() for w in parole if w.lower() in ('uomo', 'donna')), None)
    if genere:
        modello = ' '.join(w for w in parole if w.lower() not in ('uomo', 'donna'))
    else:
        tag = {t.strip().lower() for t in ((l.get('product') or {}).get('tags') or [])}
        genere = 'UOMO' if 'uomo' in tag and 'donna' not in tag else 'DONNA' if 'donna' in tag and 'uomo' not in tag else None
    # Col colore tra le opzioni il pezzo dopo il trattino è la grafica, altrimenti è il colore del capo ("Second Skin - Navy")
    colore = opz.pop('colore', None)
    grafica = suffisso.strip()
    if not colore and grafica:
        colore, grafica = grafica, ''
    stampa = opz.pop('colore stampa', None) or opz.pop('stampa', None)
    if stampa:
        grafica = f"{grafica} - stampa {stampa}" if grafica else f"Stampa {stampa}"
    tessuto = opz.pop('materiale', None) or opz.pop('tessuto', None)
    taglia = opz.pop('taglia', None)

    righe = []
    pezzi = [(modello, 'Noto', None)]
    if tessuto:
        pezzi.append((f" - {tessuto}", 'Noto', None))
    if genere:
        pezzi += [(' ', 'Noto', None), (genere, 'NotoB', CELESTE if genere == 'UOMO' else ROSA)]
    righe.append((pezzi, None))
    pezzi = []
    for testo, font in ((opz.pop('stile', None), 'Noto'), (colore, 'NotoB'), (taglia, 'Noto')):
        if testo:
            pezzi += [(' - ', 'Noto', None)] * bool(pezzi) + [(testo, font, None)]
    for k, v in opz.items():   # opzioni mai viste: si scrivono lo stesso
        pezzi += [(' - ', 'Noto', None)] * bool(pezzi) + [(f"{k.capitalize()} {v}", 'Noto', None)]
    if pezzi:
        righe.append((pezzi, None))
    if grafica:
        righe.append(semplice(grafica))
    nomi = [a for a in attributi_visibili(l) if a['key'].strip().lower() in CHIAVI_NOME and a['value'].strip()]
    dove = [a for a in attributi_visibili(l) if a['key'].strip().lower() == CHIAVE_POSIZIONE and a['value'].strip()]
    if not nomi:
        return righe, set()
    pezzi = [(' / '.join(a['value'].strip() for a in nomi), 'NotoB', None)]
    if dove:
        pezzi.append((f" ({dove[0]['value'].strip()})", 'Noto', None))
    righe.append((pezzi, EVIDENZIATORE))
    return righe, {a['key'] for a in nomi + dove}


def disegna_flash_sale(c, sotto, sopra):
    """Prodotto Flash Sale: riquadro rosso attorno alla riga e saetta prima della foto (richiesta utente 2026-12-17)."""
    c.saveState()
    c.setStrokeColorRGB(0.9, 0.1, 0.05)
    c.setLineWidth(1.8)
    c.roundRect(58, sotto, 463, sopra - sotto, 5, stroke=1, fill=0)
    c.setFillColorRGB(0.9, 0.1, 0.05)
    x, y = 64, (sopra + sotto) / 2 - 15
    punti = [(3, 30), (18, 30), (13, 18.5), (21, 18.5), (4, 0), (8.5, 13), (0, 13)]
    saetta = c.beginPath()
    saetta.moveTo(x + punti[0][0], y + punti[0][1])
    for a, b in punti[1:]:
        saetta.lineTo(x + a, y + b)
    saetta.close()
    c.drawPath(saetta, stroke=0, fill=1)
    c.restoreState()


# Scorte dei calzini (richiesta utente 2026-12-19, sql/mattino-scorte.sql): i calzini del foglio «Tutti i calzini» già
# stampati si prendono dalla scorta e non vanno nei file di stampa. Gli ordini con calzini dalla scorta o della Flash Sale
# hanno il loro DDT («Ciucciami - Flash Sale e scorte DDT.pdf») e accanto il PDF dei soli calzini da stampare
NEGOZIO_SCORTE = 'ciucciamilcalzino'
TAGLIE_SCORTA = ('XS', 'S', 'M', 'L', 'XL')
SPECIALI = 'Flash Sale e scorte'


def taglia_scorta(l):
    for x in (l.get('variant') or {}).get('selectedOptions') or []:
        v = x['value'].strip().upper()
        if v in TAGLIE_SCORTA:
            return v
    return None


def ordine_speciale(o):
    """Ordine con prodotti Flash Sale o con calzini presi dalla scorta."""
    return any(libreria_calzini.e_flash_sale(l) or l.get('_scorta') for l in righe_ddt(o))


def disegna_scorta(c, sotto, sopra, testo):
    """Calzino preso dalla scorta: riquadro verde attorno alla riga e la scritta SCORTA in alto a destra."""
    c.saveState()
    c.setStrokeColorRGB(0.05, 0.55, 0.25)
    c.setFillColorRGB(0.05, 0.55, 0.25)
    c.setLineWidth(1.8)
    c.roundRect(58, sotto, 463, sopra - sotto, 5, stroke=1, fill=0)
    c.setFont('NotoB', 8)
    largo = c.stringWidth(testo, 'NotoB', 8) + 12
    c.roundRect(515 - largo, sopra - 6.5, largo, 13, 3, stroke=0, fill=1)
    c.setFillColorRGB(1, 1, 1)
    c.drawCentredString(515 - largo / 2, sopra - 3, testo)
    c.restoreState()


def disegna_puntino_stampa(c, y, pezzi, totale):
    """Stampa già in scorta (foglio Tutti i calzini → Stampe, 2026-12-23): puntino verde a sinistra della riga,
    col numero dentro se dalla scorta arriva solo una parte dei pezzi."""
    c.saveState()
    c.setFillColorRGB(0.05, 0.55, 0.25)
    c.circle(75, y, 7, stroke=0, fill=1)
    if pezzi < totale:
        c.setFillColorRGB(1, 1, 1)
        c.setFont('NotoB', 7.5)
        c.drawCentredString(75, y - 2.6, str(pezzi))
    c.restoreState()


def ordine_flash_sale(o):
    """None se non ha prodotti Flash Sale, 0 se ha solo quelli, 1 se ne ha anche altri (evasione standard)."""
    flash = [libreria_calzini.e_flash_sale(l) for l in righe_ddt(o)]
    return (0 if all(flash) else 1) if any(flash) else None


def disegna_riga(c, x, y, pezzi, sfondo):
    if sfondo:
        c.setFillColorRGB(*sfondo)
        c.rect(x - 4, y - 4, 300, 14, stroke=0, fill=1)
    for testo, font, evidenzia in pezzi:
        largo = c.stringWidth(testo, font, CORPO)
        if evidenzia:
            c.setFillColorRGB(*evidenzia)
            c.roundRect(x, y - 3.5, largo + 8, 13, 2.5, stroke=0, fill=1)
            x += 4
        c.setFillColorRGB(0, 0, 0)
        c.setFont(font, CORPO)
        c.drawString(x, y, testo)
        x += largo + (4 if evidenzia else 0)
    c.setFont('Noto', CORPO)


def righe_problemi(problemi, largo, massimo=4):
    """Problemi dell'ordine per la fascia in cima al DDT: ognuno ha almeno una riga, le altre vanno ai primi."""
    spezzati = [simpleSplit(' '.join(p.split()), 'NotoB', 8, largo) for p in problemi]
    righe, restano = [], massimo
    for k, pezzi in enumerate(spezzati[:massimo]):
        quante = max(1, restano - (min(len(spezzati), massimo) - k - 1))
        presi = pezzi[:quante]
        if len(pezzi) > quante:
            presi[-1] = presi[-1][:max(0, len(presi[-1]) - 3)].rstrip() + '…'
        righe += presi
        restano -= len(presi)
    return righe


def disegna_ddt(c, o, shop, problemi, cache, articoli=False, ordinati=False, exchange=False):
    """Stessa impaginazione del documento di trasporto di Shopify."""
    W, H = A4
    SX, DX = 84, 519
    CENTRO = 302

    def fascia():
        righe = righe_problemi(problemi, DX - SX - 16)
        if not righe:
            return
        alto = 8 + 10 * len(righe)
        c.setFillColorRGB(0.8, 0.1, 0.1)
        c.rect(SX, H - 14 - alto, DX - SX, alto, stroke=0, fill=1)
        c.setFillColorRGB(1, 1, 1)
        c.setFont('NotoB', 8)
        for i, r in enumerate(righe):
            c.drawString(SX + 8, H - 14 - 12 - i * 10, r)
        c.setFillColorRGB(0, 0, 0)

    def testata():
        fascia()
        c.setFont('Noto', 17.5)
        c.drawString(SX, H - 81, shop['name'].upper())
        if exchange:   # cambio: il corriere consegna questo e ritira il vecchio (sql/ordini-exchange.sql)
            c.rect(SX, H - 104, 88, 17, stroke=0, fill=1)
            c.setFillColorRGB(1, 1, 1)
            c.setFont('NotoB', 12.5)
            c.drawCentredString(SX + 44, H - 100, 'EXCHANGE')
            c.setFillColorRGB(0, 0, 0)
        c.setFont('Noto', CORPO)
        c.drawRightString(DX, H - 73, f"Ordine {o['name']}")
        # Codice a barre = il numero d'ordine così come lo dà Shopify (#BJ-1234 → «BJ-1234»), senza ricomporlo:
        # sparato in QUICK di Qapla' stampa l'etichetta
        codice = o['name'].lstrip('#').strip()
        if codice:
            barre = Code128(codice, barHeight=20, barWidth=1, humanReadable=False)
            barre.drawOn(c, DX - barre.width + barre.rquiet, H - 99)
        creato = leggi_data(o['createdAt']).astimezone(ROMA)
        c.drawRightString(DX, H - 112, data_lunga(creato))

    def intestazione_articoli(y):
        c.setFont('NotoB', 7.5)
        c.drawString(91, y, 'ARTICOLI')
        c.drawRightString(513, y, 'QUANTITÀ')

    testata()
    c.setFont('NotoB', 7.5)
    c.drawString(SX, H - 114, 'SPEDISCI A')
    c.drawString(268, H - 114, 'DESTINATARIO FATTURA')
    c.setFont('Noto', CORPO)
    def a_capo(righe, larghezza):
        return [x for r in righe for x in simpleSplit(r, 'Noto', CORPO, larghezza)]
    sped = a_capo(indirizzo(o.get('shippingAddress')), 174)
    fatt = a_capo(indirizzo(o.get('billingAddress')), 245)
    for i, r in enumerate(sped):
        c.drawString(SX, H - 134 - i * 14, r)
    for i, r in enumerate(fatt):
        c.drawString(268, H - 134 - i * 14, r)
    y = H - 134 - max(len(sped), len(fatt), 1) * 14 + 2
    y -= 6
    c.setLineWidth(1.2)
    c.line(SX, y, DX, y)
    y = disegna_nota(c, o, SX, DX, y)
    y -= 22
    intestazione_articoli(y)
    y -= 12

    righe = righe_ddt(o)
    if ordinati:
        righe = sorted(righe, key=posto_articolo)   # stabile: dentro lo stesso tipo resta l'ordine di Shopify
    for l in righe:
        if articoli:
            testi, usati = righe_articolo(l)
        else:
            testi = [semplice(x) for x in simpleSplit(l['title'], 'Noto', CORPO, 300)]
            if l['variantTitle']:
                testi += [semplice(x) for x in simpleSplit(l['variantTitle'], 'Noto', CORPO, 300)]
            usati = set()
        loghi = []
        for a in attributi_visibili(l):
            if a['key'] in usati:
                continue
            if e_link(a['value']):
                logo = scarica_logo(a['value'], cache) if len(loghi) < 2 else None
                if logo:
                    loghi.append((a['key'], logo))
                else:
                    testi.append(semplice(f"{a['key']}: da vedere sull'ordine"))
            else:
                testi += [semplice(x) for x in simpleSplit(f"{a['key']}: {a['value']}", 'Noto', CORPO, 300)]
        flash = libreria_calzini.e_flash_sale(l)
        scorta = l.get('_scorta') or 0
        riquadro = flash or scorta
        alto = max(len(testi) * 14, 36, 64 if loghi else 0)
        if y - alto - (12 if riquadro else 0) < 60:
            c.showPage()
            testata()
            y = H - 120
            intestazione_articoli(y)
            y -= 12
        if flash:
            y -= 6
            disegna_flash_sale(c, y - alto - 5, y + 5)
        elif scorta:
            y -= 6
            disegna_scorta(c, y - alto - 5, y + 5, 'SCORTA' if scorta >= l['unfulfilledQuantity'] else f'{scorta} DALLA SCORTA')
        img = miniatura((l.get('image') or {}).get('url'), cache)
        if img:
            c.drawImage(img, 91, y - 18 - alto / 2, 36, 36, preserveAspectRatio=True, anchor='c')
        if l.get('_stampa'):
            disegna_puntino_stampa(c, y - alto / 2, l['_stampa'], l['unfulfilledQuantity'] - (l.get('_scorta') or 0))
        c.setFont('Noto', CORPO)
        for i, (pezzi, sfondo) in enumerate(testi):
            disegna_riga(c, 139, y - 11 - i * 14, pezzi, sfondo)
        da_fare, totale = l['unfulfilledQuantity'], l['quantity']
        q_dx = 513
        if ordinati:
            # Casella da spuntare a destra della quantità, quando l'articolo è nel pacco
            c.setLineWidth(0.9)
            c.rect(503, y - alto / 2 - 7, 10, 10, stroke=1, fill=0)
            q_dx = 496
        if da_fare > 1:
            # Più pezzi dello stesso articolo: quantità in evidenza perché non sfugga in produzione
            testo_q = f"{da_fare} copie" if da_fare == totale else f"{da_fare} di {totale} copie"
            c.setFont('NotoB', 10)
            largo = c.stringWidth(testo_q, 'NotoB', 10) + 12
            c.setFillColorRGB(0.8, 0.1, 0.1)
            c.roundRect(q_dx - largo, y - alto / 2 - 9, largo, 17, 3, stroke=0, fill=1)
            c.setFillColorRGB(1, 1, 1)
            c.drawRightString(q_dx - 6, y - alto / 2 - 4, testo_q)
            c.setFillColorRGB(0, 0, 0)
        else:
            c.drawRightString(q_dx, y - alto / 2 - 3, f"{da_fare} di {totale}")
        c.setFont('Noto', 7.5)
        for i, (nome, logo) in enumerate(loghi):
            x = 340 + i * 62
            c.drawImage(logo, x, y - 52, 52, 44, preserveAspectRatio=True, anchor='c')
            c.drawCentredString(x + 26, y - 62, nome[:14])
        c.setFont('Noto', CORPO)
        y -= alto + (12 if riquadro else 6)

    c.setLineWidth(1.2)
    c.line(91, y, 513, y)
    if y < 130:
        c.showPage()
        testata()
        y = H - 120
    y -= 27
    c.setFont('Noto', CORPO)
    a = shop.get('billingAddress') or {}
    via = ', '.join(x for x in (a.get('address1'), ' '.join(z for z in (a.get('zip'), a.get('city'), a.get('provinceCode')) if z),
                                'Italia' if a.get('countryCodeV2') == 'IT' else a.get('country')) if x)
    c.drawCentredString(CENTRO, y, 'Grazie per aver acquistato da noi!')
    y -= 27
    for r in (shop['name'], via, shop.get('contactEmail'), (shop.get('primaryDomain') or {}).get('host')):
        if r:
            c.drawCentredString(CENTRO, y, r)
            y -= 14
    c.showPage()


# ── File di stampa ──

# Profilo colore della SC-F500 per i calzini: le grafiche si convertono in questo profilo e il PDF lo porta
# incorporato, così da qualsiasi programma o Mac il colore è quello di Illustrator (driver: nessuna regolazione colore).
PROFILO_STAMPA = 'Epson_SC-F500_GeneralPurpose(Textile).icc'
NOME_PROFILO = 'Epson SC-F500 General Purpose/Textile'
# Come Illustrator di serie: colorimetrico relativo con compensazione del punto nero
INTENTO_STAMPA = ImageCms.Intent.RELATIVE_COLORIMETRIC


def trova_profilo_stampa(libreria):
    """Il profilo Textile: nella libreria (server: profili/ dal bucket dtf-libreria) o dove lo mette il driver Epson."""
    posti = [os.environ.get('CS_PROFILO_STAMPA'), libreria / 'profili' / PROFILO_STAMPA,
             *sorted(Path('/Library/Printers/EPSON').glob(f'**/{PROFILO_STAMPA}')),
             Path('/Library/ColorSync/Profiles') / PROFILO_STAMPA, Path.home() / 'Library/ColorSync/Profiles' / PROFILO_STAMPA]
    for p in posti:
        if p and Path(p).is_file():
            return Path(p).read_bytes()
    return None


# Grafiche dei PDF di stampa a 150 dpi sulla pagina 23x43 (Customily le dà a 300): PDF della metà più leggeri
# (Riccardo, 2026-12-18). Solo i PDF di stampa: la libreria dei calzini riceve sempre il file originale.
DPI_STAMPA = 150


def a_dpi_stampa(f):
    """Riduce il PNG a DPI_STAMPA sulla pagina di stampa, se è più grande; profilo colore e trasparenza restano."""
    W, H = PAGINA_STAMPA
    dest = (round(W / 72 * DPI_STAMPA), round(H / 72 * DPI_STAMPA))
    with Image.open(f) as im:
        if im.width <= dest[0]:
            return
        im.load()
        icc = im.info.get('icc_profile')
        if im.mode not in ('RGB', 'RGBA', 'L', 'LA'):
            im = im.convert('RGBA' if 'A' in im.getbands() or 'transparency' in im.info else 'RGB')
        out = im.resize(dest, Image.Resampling.LANCZOS)
    out.save(f, 'PNG', compress_level=1, **({'icc_profile': icc} if icc else {}))


def converti_al_profilo(f, profilo, trasformazioni):
    """Converte il PNG (sRGB o il suo profilo incorporato) nel profilo di stampa, trasparenza compresa."""
    with Image.open(f) as im:
        im.load()
        sorgente = im.info.get('icc_profile') or b''
        alfa = None
        if 'A' in im.getbands() or 'transparency' in im.info:
            im = im.convert('RGBA')
            alfa = im.getchannel('A')
        rgb = im.convert('RGB')
    t = trasformazioni.get(sorgente)
    if t is None:
        da = ImageCms.ImageCmsProfile(io.BytesIO(sorgente)) if sorgente else ImageCms.createProfile('sRGB')
        t = trasformazioni[sorgente] = ImageCms.buildTransform(
            da, ImageCms.ImageCmsProfile(io.BytesIO(profilo)), 'RGB', 'RGB',
            renderingIntent=INTENTO_STAMPA, flags=ImageCms.Flags.BLACKPOINTCOMPENSATION)
    out = ImageCms.applyTransform(rgb, t)
    if alfa is not None:
        out.putalpha(alfa)
    out.info.pop('icc_profile', None)   # il profilo va una volta sola nel PDF, non in ogni immagine
    out.save(f, 'PNG', compress_level=1)


def incorpora_profilo(pdf, profilo):
    """Le immagini RGB del PDF diventano ICCBased col profilo di stampa, che è anche l'OutputIntent del file."""
    w = PdfWriter(clone_from=str(pdf))
    icc = DecodedStreamObject()
    icc.set_data(profilo)
    icc[NameObject('/N')] = NumberObject(3)
    icc[NameObject('/Alternate')] = NameObject('/DeviceRGB')
    rif = w._add_object(icc.flate_encode())
    spazio = ArrayObject([NameObject('/ICCBased'), rif])
    for pagina in w.pages:
        for x in (pagina.get('/Resources', {}).get_object().get('/XObject') or {}).values():
            x = x.get_object()
            if x.get('/Subtype') == '/Image' and x.get('/ColorSpace') == '/DeviceRGB':
                x[NameObject('/ColorSpace')] = spazio
    w._root_object[NameObject('/OutputIntents')] = ArrayObject([DictionaryObject({
        NameObject('/Type'): NameObject('/OutputIntent'), NameObject('/S'): NameObject('/GTS_PDFX'),
        NameObject('/OutputConditionIdentifier'): TextStringObject(NOME_PROFILO),
        NameObject('/Info'): TextStringObject(NOME_PROFILO), NameObject('/DestOutputProfile'): rif})])
    tmp = pdf.with_name(pdf.name + '.icc')
    with tmp.open('wb') as out:
        w.write(out)
    tmp.replace(pdf)


ORDINI_PER_FILE = 10   # DDT e PDF di stampa a gruppi di 10 ordini, quanti che siano i calzini (richiesta utente 2026-12-21)
# Calzini col file di Customily stampato solo nella metà alta (metà bassa vuota): due nello stesso PDF
# vanno in una pagina sola, il secondo capovolto nella metà bassa
DUE_PER_PAGINA = ('alzati e fattura',)


def meta_bassa_vuota(im):
    """True se la metà bassa del file è trasparente o bianca."""
    w, h = im.size
    giu = im.crop((0, h // 2, w, h))
    if 'A' in giu.getbands() or 'transparency' in im.info:
        giu = giu.convert('RGBA')
        if giu.getchannel('A').getextrema()[1] == 0:
            return True
        bianco = Image.new('RGBA', giu.size, 'white')
        bianco.alpha_composite(giu)
        giu = bianco
    return giu.convert('L').getextrema()[0] >= 250


def accoppia(pagine, meta_sopra, cartella):
    """I file con la sola metà alta si uniscono a due a due: la pagina del primo, con nella metà bassa il secondo
    capovolto. Uno rimasto da solo resta com'è.
    pagine = [(file, numero d'ordine)]; torna [(file, numero, numero del calzino capovolto o None)]."""
    uniti = {}
    nuove = []
    aperta = None   # indice in nuove del file in attesa del compagno
    for f, numero in pagine:
        if f not in meta_sopra:
            nuove.append((f, numero, None))
        elif aperta is None:
            aperta = len(nuove)
            nuove.append((f, numero, None))
        else:
            chiave = (nuove[aperta][0], f)
            if chiave not in uniti:
                with Image.open(chiave[0]) as a, Image.open(f) as b:
                    a.load()
                    w, h = a.size
                    b = b.convert(a.mode).resize(a.size).transpose(Image.Transpose.ROTATE_180)
                    a.paste(b.crop((0, h // 2, w, h)), (0, h // 2))
                    uniti[chiave] = Path(cartella) / f'unito-{len(uniti)}-{chiave[0].stem}-{f.stem}.png'
                    a.save(uniti[chiave], 'PNG', compress_level=1)
            nuove[aperta] = (uniti[chiave], nuove[aperta][1], numero)
            aperta = None
    return nuove


# Numero d'ordine (senza prefisso) in fondo a ogni calzino, piccolo e specchiato: stampato si legge dritto.
# Il file ha i due calzini del paio affiancati: un numero al centro di ogni metà
SEGNO_NUMERATO = 'CSNumerato'   # nelle parole chiave del PDF di stampa che ha già i numeri
NUMERO_CORPO = 11            # punti: circa 3 mm di altezza delle cifre
NUMERO_DAL_FONDO = 0.6 * cm  # dal bordo basso del calzino alla base delle cifre


def colori_numero(im):
    """Nero sugli sfondi chiari, bianco su quelli scuri: per ogni punto dove va un numero (fondo e metà pagina, a sinistra e a destra)."""
    w, h = im.size
    fondo = Image.new('RGBA', im.size, 'white')
    fondo.alpha_composite(im.convert('RGBA'))
    g = fondo.convert('L')
    alto = int(h * 2.2 / 43)   # la fascia del numero e poco più
    colori = {}
    for x0 in (0, w // 2):
        for nome, y0 in (('fondo', h - alto), ('meta_su', h // 2 - alto), ('meta_giu', h // 2)):
            media = sum(g.crop((x0 + w // 8, y0, x0 + w * 3 // 8, y0 + alto)).getdata()) / (w // 4 * alto)
            colori[(x0 > 0, nome)] = (0, 0, 0) if media >= 110 else (1, 1, 1)
    return colori


def colore_numero(f, cache):
    if f not in cache:
        with Image.open(f) as im:
            cache[f] = colori_numero(im)
    return cache[f]


def disegna_numeri(c, numero, sotto, col):
    """I numeri di una pagina: in fondo ai due calzini del paio, o al centro per due calzini corti (il secondo capovolto)."""
    W, H = PAGINA_STAMPA
    for destra in (False, True):
        x = W * (0.75 if destra else 0.25)
        if sotto is None:
            disegna_numero(c, x, NUMERO_DAL_FONDO, numero, col[(destra, 'fondo')])
        else:   # i fondi dei due calzini si toccano a metà pagina
            disegna_numero(c, x, H / 2 + NUMERO_DAL_FONDO, numero, col[(destra, 'meta_su')])
            disegna_numero(c, W - x, H / 2 - NUMERO_DAL_FONDO, sotto, col[(not destra, 'meta_giu')], capovolto=True)


def disegna_numero(c, x, y, testo, colore, capovolto=False):
    c.saveState()
    c.translate(x, y)
    if capovolto:   # il calzino nella metà bassa è girato di 180°: il suo fondo è verso il centro della pagina
        c.rotate(180)
    c.scale(-1, 1)   # specchiato
    c.setFillColorRGB(*colore)
    c.setFont('NotoB', NUMERO_CORPO)
    c.drawCentredString(0, 0, testo)
    c.restoreState()


def scrivi_pdf_stampa(destinazione, pagine, profilo=None):
    """Una pagina 23x43 per ogni file della lista; lo stesso file ripetuto è incorporato una volta sola.
    pagine = [(file, numero, numero del calzino capovolto o None)]."""
    W, H = PAGINA_STAMPA
    rl_config.useA85 = 0
    c = canvas.Canvas(str(destinazione), pagesize=PAGINA_STAMPA, pageCompression=1)
    c.setKeywords(SEGNO_NUMERATO)   # i numeri ci sono già: numera_pdf non li rimette
    colori = {}
    for f, numero, sotto in pagine:
        c.setPageSize(PAGINA_STAMPA)
        c.drawImage(str(f), 0, 0, W, H, mask='auto')
        disegna_numeri(c, numero, sotto, colore_numero(f, colori))
        c.showPage()
    c.save()
    if profilo:
        incorpora_profilo(Path(destinazione), profilo)


def scarica_file_stampa(url):
    """Il file di Customily, riprovando: un errore di un momento non deve lasciare fuori un calzino."""
    for k in range(TENTATIVI):
        try:
            r = requests.get(url, timeout=120)
            r.raise_for_status()
            return r.content
        except requests.RequestException:
            if k == TENTATIVI - 1:
                raise
            time.sleep(5 * (k + 1))


def crea_pdf_stampa(cartella, prefisso, voci, problemi, profilo=None, alla_libreria=None, riserva=None, blocchi=()):
    """I file di stampa in ordine di arrivo degli ordini, una pagina per ogni pezzo: 5 calzini uguali = 5 pagine.
    I calzini di DUE_PER_PAGINA (grafica solo nella metà alta) vanno a due per pagina, il secondo capovolto.
    blocchi = [(nome senza estensione o None, [ordini])]: un PDF per blocco, con tutte le pagine dei suoi ordini. Senza nome
    si chiama col primo e l'ultimo ordine che ha pagine; un blocco senza pagine non ha PDF.
    Con il profilo (Textile della SC-F500) le grafiche sono convertite e il profilo è incorporato nel PDF.
    alla_libreria(voce, dati): riceve il file originale di Customily, per la libreria dei calzini.
    riserva(voce): il file della libreria per quel calzino, o None: si usa se quello di Customily non va.
    Un file che non riesce non ferma l'ordine: gli altri suoi calzini si stampano.
    Ritorna ([(file, pagine, ordini)], indici delle voci non riuscite)."""
    W, H = PAGINA_STAMPA
    falliti = []
    gia_scaricate = {}   # impronta del PNG → file: la stessa grafica si converte e si incorpora una volta sola
    per_ordine = []      # [ordine, [file, ...]] nell'ordine delle voci (= ordine di arrivo)
    trasformazioni = {}
    meta_sopra = set()   # file di DUE_PER_PAGINA con la metà bassa vuota
    creati = []
    with tempfile.TemporaryDirectory() as tmp:
        def prepara(i, ordine, titolo, url, ritocco):
            """Il PNG pronto per la pagina; la stessa grafica si prepara una volta sola."""
            if isinstance(url, Path):   # file nostro sul NAS (calzini Fun senza nome)
                dati = url.read_bytes()
            else:
                dati = scarica_file_stampa(url)
                if alla_libreria and not ritocco:
                    try:
                        alla_libreria(i, dati)
                    except Exception as e:   # la libreria non deve mai fermare la stampa
                        problemi.append(f'{ordine}, {titolo}: libreria calzini non aggiornata ({type(e).__name__}: {str(e)[:60]})')
            if prefisso.startswith('Bienjugado') and 'chiquita' in titolo.lower():
                dati = nomi_bienjugado.togli_riga(dati)   # riga bianca a metà nel file di Customily
            if ritocco:   # scritta "BELLO <testo> MA LA FIGA!?" sopra lo sfondo di Customily
                dati, _, avvisi = bello.componi(dati, ritocco[1], ritocco[0])
                problemi.extend(f'{ordine}, {titolo}: {a}' for a in avvisi)
            f = Path(tmp) / f'{i}.png'
            f.write_bytes(dati)
            # Impronta sui pixel, non sui byte: Customily rigenera il PNG a ogni ordine (metadati e
            # compressione diversi), ma la stessa grafica ha gli stessi pixel
            with Image.open(f) as im:
                w, h = im.size
                impronta = hashlib.sha256(f'{im.mode}{im.size}'.encode() + im.tobytes()).hexdigest()
            if impronta in gia_scaricate:
                f.unlink()
                f = gia_scaricate[impronta]
            else:
                if abs(w / h - W / H) > 0.01:
                    raise ValueError(f'formato {w}x{h}, non 23x43')
                a_dpi_stampa(f)
                with Image.open(f) as im:
                    solo_sopra = any(t in titolo.lower() for t in DUE_PER_PAGINA) and meta_bassa_vuota(im)
                if profilo:
                    converti_al_profilo(f, profilo, trasformazioni)
                gia_scaricate[impronta] = f
                if solo_sopra:
                    meta_sopra.add(f)
            return f

        for i, (ordine, titolo, url, pezzi, *resto) in enumerate(voci):
            ritocco = resto[0] if resto else None
            errore = None
            for giro_file in range(2):   # il file suo, poi quello della libreria
                if errore is not None:
                    url = riserva(i) if riserva and not ritocco else None
                    if url is None:
                        break
                try:
                    f = prepara(i, ordine, titolo, url, ritocco)
                    errore = None
                    break
                except Exception as e:
                    errore = e
            if errore is not None:
                falliti.append(i)
                problemi.append(f'{ordine}, {titolo}: non ancora riuscito, esce in "{RECUPERATI}" appena pronto [errore {type(errore).__name__}: {str(errore)[:80]}]')
                continue
            if not per_ordine or per_ordine[-1][0] != ordine:
                per_ordine.append([ordine, []])
            per_ordine[-1][1].extend([(f, str(numero_ordine(ordine)))] * max(1, int(pezzi or 1)))
        pagine_di = dict(per_ordine)
        gruppi = []   # (nome, ordini, pagine)
        for nome, ordini in blocchi:
            ordini = [o for o in ordini if o in pagine_di]
            if ordini:
                gruppi.append((f'{nome}.pdf' if nome else nome_pdf_stampa(prefisso, ordini), ordini, [x for o in ordini for x in pagine_di[o]]))
        if sum(len(x[1]) for x in gruppi) != len(per_ordine):
            raise RuntimeError('ordini rimasti fuori dai gruppi dei file di stampa')
        for nome, ordini, pagine in gruppi:
            tmp_pdf = nome_libero(cartella, f'{prefisso}.part')
            pagine = accoppia(pagine, meta_sopra, tmp)
            try:
                scrivi_pdf_stampa(tmp_pdf, pagine, profilo)   # qui: i file temporanei servono fino alla scrittura
                # Il nome dice il primo e l'ultimo ordine del PDF
                finale = nome_libero(cartella, nome)
                conferma_pdf(tmp_pdf, finale, len(pagine))
                creati.append((finale, len(pagine), ordini))
            except Exception:
                tmp_pdf.unlink(missing_ok=True)
                for f, _, _ in creati:   # tutto o niente: chi chiama rifà tutti i PDF
                    f.unlink(missing_ok=True)
                raise
    return creati, falliti


def capo_dtf(l):
    try:
        from dtf import tipo_capo
    except ImportError:   # senza le librerie dei fogli DTF la riga resta tra quelle senza file
        return False
    return bool(tipo_capo(l['title'], l['variantTitle']))


def url_file_stampa(l):
    if libreria_calzini.e_flash_sale(l):   # già stampato, si prende dallo scaffale
        return None
    return next((a['value'] for a in l['customAttributes'] if a['key'] == ATTR_FILE_STAMPA), None)


def file_fun(l):
    """File di stampa nostro per un calzino Fun senza nome: cartella = grafica, file = colore della variante
    (Rajas ha un solo colore, "Unico.png"). None se non è un Fun o il file non c'è."""
    if not l['title'].startswith(PREFISSO_FUN):
        return None
    cartella = Path(os.environ.get('CS_STAMPA_FUN', CARTELLA_STAMPA_FUN)).expanduser() / l['title'][len(PREFISSO_FUN):].strip()
    try:
        if not cartella.is_dir():
            return None
        file = sorted(cartella.glob('*.png'))
    except OSError:   # NAS non accessibile: la riga resta tra quelle senza file
        return None
    if len(file) == 1:
        return file[0]
    parti = [x.strip().lower() for x in (l.get('variantTitle') or '').split('/')]
    return next((f for f in file if f.stem.lower() in parti), None)


def aspetta_file(righe, reg):
    """righe = [(ordine, titolo, url)] degli ordini recenti: aspetta (al massimo MINUTI_ATTESA_FILE) che Customily abbia
    finito i file. Quelli che mancano ancora non fermano nulla: ci pensano riserva e recupera."""
    def pronto(url):
        try:
            return requests.head(url, timeout=30).status_code == 200
        except requests.RequestException:
            return False
    fine = time.time() + MINUTI_ATTESA_FILE * 60
    mancano = [x for x in righe if not pronto(x[2])]
    if mancano:
        reg.scrivi('Aspetto i file di Customily: ' + '; '.join(f'{o}, {t}' for o, t, _ in mancano))
    while mancano and time.time() < fine:
        time.sleep(30)
        mancano = [x for x in mancano if not pronto(x[2])]
    return mancano


def recupero_calzini(cartella, nome, voci, negozio, profilo):
    """La funzione che riprova questi calzini (per recupera): un PDF con quelli riusciti, e di nuovo sé stessa per gli altri."""
    def riprova():
        cartella.mkdir(parents=True, exist_ok=True)
        libreria = libreria_calzini.Libreria()   # riletta: nel frattempo qualcuno può aver messo il file a mano

        def riserva(k):
            riga = voci[k][5] and voci[k][5][0]
            return libreria.file(negozio, riga) if riga and not libreria_calzini.personalizzata(riga) else None
        blocchi = [(f'{nome} {intervallo(b)}', b) for b in a_gruppi(list(dict.fromkeys(v[0] for v in voci)))]
        creati, falliti = crea_pdf_stampa(cartella, nome, voci, [], profilo, riserva=riserva, blocchi=blocchi)
        return [x[0] for x in creati], recupero_calzini(cartella, nome, [voci[k] for k in falliti], negozio, profilo) if falliti else None
    return riprova


def recupera(base, lavori, minuti=MINUTI_TRA_RECUPERI, ore=ORE_RECUPERO):
    """Dopo il giro: quello che non è riuscito si riprova la mattina stessa finché non esce, mai domani.
    lavori = [(cosa, funzione)]: la funzione torna (file creati, funzione per quello che manca ancora o None)."""
    reg = Registro('mattino-recupero')
    reg.scrivi('Da recuperare: ' + '; '.join(c for c, _ in lavori))
    fine = time.time() + ore * 3600
    while lavori and time.time() < fine:
        time.sleep(minuti * 60)
        restano = []
        for cosa, funzione in lavori:
            try:
                creati, ancora = funzione()
                if creati:
                    reg.scrivi(f"{cosa}: fatto {', '.join(p.name for p in creati)}")
                    for c in sorted({base / p.relative_to(base).parts[0] for p in creati}):
                        for x in carica_nel_gestionale(c, reg, solo=set(creati)):
                            reg.scrivi(f'ATTENZIONE: non caricato nel gestionale: {x}')
                if ancora:
                    restano.append((cosa, ancora))
            except Exception as e:
                reg.scrivi(f'{cosa}: ancora no ({type(e).__name__}: {str(e)[:100]})')
                restano.append((cosa, funzione))
        lavori = restano
    for cosa, _ in lavori:
        reg.scrivi(f'ATTENZIONE: {cosa}: non riuscito, da fare a mano')
    reg.chiudi('errore' if lavori else 'ok')


# File già nel gestionale prima del giro, per cartella: gli ordini arrivati dopo mezzanotte sono usciti col giro di ieri
GIA_NEL_GESTIONALE = {}


def occupato(p):
    return p.exists() or p.name in GIA_NEL_GESTIONALE.get(p.parent, ())


def nome_libero(cartella, nome):
    """Non sovrascrive mai, né qui né nel gestionale: se il nome c'è già aggiunge un numero."""
    p = cartella / nome
    n = 2
    while occupato(p):
        p = cartella / f'{Path(nome).stem}-{n}{Path(nome).suffix}'
        n += 1
    return p


def coppia_libera(cartella, nome):
    """Nome senza estensione libero sia per il PDF di stampa sia per il suo DDT, che devono restare accanto."""
    libero, n = nome, 2
    while occupato(cartella / f'{libero}.pdf') or occupato(cartella / f'{libero} DDT.pdf'):
        libero = f'{nome}-{n}'
        n += 1
    return libero


def numero_ordine(nome):
    cifre = re.sub(r'\D', '', nome)
    return int(cifre) if cifre else 0


def a_gruppi(x):
    return [x[k:k + ORDINI_PER_FILE] for k in range(0, len(x), ORDINI_PER_FILE)]


def intervallo(ordini):
    """Primo e ultimo ordine, es. "6373-6425"; con un solo ordine "6373"."""
    numeri = sorted({numero_ordine(o) for o in ordini})
    return f'{numeri[0]}' if len(numeri) == 1 else f'{numeri[0]}-{numeri[-1]}'


def nome_pdf_stampa(negozio, ordini):
    """Es. "Ciucciami - 6373-6425.pdf"."""
    return f'{negozio} - {intervallo(ordini)}.pdf'


def conferma_pdf(temporaneo, finale, pagine_attese):
    letti = len(PdfReader(str(temporaneo)).pages)
    if letti != pagine_attese:
        raise RuntimeError(f'{finale.name}: {letti} pagine invece di {pagine_attese}')
    temporaneo.rename(finale)
    return len(PdfReader(str(finale)).pages) == pagine_attese


def inizio_settimana(oggi):
    """Lunedì della settimana di oggi: la pulizia cancella tutto quello che viene prima."""
    return oggi - dt.timedelta(days=oggi.weekday())


def pulisci(base, oggi, reg):
    """Pulizia della domenica sera: tocca solo le cartelle con il nome a data e cancella quelle delle
    settimane precedenti (domenica 6/12 cancella fino al 29/11 compreso, tiene dal 30/11 al 6/12)."""
    cancellate = 0
    if not base.is_dir():
        reg.scrivi('Cartella non trovata: niente da cancellare')
        return cancellate
    limite = inizio_settimana(oggi).isoformat()
    cartelle = [p for p in sorted(base.iterdir())
                if not p.is_symlink() and p.is_dir() and re.fullmatch(r'\d{4}-\d{2}-\d{2}', p.name) and p.name < limite]
    reg.scrivi(f'{oggi} pulizia: si tengono le cartelle dal {limite} in poi')
    for p in cartelle:
        # La libreria DTF (grafiche, bandiere, mappa) non si cancella mai, anche se qualcuno la sposta in una cartella con la data
        if any(x.name in (CARTELLA_PROTETTA, 'mappa-prodotti.csv') for x in p.rglob('*')):
            reg.scrivi(f'{oggi} pulizia: {p.name} NON cancellata, contiene la libreria DTF')
            continue
        shutil.rmtree(p)
        reg.scrivi(f'{oggi} pulizia: cancellata {p.name}')
        cancellate += 1
    return cancellate


# ── Server dopo il Mac in sede (finché il Mac non ha il codice nuovo) ──
MAC_ENTRO = dt.time(5, 15)    # se il Mac non è partito entro quest'ora, il giro lo fa il server
MAC_ATTESA_MAX = dt.time(8, 0)


def righe_riepilogo(output, motivo):
    """Nomi degli ordini dalle righe "[ ] CIC-7944: <motivo>" del registro di un giro."""
    return sorted(set(re.findall(r'^\[ \] (\S+?): ' + re.escape(motivo), output or '', re.M)))


def aspetta_mac(args):
    """True se il giro va fatto dal server (Mac non partito). Altrimenti aspetta la fine del Mac e ne sistema i file."""
    giorno = args.giorno or dt.datetime.now(ROMA).date()
    while True:
        info = chiama_file_mattino('giro-mac', giorno=giorno.isoformat())
        g = info.get('oggi')
        ora = dt.datetime.now(ROMA).time()
        if g and g['nome'] != 'mattino':
            print(f"Il giro del {giorno} l'ha già fatto {g['nome']}: niente da fare", flush=True)
            return False
        if g and g.get('fine'):
            sistema_file_mac(args, giorno, g, info.get('prima'))
            return False
        if args.giorno:
            print(f'Nessun giro finito del Mac il {giorno}: niente da sistemare', flush=True)
            return False
        if not g and ora >= MAC_ENTRO:
            print('Il Mac non è partito: il giro lo fa il server', flush=True)
            return True
        if ora >= MAC_ATTESA_MAX:
            reg = Registro('mattino-sistema')
            reg.scrivi(f'ATTENZIONE: il giro del Mac è ancora in corso alle {ora:%H:%M}: file non sistemati (DDT unico, calzini senza numero)')
            reg.chiudi('errore')
            return False
        time.sleep(60)


def sistema_file_mac(args, giorno, g, prima):
    """Dopo il giro del Mac (codice vecchio): DDT divisi accanto ai PDF di stampa e numero d'ordine sui calzini,
    nella cartella del giorno del gestionale. Il Mac ha già messo i tag: qui nessun tag."""
    import numera_pdf   # qui: numera_pdf importa questo file
    reg = Registro('mattino-sistema')
    stato = 'ok'
    try:
        nomi = [f['nome'] for f in chiama_file_mattino('elenca', giorno=giorno.isoformat())['file']]
        gruppi = [n for n in nomi if numera_pdf.negozio_pdf(n) and not re.search(r'(^|\s)DDT(\s|\.pdf$)', n)]
        problemi = righe_riepilogo(g['output'], "file non generato, c'è una richiesta di modifica")
        non_pagati = righe_riepilogo(g['output'], 'file non generato, ordine non pagato')
        rimandati = righe_riepilogo((prima or {}).get('output'), "file non ancora pronto, l'ordine passa a domani")
        # Calzini non in libreria (il resto dell'ordine c'è) e ordini col file non riuscito: nel PDF non hanno pagine
        righe_fuori, ordini_fuori = fuori_dal_giro(g['output'])
        dal = (prima or {}).get('at') or (dt.datetime.combine(giorno, dt.time(5), ROMA) - dt.timedelta(days=1)).isoformat()
        al = (leggi_data(g['at']) + dt.timedelta(minutes=2)).isoformat()
        reg.scrivi(f"Giro del Mac: {g['at'][:16]} → {(g.get('fine') or '')[:16]} ({g['stato']}); ordini creati dal {dal[:16]} al {al[:16]}")
        reg.scrivi(f"PDF di stampa: {len(gruppi)}; da modificare: {', '.join(problemi) or '-'}; non pagati: {', '.join(non_pagati) or '-'}; "
                   f"rimandati dal giro prima: {', '.join(rimandati) or '-'}")
        # 1. DDT divisi, solo se c'è ancora il DDT unico del Mac
        if 'DDT.pdf' in nomi or args.forza:
            r = argparse.Namespace(**vars(args))
            r.rigenera, r.dal, r.al, r.gruppi, r.problemi, r.anche, r.negozio = giorno, dal, al, gruppi, problemi, non_pagati + rimandati, None
            locale = args.cartella / giorno.isoformat()   # la libreria DTF resta in args.cartella, la cartella del giorno si toglie
            if locale.exists():
                shutil.rmtree(locale)
            try:
                codice, _, _ = giro(r, False, reg)
            finally:
                shutil.rmtree(locale, ignore_errors=True)
            if codice:
                stato = 'errore'
            prefisso = os.environ.get('CS_PREFISSO_GESTIONALE', '').strip('/')
            if 'DDT.pdf' in nomi and not prefisso and not codice:
                chiama_file_mattino('togli', percorsi=[f'{giorno.isoformat()}/DDT.pdf'])
                reg.scrivi('DDT unico del Mac tolto dal gestionale')
        else:
            reg.scrivi('DDT già divisi: non toccati')
        # 2. Numero d'ordine sui calzini (i PDF già numerati restano com'erano)
        fatti, falliti = numera_pdf.numera_giorno(giorno.isoformat(), gruppi, dal, al, sorted(set(problemi) | ordini_fuori),
                                                  non_pagati + rimandati, prova=bool(os.environ.get('CS_PREFISSO_GESTIONALE')),
                                                  scrivi=reg.scrivi, righe_fuori=righe_fuori)
        if falliti:
            stato = 'errore'
        reg.chiudi(stato, {'pdf_numerati': fatti, 'pdf_non_toccati': falliti})
    except Exception:
        reg.scrivi(traceback.format_exc())
        reg.chiudi('errore')
        raise


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--cartella', required=True, type=Path)
    ap.add_argument('--applica', action='store_true', help='mette davvero il tag su Shopify')
    ap.add_argument('--env', type=Path, default=QUI / '.env')
    ap.add_argument('--pulisci', action='store_true', help='cancella le cartelle dei giorni passati e basta')
    ap.add_argument('--rigenera', type=dt.date.fromisoformat, help="rifà la cartella di quel giorno (AAAA-MM-GG), senza tag né esito")
    ap.add_argument('--dal', help="con --rigenera: ordini creati da questo momento (ISO, es. 2026-11-12T04:00:00Z)")
    ap.add_argument('--al', help="con --rigenera: ordini creati prima di questo momento")
    ap.add_argument('--negozio', action='append', help="con --rigenera: solo questo negozio (id, es. bienjugado); si può ripetere")
    ap.add_argument('--gruppi', action='append', help="con --rigenera: rifà SOLO i DDT, accanto a questi PDF di stampa già fatti "
                    "(es. \"Ciucciami - 7909-7921.pdf\"; si ripete). I file di stampa e i fogli DTF non si toccano")
    ap.add_argument('--problemi', action='append', default=[], help="con --gruppi: ordini rimasti fuori dai file al giro "
                    "(es. CIC-7944, richiesta di modifica nel frattempo chiusa): sul DDT hanno il problema scritto in cima")
    ap.add_argument('--anche', action='append', default=[], help="con --rigenera: anche questi ordini (nome), fuori dalla fascia")
    ap.add_argument('--dopo-mac', action='store_true', help="server: aspetta il giro del Mac in sede e ne sistema i file (DDT divisi, "
                    "numeri sui calzini); se il Mac non parte entro le 5:15 fa il giro al suo posto")
    ap.add_argument('--giorno', type=dt.date.fromisoformat, help="con --dopo-mac: sistema i file di quel giorno (a mano, senza aspettare)")
    ap.add_argument('--forza', action='store_true', help="con --dopo-mac: divide il DDT anche se il DDT unico non c'è più")
    ap.add_argument('--solo-ora', type=int, help="server: parte solo se a Roma è quest'ora (la programmazione in UTC copre l'ora legale)")
    ap.add_argument('--libreria-remota', action='store_true', help='server: prende la libreria DTF dal gestionale')
    args = ap.parse_args()
    if args.solo_ora is not None and dt.datetime.now(ROMA).hour != args.solo_ora:
        return 0
    carica_env(args.env)
    if args.pulisci:
        reg = Registro('pulizia')
        try:
            cancellate = pulisci(args.cartella, dt.datetime.now(ROMA).date(), reg)
            reg.scrivi(f'Cartelle cancellate: {cancellate}')
            # Stessa regola nella scheda "File del mattino" del gestionale
            stato = 'ok'
            try:
                g = chiama_file_mattino('pulisci', prima_del=inizio_settimana(dt.datetime.now(ROMA).date()).isoformat())
                reg.scrivi(f"Gestionale: tenute dal {g['tenuta']}, cancellate {', '.join(g['cancellate']) or 'nessuna'}")
            except Exception as e:
                reg.scrivi(f'ATTENZIONE: pulizia dei file nel gestionale non riuscita ({type(e).__name__}: {str(e)[:120]})')
                stato = 'errore'
            reg.chiudi(stato, {'cancellate': cancellate})
            return 0 if stato == 'ok' else 1
        except Exception:
            reg.scrivi(traceback.format_exc())
            reg.chiudi('errore')
            raise
    registra_font()
    if args.dopo_mac:
        if not aspetta_mac(args):
            return 0
        args.applica = True   # il Mac non è partito: giro vero dal server
    # CS_PROVA nel file .env ferma tag ed esito senza toccare la programmazione
    applica = args.applica and not os.environ.get('CS_PROVA')
    if args.rigenera:
        if not (args.dal and args.al):
            ap.error('--rigenera vuole anche --dal e --al')
    elif args.gruppi:
        ap.error('--gruppi solo con --rigenera')
        applica = False
    # Il server nelle mattine di prova scrive nel registro con un nome suo (CS_NOME_REGISTRO=mattino-server)
    reg = Registro('rigenera' if args.rigenera else os.environ.get('CS_NOME_REGISTRO', 'mattino'))
    try:
        codice, stato, riepilogo = giro(args, applica, reg)
        reg.chiudi(stato, riepilogo)
    except Exception as e:
        reg.scrivi(traceback.format_exc())
        reg.chiudi('errore' if applica else 'prova')
        if applica:
            # Senza esito scatterebbe comunque il controllo delle 5:30: così il motivo arriva subito
            invia_esito(False, {}, f'{type(e).__name__}: {str(e)[:300]}')
        raise
    if applica and not args.rigenera and args.recuperi:
        recupera(args.cartella, args.recuperi)
    return codice


def giro(args, applica, reg):

    inizio = time.time()
    oggi = args.rigenera or dt.datetime.now(ROMA).date()
    cartella = args.cartella / oggi.isoformat()
    fascia = (args.dal, args.al) if args.rigenera else None

    errori = []
    errori_negozio = {}
    dati = dati_gestionale()
    if fascia and args.negozio:   # rigenerazione di un negozio solo: gli altri (e i loro fogli DTF sul NAS) non si toccano
        dati['negozi'] = [n for n in dati['negozi'] if n['id'] in args.negozio]
    # Il giro si fa TUTTI i giorni, anche weekend e festivi (decisione utente 2026-12-08)
    cartella.mkdir(parents=True, exist_ok=True)
    if args.libreria_remota:
        try:
            scarica_libreria(args.cartella / CARTELLA_PROTETTA, reg)
        except Exception as e:
            # Senza libreria saltano solo i fogli DTF, che finiscono tra gli errori del giorno
            reg.scrivi(f'ATTENZIONE: libreria DTF non scaricata ({type(e).__name__}: {str(e)[:120]})')

    # 1. Mail: il cervello le ha già lette; si controlla che il controllo sia davvero aggiornato
    ora = dt.datetime.now(dt.timezone.utc)
    avvisi_mail = []
    for ca in dati['caselle']:
        ultimo = ca.get('ultimo_sync_at')
        vecchio = not ultimo or (ora - leggi_data(ultimo)).total_seconds() > MAIL_VECCHIA_DOPO_MINUTI * 60
        if ca.get('ultimo_errore') or vecchio:
            avvisi_mail.append(f"{ca['indirizzo']}: {ca.get('ultimo_errore') or 'non controllata di recente'}")

    # 2. Ordini di ogni negozio
    args.recuperi = []   # quello che non riesce si riprova dopo il giro (recupera)
    # Per negozio, per il riepilogo a checklist: problemi e non pagati
    negozi = sorted(dati['negozi'], key=lambda x: x['nome'])
    problemi = {n['id']: [] for n in negozi}
    non_pagati = {n['id']: [] for n in negozi}
    avvisi_stampa = {n['id']: [] for n in negozi}
    per_negozio = []
    for n in negozi:
        try:
            s = Shopify(n)
            info = s.chiama(NEGOZIO)
            ordini = []
            for tentativo in range(3):   # Shopify giù per un momento: gli ordini non possono aspettare domani
                try:
                    trovati = s.ordini_da_stampare(fascia)
                    break
                except Exception:
                    if tentativo == 2:
                        raise
                    time.sleep(60)
            anche = [x for x in (getattr(args, 'anche', None) or []) if x not in {o['name'] for o in trovati}]
            if fascia and anche:   # rimandati del giro prima e non pagati: fuori dalla fascia o senza tag
                trovati += [o for o in s.ordini_per_nome(anche)
                            if TAG_AUTOMAZIONE in {t.lower() for t in o['tags']} or o['displayFinancialStatus'] not in PAGAMENTI_DA_STAMPARE]
            for o in sorted(trovati, key=lambda o: o['createdAt']):
                if o['displayFinancialStatus'] not in PAGAMENTI_DA_STAMPARE:
                    # Il DDT di un non pagato esce una volta sola, al primo giro dopo l'ordine (richiesta utente 2026-12-21).
                    # Quando viene pagato rientra qui come un ordine normale, coi suoi file
                    if fascia or ora - leggi_data(o['createdAt']) < dt.timedelta(hours=24):
                        non_pagati[n['id']].append(o)
                else:
                    ordini.append(o)
            per_negozio.append((n, s, info['shop'], {x['handle'] for x in info['currentAppInstallation']['accessScopes']}, ordini))
        except Exception as e:
            problemi[n['id']].append(f"ordini non letti ({type(e).__name__}: {str(e)[:100]})")
        if problemi[n['id']]:
            errori += [f"{n['nome']} {x}" for x in problemi[n['id']]]
            errori_negozio[n['id']] = errori[-1]

    # 2b. Una cartella per giorno degli ordini, da mezzanotte a mezzanotte (richiesta utente 2026-12-21): quella di oggi ha gli
    # ordini di ieri ("Ordini di Domenica 20 Dicembre" nel gestionale). Quelli arrivati dopo mezzanotte aprono già la cartella
    # di domani, che il prossimo giro completa. Un ordine più vecchio, es. pagato solo ora, esce con quelli di oggi
    mezzanotte = dt.datetime.combine(oggi, dt.time(), ROMA)
    dopo = set() if fascia else {(n['id'], o['name']) for n, _, _, _, ordini in per_negozio for o in ordini + non_pagati[n['id']]
                                 if leggi_data(o['createdAt']) >= mezzanotte}
    cartella_dopo = args.cartella / (oggi + dt.timedelta(days=1)).isoformat()
    cartelle = [cartella] + ([cartella_dopo] if dopo else [])

    def cartella_di(i, nome):
        return cartella_dopo if (i, nome) in dopo else cartella
    GIA_NEL_GESTIONALE.clear()
    for c in cartelle:
        c.mkdir(parents=True, exist_ok=True)
        if not fascia and not os.environ.get('CS_PREFISSO_GESTIONALE'):
            try:
                GIA_NEL_GESTIONALE[c] = {f['nome'] for f in chiama_file_mattino('elenca', giorno=c.name)['file']}
            except Exception as e:
                reg.scrivi(f'ATTENZIONE: file già nel gestionale non letti per {c.name} ({type(e).__name__}: {str(e)[:100]})')

    # 3. Richieste di modifica collegate ai DDT. Il riepilogo riporta solo quelle sugli ordini di questo PDF:
    # le richieste su ordini già stampati o senza numero d'ordine restano nei task del Centro di controllo
    in_stampa = {(n['id'], o['name']) for n, _, _, _, ordini in per_negozio for o in ordini + non_pagati[n['id']]}
    richieste = {}
    da_fermare = set()   # solo indirizzo, email o telefono da correggere: il file si stampa, il DDT resta segnato (2026-12-15)
    nomi = {n['id']: n['nome'] for n in negozi}
    exchange = {(x['negozio'], x['numero']) for x in dati.get('exchange') or []}
    for m in dati['modifiche']:
        testo = (m.get('descrizione') or m.get('titolo') or '').strip()
        dentro = [num for num in m['ordini'] if (m.get('negozio'), num) in in_stampa]
        if not dentro:
            continue
        for num in dentro:
            richieste.setdefault((m['negozio'], num), []).append(testo)   # timbro su ogni DDT
            if not m.get('solo_dati'):
                da_fermare.add((m['negozio'], num))

    # 3b. Scorte dei calzini (sql/mattino-scorte.sql): in ordine di arrivo, i calzini che nel foglio ci sono già stampati
    # si prendono dalla scorta. Un ordine già scalato in un giro passato riusa le stesse righe e non toglie altro dal foglio
    scorta_libera, gia_prese, prese = {}, {}, {}
    stampe_libere, gia_stampe = {}, {}   # stampe già fatte (Tutti i calzini → Stampe), stessa logica con taglia 'STAMPA'
    ordini_scorte = [o['name'] for n, _, _, _, ordini in per_negozio if n['id'] == NEGOZIO_SCORTE
                     for o in ordini if (n['id'], o['name']) not in da_fermare]
    if ordini_scorte:
        try:
            d = chiama_gestionale('tc_mattino_scorte', p_negozio=NEGOZIO_SCORTE, p_ordini=ordini_scorte)
            for h, q in (d.get('quantita') or {}).items():
                scorta_libera[h] = {t: int(v) for t, v in (q or {}).items() if t in TAGLIE_SCORTA and str(v).isdigit()}
            stampe_libere = {h: int(v) for h, v in (d.get('stampe_q') or {}).items() if str(v).isdigit()}
            for x in d.get('prese') or []:
                (gia_stampe if x['t'] == 'STAMPA' else gia_prese).setdefault(x['ordine'], []).append([x['h'], x['t'], int(x['n'])])
        except Exception as e:
            errori.append(f"Scorte dei calzini non lette, si stampa tutto ({type(e).__name__}: {str(e)[:120]})")

    def dalla_scorta(negozio, ordine, l):
        """Pezzi di questa riga presi dalla scorta (0 se nessuno)."""
        if negozio != NEGOZIO_SCORTE or not libreria_calzini.e_calzino(negozio, l) or libreria_calzini.personalizzata(l):
            return 0
        h, t = (l.get('product') or {}).get('handle'), taglia_scorta(l)
        if not h or not t:
            return 0
        if ordine in gia_prese or ordine in gia_stampe:   # già scalato in un giro passato
            for x in gia_prese.get(ordine, []):
                if x[0] == h and x[1] == t and x[2] > 0:
                    presi = min(x[2], l['unfulfilledQuantity'])
                    x[2] -= presi
                    return presi
            return 0
        libero = scorta_libera.get(h, {}).get(t, 0)
        presi = min(libero, l['unfulfilledQuantity'])
        if presi:
            scorta_libera[h][t] = libero - presi
            prese.setdefault(ordine, []).append((h, t, presi))
        return presi

    def dalle_stampe(negozio, ordine, l, pezzi):
        """Pezzi di questa riga la cui stampa è già in scorta: non si stampano (0 se nessuno)."""
        if negozio != NEGOZIO_SCORTE or pezzi <= 0 or not libreria_calzini.e_calzino(negozio, l) or libreria_calzini.personalizzata(l):
            return 0
        k = libreria_calzini.chiave(l)
        if not k:
            return 0
        if ordine in gia_prese or ordine in gia_stampe:   # ordine già scalato in un giro passato: le stesse prese
            for x in gia_stampe.get(ordine, []):
                if x[0] == k and x[2] > 0:
                    presi = min(x[2], pezzi)
                    x[2] -= presi
                    return presi
            return 0
        libero = stampe_libere.get(k, 0)
        presi = min(libero, pezzi)
        if presi:
            stampe_libere[k] = libero - presi
            prese.setdefault(ordine, []).append((k, 'STAMPA', presi))
        return presi

    # 4. File di stampa: esclusi gli ordini con articoli o scritte da modificare o da annullare, per non stampare un file sbagliato
    voci_stampa = []
    libreria = libreria_calzini.Libreria()
    if not fascia:
        # Solo i calzini recenti che la libreria non può sostituire
        aspetta_file([(o['name'], l['title'], url_file_stampa(l)) for n, _, _, _, ordini in per_negozio if n['id'] in NEGOZI_FILE_STAMPA
                      for o in ordini if (n['id'], o['name']) not in da_fermare
                      and (ora - leggi_data(o['createdAt'])).total_seconds() < ORE_ATTESA_FILE * 3600
                      for l in righe_ddt(o) if url_file_stampa(l) and not (n['id'] in NEGOZI_DTF and capo_dtf(l))
                      and (libreria_calzini.personalizzata(l) or not libreria.file(n['id'], l))], reg)
    senza_file = {n['id']: [] for n in negozi}
    esclusi = {n['id']: [] for n in negozi}
    for n, _, _, _, ordini in per_negozio:
        if n['id'] not in NEGOZI_FILE_STAMPA:
            continue
        for o in ordini:
            if (n['id'], o['name']) in da_fermare:
                esclusi[n['id']].append(o['name'])
                continue
            for l in righe_ddt(o):
                if libreria_calzini.e_flash_sale(l):
                    continue   # già stampato: solo sul DDT
                if n['id'] in NEGOZI_DTF and capo_dtf(l):
                    continue   # le t-shirt vanno nei fogli DTF
                pezzi = l['unfulfilledQuantity']
                scorta = dalla_scorta(n['id'], o['name'], l)
                if scorta:
                    l['_scorta'] = scorta   # sul DDT col riquadro SCORTA
                    pezzi -= scorta
                    if pezzi <= 0:
                        continue
                stampa = dalle_stampe(n['id'], o['name'], l, pezzi)
                if stampa:
                    l['_stampa'] = stampa   # sul DDT col puntino verde
                    pezzi -= stampa
                    if pezzi <= 0:
                        continue
                url = url_file_stampa(l)
                if url:
                    # "Personalizzato Bello ... ma la figa/il c***o": Customily dà solo lo sfondo, la scritta si aggiunge qui
                    finale = bello.finale_da_titolo(l['title']) if n['id'] == 'ciucciamilcalzino' else None
                    ritocco = (finale, bello.testo_cliente(l['customAttributes'])) if finale else None
                    voci_stampa.append((n['id'], o['name'], l['title'], url, pezzi, ritocco, (l, o['createdAt'])))
                    continue
                # Senza il file di Customily: quello messo a mano, quello già prodotto da Customily per lo stesso
                # calzino e colore (libreria), quello nostro sul NAS (Ciucciami: dentro libreria.file; Bienjugado Fun senza nome)
                calzino = libreria_calzini.e_calzino(n['id'], l)
                file = None
                if calzino and not libreria_calzini.personalizzata(l):
                    file = libreria.file(n['id'], l)
                if file is None and n['id'] == 'bienjugado':
                    file = file_fun(l)
                    if file is None and nomi_bienjugado.nome_cliente(l):   # Grid, Bolt, Madrid... col nome del cliente
                        try:
                            file = nomi_bienjugado.componi(l)
                        except Exception as e:
                            senza_file[n['id']].append(senza_file_motivo(o, l, f'nome non composto ({str(e)[:80]}), file da fare a mano'))
                            continue
                if file:
                    voci_stampa.append((n['id'], o['name'], l['title'], file, pezzi, None, None))
                elif calzino and not libreria_calzini.personalizzata(l):
                    dove = libreria.nome_a_mano(n['id'], l)
                    senza_file[n['id']].append(senza_file_motivo(o, l, (
                        f'non è nella libreria dei calzini, mettere il file in libreria-calzini/{dove}' if dove
                        else 'prodotto non più su Shopify, file da fare a mano')))
                elif serve_file(n['id'], l['title']):
                    senza_file[n['id']].append(senza_file_motivo(o, l))

    # PDF per negozio a gruppi di ORDINI_PER_FILE ordini: (negozio, ordine) dei file non riusciti, pdf_stampa[negozio] = [(file, pagine, ordini)]
    falliti_stampa = set()
    pdf_stampa = {}
    profilo_stampa = None
    if args.gruppi:
        # Solo DDT: i PDF di stampa ci sono già (fatti al giro), gli ordini di ognuno sono quelli col numero nel suo nome
        negozio_di = {v: k for k, v in NEGOZI_FILE_STAMPA.items()}
        ordini_di = {n['id']: ordini for n, _, _, _, ordini in per_negozio}
        for nome in args.gruppi:
            m = re.match(r'^(.+?) - (\d+)(?:-(\d+))?(?: parte \d+)?\.pdf$', nome)
            i = negozio_di.get(m.group(1)) if m else None
            if i is None:
                raise RuntimeError(f'--gruppi: "{nome}" non è il nome di un PDF di stampa')
            da, a = int(m.group(2)), int(m.group(3) or m.group(2))
            dentro = [o['name'] for o in sorted(ordini_di.get(i, []), key=lambda o: o['createdAt']) if da <= numero_ordine(o['name']) <= a]
            for o in dentro:
                if o in args.problemi and o not in esclusi[i]:
                    esclusi[i].append(o)
            dentro = [o for o in dentro if o not in esclusi[i]]
            pdf_stampa.setdefault(i, []).append((cartella / nome, 0, dentro))
            # Al giro questi ordini avevano il file (anche dalla libreria dei calzini, che qui può mancare)
            senza_file[i] = [x for x in senza_file[i] if not any(x.startswith((f'{o},', f'{o}:')) for o in dentro)]
    # Ordini con Flash Sale o calzini dalla scorta: i loro calzini da stampare in un PDF a parte, accanto al loro DDT
    speciali = {(n['id'], o['name']) for n, _, _, _, ordini in per_negozio for o in ordini if ordine_speciale(o)}
    pdf_speciali = {}
    dtf_a_mano = {n['id']: [] for n in negozi}

    def problemi_ddt(i, o):
        """Le righe della fascia in cima al DDT; vuoto se l'ordine è a posto."""
        nome, righe = o['name'], []
        if o in non_pagati[i]:
            righe.append(f'ORDINE NON PAGATO ({stato_pagamento(o)}): NON SPEDIRE')
        testi = [t for t in richieste.get((i, nome), []) if t]
        if nome in esclusi[i] or (i, nome) in da_fermare:
            righe.append('DA MODIFICARE, file di stampa non generato: ' + (' / '.join(testi) or "c'è una richiesta di modifica"))
        elif (i, nome) in richieste:
            righe.append('DA MODIFICARE: ' + ' / '.join(testi))
        trovati = []
        for x in senza_file[i] + dtf_a_mano[i] + avvisi_stampa[i]:
            if x.startswith((f'{nome},', f'{nome}:')):
                x = x[len(nome) + 1:].strip().split('. Personalizzazione: ')[0].split(', mettere il file in ')[0].split(' [errore ')[0]
                trovati.append(x if ': controllare la grafica ' in x else f'FILE MANCANTE: {x}')
        if (i, nome) in falliti_stampa:
            trovati.append("FILE DI STAMPA NON ANCORA RIUSCITO: esce più tardi, stamattina stessa")
        for l in righe_ddt(o):
            nomi = nome_non_pagato(l, o['lineItems']['nodes'])
            if nomi:
                trovati.append(f"NOME NON PAGATO: {l['title']} ha «{nomi}» nel file ma il cliente ha tolto Stampa Nome: "
                               "stampare senza nome")
        return righe + trovati

    def con_calzini(i, o):
        return any(not libreria_calzini.e_flash_sale(l) and (url_file_stampa(l) or libreria_calzini.e_calzino(i, l) or serve_file(i, l['title']))
                   and not (i in NEGOZI_DTF and capo_dtf(l)) for l in righe_ddt(o))

    # Gruppi di 10 ordini, gli stessi per il PDF di stampa e per il suo DDT: blocchi_stampa[negozio, cartella, speciali] = [(nome, ordini)].
    # Nei 10 contano anche gli ordini senza pagine col problema scritto sul DDT (non pagati, da modificare, file mancante);
    # quelli più vecchi di tutti, es. un non pagato di giorni fa, stanno in "DDT altri ordini"
    blocchi_stampa = {}
    for n, _, _, _, ordini in per_negozio:
        i = n['id']
        for dove in cartelle:
            qui = sorted([o for o in ordini + non_pagati[i] if cartella_di(i, o['name']) == dove], key=lambda o: o['createdAt'])
            blocchi_stampa[i, dove, True] = [(coppia_libera(dove, f"{NEGOZI_FILE_STAMPA.get(i, n['nome'])} - {SPECIALI} {intervallo(b)}"), b)
                                             for b in a_gruppi([o['name'] for o in qui if ordine_speciale(o)])]
            stampati = {v[1] for v in voci_stampa if v[0] == i}
            normali = [o for o in qui if not ordine_speciale(o)]
            primo = min((numero_ordine(o['name']) for o in normali if o['name'] in stampati), default=None)
            blocchi_stampa[i, dove, False] = [(None, b) for b in a_gruppi([
                o['name'] for o in normali if o['name'] in stampati
                or (primo is not None and numero_ordine(o['name']) >= primo and con_calzini(i, o) and problemi_ddt(i, o))])]
    for i, prefisso in ([] if args.gruppi else NEGOZI_FILE_STAMPA.items()):
        for dove, unico in [(c, u) for c in cartelle for u in (False, True)]:
            voci = [v[1:] for v in voci_stampa if v[0] == i and ((i, v[1]) in speciali) == unico and cartella_di(i, v[1]) == dove]
            if not voci:
                continue

            def alla_libreria(k, dati, voci=voci, i=i):
                riga, data = voci[k][5]
                libreria.registra(i, riga, voci[k][0], data, dati)

            def riserva(k, voci=voci, i=i):
                riga = voci[k][5] and voci[k][5][0]
                return libreria.file(i, riga) if riga and not libreria_calzini.personalizzata(riga) else None
            nome = f'{prefisso} - {SPECIALI}' if unico else prefisso
            falliti = list(range(len(voci)))
            for tentativo in range(3):   # un PDF non riuscito si rifà subito
                avvisi = []
                try:
                    if profilo_stampa is None:
                        profilo_stampa = trova_profilo_stampa(args.cartella / CARTELLA_PROTETTA) or b''
                    if not profilo_stampa and not unico:
                        avvisi.append(f'PDF SENZA il profilo {NOME_PROFILO} (file {PROFILO_STAMPA} non trovato): i colori non sono quelli di Illustrator')
                    creati, falliti = crea_pdf_stampa(dove, nome, voci, avvisi, profilo_stampa or None, alla_libreria, riserva=riserva,
                                                      blocchi=blocchi_stampa[i, dove, unico])
                    avvisi_stampa[i] += avvisi
                    if creati:
                        (pdf_speciali if unico else pdf_stampa).setdefault(i, []).extend(creati)
                    break
                except Exception as e:
                    if tentativo < 2:
                        reg.scrivi(f'{nome}: PDF non riuscito, riprovo ({type(e).__name__}: {str(e)[:100]})')
                        time.sleep(10)
                        continue
                    falliti_stampa |= {(i, v[0]) for v in voci}
                    errori.append(f"{nomi[i]}: PDF dei file di stampa{f' {SPECIALI}' if unico else ''} non riuscito, si riprova da solo ({type(e).__name__}: {str(e)[:100]})")
                    errori_negozio[i] = errori[-1]
                    problemi[i].append(errori[-1])
            if falliti:
                args.recuperi.append((f"{nomi[i]}: {', '.join(f'{voci[k][0]} {voci[k][1]}' for k in falliti)}",
                                      recupero_calzini(dove, f'{prefisso} - {RECUPERATI}', [voci[k] for k in falliti], i, profilo_stampa or None)))
    try:
        if not args.gruppi:
            libreria.salva()
    except Exception as e:
        reg.scrivi(f'ATTENZIONE: libreria calzini non salvata ({type(e).__name__}: {str(e)[:100]})')

    # 4b. Fogli DTF: grafiche delle t-shirt, nomi e bandiere, in una cartellina dentro quella del giorno.
    # Esclusi gli ordini da modificare, come per i file di stampa
    dtf_creati = {}
    for n, _, _, _, ordini in per_negozio:
        if n['id'] not in NEGOZI_DTF:
            continue
        voci = [(o['name'], l['title'], l['variantTitle'], l['customAttributes'], l['unfulfilledQuantity'])
                for o in ordini if (n['id'], o['name']) not in da_fermare for l in righe_ddt(o)]
        try:
            import dtf   # qui: se mancano le librerie si ferma solo questa parte
            # Fuori dal Mac (server) il font dei nomi arriva con la libreria
            if not Path(dtf.FONT_NOME).exists():
                dtf.FONT_NOME = str(args.cartella / dtf.CARTELLA_LIBRERIA / 'fonts' / 'Impact.ttf')
            voci = [v for v in voci if dtf.tipo_capo(v[1], v[2])]
            if not voci:
                continue
            # Mac in sede: direttamente in "1. Stampare/1 - Ordini sito" sul NAS, non nei file del mattino.
            # Se il NAS non c'è restano nella cartella del giorno, con l'avviso nel riepilogo
            sotto = cartella_ordini_siti(reg) if not args.gruppi else Path(tempfile.mkdtemp())   # solo DDT: fogli buttati
            if sotto is None:
                sotto = cartella / f"{NEGOZI_DTF[n['id']]} - DTF"
                sotto.mkdir(exist_ok=True)
                if os.environ.get('CS_CARTELLA_STAMPARE'):
                    avvisi_stampa[n['id']].append(f'fogli DTF NON in "1. Stampare" (NAS non raggiungibile): sono nella cartella del giorno, "{sotto.name}"')
            def fogli(dove, voci=voci, n=n):
                dove.mkdir(parents=True, exist_ok=True)
                prima = set(dove.iterdir())
                try:
                    return dtf.crea_fogli(dove, NEGOZI_DTF[n['id']], voci, dtf.Libreria(args.cartella / dtf.CARTELLA_LIBRERIA),
                                          anteprime=dove.is_relative_to(cartella))
                except Exception:   # niente fogli a metà: si rifanno tutti
                    for p in set(dove.iterdir()) - prima:
                        if p.name.startswith(NEGOZI_DTF[n['id']]):
                            p.unlink(missing_ok=True)
                    raise
            riparo = cartella / f"{NEGOZI_DTF[n['id']]} - DTF"
            try:
                creati, a_mano, _ = fogli(sotto)
            except Exception as e:   # es. il NAS che non lascia scrivere: subito nella cartella del giorno
                reg.scrivi(f"{n['nome']}: fogli DTF non riusciti, riprovo nella cartella del giorno ({type(e).__name__}: {str(e)[:100]})")
                try:
                    creati, a_mano, _ = fogli(riparo)
                except Exception:
                    args.recuperi.append((f"{n['nome']}: fogli DTF", lambda fogli=fogli, riparo=riparo: (
                        [p for p, _ in fogli(riparo)[0]], None)))
                    raise
                avvisi_stampa[n['id']].append(f'fogli DTF NON in "1. Stampare": sono nella cartella del giorno, "{riparo.name}"')
            dtf_creati[n['id']] = creati
            dtf_a_mano[n['id']] = a_mano
        except Exception as e:
            falliti_stampa |= {(n['id'], v[0]) for v in voci}
            errori.append(f"{n['nome']}: fogli DTF non riusciti, si riprova da solo ({type(e).__name__}: {str(e)[:100]})")
            errori_negozio[n['id']] = errori[-1]
            problemi[n['id']].append(errori[-1])

    # 5. PDF dei DDT. I file non generati, ognuno col perché accanto, vanno nel registro
    ordini_di = {n['id']: ordini for n, _, _, _, ordini in per_negozio}
    blocchi = []
    for n in negozi:
        i = n['id']
        ordini = ordini_di.get(i)
        fare = [(x, True) for x in problemi[i] + avvisi_stampa[i] + dtf_a_mano[i] + senza_file[i]]
        for num in esclusi[i]:
            testi = '; '.join(t for t in richieste.get((i, num), []) if t)
            fare.append((f"{num}: file non generato, c'è una richiesta di modifica" + (f" ({testi})" if testi else ''), True))
        if i in NEGOZI_FILE_STAMPA or i in NEGOZI_DTF:
            for o in non_pagati[i]:
                fare.append((f"{o['name']}: file non generato, ordine non pagato ({stato_pagamento(o)})", True))
        quanti = 'ordini non letti' if ordini is None else f"{len(ordini)} {'ordine' if len(ordini) == 1 else 'ordini'}"
        blocchi.append((n['nome'], quanti, fare, []))

    # DDT divisi (richiesta utente 2026-12-10): accanto a ogni PDF di stampa il suo DDT, con gli stessi ordini nello
    # stesso ordine ("Ciucciami - 6373-6390 DDT.pdf"). Niente più "DDT ordini con problemi" (2026-12-21): gli ordini con un
    # problema stanno al loro posto tra gli altri, col problema scritto in cima al DDT.
    # Gli altri ordini senza PDF di stampa (DTF, Ronin Tape, Asteroidi...) in "<negozio> - DDT altri ordini 6373-6390.pdf"
    # Ogni ordine con prodotti Flash Sale o calzini dalla scorta sta a parte in "Ciucciami - Flash Sale e scorte 6373-6390 DDT.pdf",
    # accanto a "Ciucciami - Flash Sale e scorte 6373-6390.pdf" coi suoi calzini da stampare (2026-12-19; prima «DDT Flash Sale» coi misti nelle Keywords)
    cache = {}
    def gruppo_di(i, o):
        """Il PDF di stampa accanto a cui va il DDT di un ordine rimasto senza pagine: quello del suo gruppo di 10.
        None (DDT altri ordini) se non sta in nessun gruppo o il gruppo non ha pagine."""
        dove = cartella_di(i, o['name'])
        if args.gruppi:   # PDF già fatti: quello col suo numero
            if not con_calzini(i, o):
                return None
            prima = [k for k, (f, _, nomi_gruppo) in enumerate(pdf_stampa.get(i, []))
                     if nomi_gruppo and f.parent == dove and min(map(numero_ordine, nomi_gruppo)) <= numero_ordine(o['name'])]
            return prima[-1] if prima else None
        blocco = next((set(b) for _, b in blocchi_stampa.get((i, dove, False), []) if o['name'] in b), set())
        return next((k for k, (_, _, nomi_gruppo) in enumerate(pdf_stampa.get(i, [])) if blocco & set(nomi_gruppo)), None)

    def scrivi_ddt(dove, nome, voci):
        """voci = [(negozio, shop, ordine)]. Torna le pagine scritte."""
        finale = nome_libero(dove, nome)
        tmp = finale.with_suffix('.part')
        c = canvas.Canvas(str(tmp), pagesize=A4)
        for n, shop, o in voci:
            disegna_ddt(c, o, shop, problemi_ddt(n['id'], o), cache, n['id'] in NEGOZI_DDT_ARTICOLI,
                        n['id'] in NEGOZI_DDT_ORDINATI, exchange=(n['id'], o['name']) in exchange)
        pagine = c.getPageNumber() - 1
        c.save()
        conferma_pdf(tmp, finale, pagine)
        file_ddt.append(finale)
        return pagine

    file_ddt = []
    pagine_ddt = 0
    for n, shop, ordini, dove in [(n, shop, ordini, c) for n, _, shop, _, ordini in per_negozio for c in cartelle]:
        i = n['id']
        resto = {o['name']: o for o in ordini + non_pagati[i] if cartella_di(i, o['name']) == dove}
        if i in NEGOZI_DDT_UNICO:
            if resto:
                tutti = sorted(resto.values(), key=lambda o: numero_ordine(o['name']))
                pagine_ddt += scrivi_ddt(dove, f"{NEGOZI_FILE_STAMPA.get(i, n['nome'])} - DDT {intervallo([o['name'] for o in tutti])}.pdf",
                                         [(n, shop, o) for o in tutti])
            continue
        # Flash Sale e calzini dalla scorta (2026-12-19): in DDT a parte, accanto al PDF dei loro calzini da stampare
        for nome, blocco in blocchi_stampa[i, dove, True]:
            pagine_ddt += scrivi_ddt(dove, f'{nome} DDT.pdf', [(n, shop, resto.pop(x)) for x in blocco])
        con_pagine = {x for _, _, nomi_gruppo in pdf_stampa.get(i, []) for x in nomi_gruppo}
        aggiunti = {}   # ordini col problema, senza pagine nel PDF di stampa: al loro posto tra gli altri
        for o in resto.values():
            if o['name'] not in con_pagine and problemi_ddt(i, o):
                aggiunti.setdefault(gruppo_di(i, o), []).append(o['name'])
        for k, (finale, _, nomi_gruppo) in enumerate(pdf_stampa.get(i, [])):
            if finale.parent != dove:
                continue
            nomi_ddt = list(nomi_gruppo) + aggiunti.get(k, [])
            if aggiunti.get(k):
                nomi_ddt.sort(key=lambda x: numero_ordine(x))
            voci = [(n, shop, resto.pop(x)) for x in nomi_ddt if x in resto]
            if voci:
                pagine_ddt += scrivi_ddt(dove, f'{finale.stem} DDT.pdf', voci)
        for blocco in a_gruppi(sorted(resto.values(), key=lambda o: o['createdAt'])):
            pagine_ddt += scrivi_ddt(dove, f"{NEGOZI_FILE_STAMPA.get(i, n['nome'])} - DDT altri ordini {intervallo([o['name'] for o in blocco])}.pdf",
                                     [(n, shop, o) for o in blocco])

    # 6. Tag: per tutti i DDT salvati. Un file non riuscito non rimanda l'ordine a domani: si riprova dopo il giro
    taggati, saltati = 0, []
    fatti = {}
    for n, s, _, permessi, ordini in per_negozio:
        for o in ordini:
            if not applica:
                saltati.append(f"{n['nome']} {o['name']}: {'rigenerato' if fascia else 'prova'}, tag non messo")
                continue
            if 'write_orders' not in permessi:
                saltati.append(f"{n['nome']} {o['name']}: manca il permesso write_orders")
                continue
            try:
                ris = s.chiama(AGGIUNGI_TAG, id=o['id'], tags=[TAG_AUTOMAZIONE])['tagsAdd']
                if ris['userErrors']:
                    raise RuntimeError(ris['userErrors'][0]['message'])
                taggati += 1
                fatti.setdefault(n['id'], []).append(o['name'])
            except Exception as e:
                errori.append(f"{n['nome']} {o['name']}: tag non messo ({str(e)[:80]})")
                errori_negozio[n['id']] = errori[-1]

    # 6b. Scorte: si tolgono dal foglio solo i calzini degli ordini col tag messo
    if prese:
        reg.scrivi('Dalla scorta: ' + '; '.join(f"{o} {h} {t} x{k}" for o, v in prese.items() for h, t, k in v))
    da_scalare = [{'ordine': o, 'h': h, 't': t, 'n': k} for o, v in prese.items() if o in fatti.get(NEGOZIO_SCORTE, []) for h, t, k in v]
    if applica and not fascia and da_scalare:
        try:
            r = chiama_gestionale('tc_mattino_scorte_scala', p_negozio=NEGOZIO_SCORTE, p_giorno=oggi.isoformat(), p_prese=da_scalare)
            reg.scrivi(f"Scorte dei calzini: tolti {r['tolti']} pezzi e {r.get('stampe', 0)} stampe dal foglio Tutti i calzini")
        except Exception as e:
            errori.append(f"Scorte dei calzini NON tolte dal foglio ({type(e).__name__}: {str(e)[:100]}): "
                          + '; '.join(f"{x['ordine']} {x['h']} {x['t']} x{x['n']}" for x in da_scalare))

    bloccati = [x for x in saltati if 'prova' not in x and 'rigenerato' not in x]
    if applica:
        for i, avvisi in avvisi_stampa.items():
            if avvisi:
                errori_negozio[i] = avvisi[-1]
        esito = {n['id']: {'fatti': fatti.get(n['id'], []), 'errore': errori_negozio.get(n['id'])} for n in dati['negozi']}
        try:   # i file si caricano comunque: il 2026-12-15 un errore qui ha lasciato vuote le Stampe del giorno
            risposta = invia_esito(not errori_negozio, esito)
            reg.scrivi(f"Centro di controllo: {risposta['ordini_avanzati']} ordini passati alla preparazione")
        except Exception as e:
            errori.append(f"Esito non arrivato al Centro di controllo ({type(e).__name__}: {str(e)[:120]})")
    # 7. Copia nella scheda "File del mattino": dopo tag ed esito, così un problema qui non ferma la stampa
    tutto_caricato = False
    try:
        non_caricati = []
        for c in cartelle:   # quello che c'era già (giro di ieri) non si ricarica
            gia = GIA_NEL_GESTIONALE.get(c, ())
            non_caricati += carica_nel_gestionale(c, reg, solo={p for p in c.rglob('*') if p.parent != c or p.name not in gia})
        errori += [f"File del mattino non caricato nel gestionale: {x}" for x in non_caricati]
        tutto_caricato = not non_caricati
    except Exception as e:
        errori.append(f"File del mattino non caricati nel gestionale ({type(e).__name__}: {str(e)[:120]})")

    n_ordini = sum(len(x[4]) for x in per_negozio)
    tutti_pdf = [x for d in (pdf_stampa, pdf_speciali) for v in d.values() for x in v]
    pagine_stampa = sum(pag for _, pag, _ in tutti_pdf)
    mb_stampa = sum(f.stat().st_size for f, _, _ in tutti_pdf if f.exists()) // 1024 ** 2
    reg.scrivi(f"--- {dt.datetime.now(ROMA):%Y-%m-%d %H:%M} {'giro vero' if applica else 'rigenerazione, nessun tag' if fascia else 'prova, nessun tag'}")
    reg.scrivi(f"Cartella: {cartella}" + (f"; {len(dopo)} ordini dopo mezzanotte in {cartella_dopo.name}: {', '.join(sorted(x for _, x in dopo))}" if dopo else ''))
    reg.scrivi(f"DDT: {n_ordini} ordini, {len(file_ddt)} PDF, {pagine_ddt} pagine, {sum(f.stat().st_size for f in file_ddt) // 1024} KB")
    reg.scrivi(f"DTF: {sum(len(v) for v in dtf_creati.values())} fogli, {sum(len(v) for v in dtf_a_mano.values())} pezzi da fare a mano")
    reg.scrivi(f"Stampa: {pagine_stampa} pagine, {mb_stampa} MB"
               + ''.join(f" ({nomi[i]}: {len(v)} PDF, {sum(pag for _, pag, _ in v)} pagine)" for i, v in sorted(pdf_stampa.items()))
               + ''.join(f" ({nomi[i]} {SPECIALI}: {sum(pag for _, pag, _ in v)} pagine)" for i, v in sorted(pdf_speciali.items())))
    conta = lambda d: sum(len(v) for v in d.values())
    reg.scrivi(f"Non pagati (solo DDT): {conta(non_pagati)}")
    reg.scrivi(f"Da modificare: {len(richieste)}, righe senza file: {conta(senza_file)}")
    reg.scrivi(f"Tag messi: {taggati}, non messi: {len(saltati)}, tempo: {time.time() - inizio:.0f} s")
    for x in errori + [x for v in avvisi_stampa.values() for x in v] + avvisi_mail + bloccati:
        reg.scrivi(f'ATTENZIONE: {x}')
    # I file non generati (le righe "[ ]" le legge anche il server: righe_riepilogo)
    for nome, quanti, fare, info in blocchi:
        reg.scrivi(f"\n{nome}{f' ({quanti})' if quanti else ''}")
        for testo, _ in fare:
            reg.scrivi(f'[ ] {testo}')
        for titolo, voci in info:
            if voci:
                reg.scrivi(f"    {titolo}: {', '.join(voci)}")
    # Server: il disco non è di nessuno, i file stanno nel gestionale. Si cancella solo se è arrivato tutto
    if os.environ.get('CS_CANCELLA_DOPO_CARICAMENTO') and tutto_caricato:
        for c in cartelle:
            shutil.rmtree(c)
            reg.scrivi(f'Cartella locale {c.name} cancellata: i file sono nel gestionale')
    codice = 1 if errori or any(avvisi_stampa.values()) or avvisi_mail or bloccati else 0
    stato = ('errore' if codice else 'ok') if applica else 'prova'
    return codice, stato, {'ordini': n_ordini, 'pagine_stampa': pagine_stampa, 'tag': taggati}


if __name__ == '__main__':
    sys.exit(main())
