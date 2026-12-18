#!/usr/bin/python3
"""T&C Factory — cartella DTF "1. Stampare" sul NAS → gestionale.

Gira ogni 10 minuti sul Mac mini (crontab di csauto, ai minuti 0, 10, 20…; mai insieme a bozze_nas.py), così funziona per tutti i PC,
anche Windows, senza collegare niente nel browser:
  • abbina ogni sottocartella a un ordine della lista DTF interno → Da stampare
    (la lista la pubblica il gestionale in app_settings 'dtf_lista', già in ordine);
  • legge misura e pezzi dei file nuovi e scrive file e metri sull'ordine;
  • non numera né riordina le cartelle (tolto il 2026-11-26): i numeri messi prima si tolgono una volta.
Le cartelle "Stampato" e "PDF originali" sono escluse; i file sciolti si abbinano col loro nome e non si rinominano.
File sciolti palesemente dello stesso ordine (stesse prime parole) → in una cartella col nome comune.
PDF senza TIF accanto → task "Creare il file TIF"; dal task "Genera TIFF automatico" (riduzione 0-3 px)
li converte dtf_tiff.py (venv a parte) e i PDF vanno nella sottocartella "PDF originali".
Non toglie mai file dagli ordini (quelli spostati in Stampato restano nei metri).
Stesse regole di js/dtf-misure.js e js/dtf-cartella.js. Solo libreria standard.

Uso:  dtf_cartella.py [--prova] [--cartella PERCORSO]
  --prova  legge e stampa cosa farebbe, senza scrivere né rinominare

Config (fuori dal repository, il repo è pubblico):
  ~/Library/Application Support/TC DTF/config.json  { "url", "anon", "chiave" }
"""
import argparse
import base64
import fcntl
import filecmp
import hashlib
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

CARTELLA = '/Volumes/DATI/DTF/1. Stampa/1. Stampare'
DIR_DATI = os.path.expanduser('~/Library/Application Support/TC DTF')
CONFIG = os.path.join(DIR_DATI, 'config.json')
STATO = os.path.join(DIR_DATI, 'stato.json')

EXT = re.compile(r'\.(tiff?|pdf|png|jpe?g)$', re.I)
SALTA_DIR = re.compile(r'stampato|^\s*pdf originali\s*$', re.I)
# PDF convertiti in TIF: messi da parte qui (esclusa dalla lettura, così i metri non contano due volte)
PDF_DIR = 'PDF originali'
TIFF_PY = os.path.join(DIR_DATI, 'venv', 'bin', 'python')
TIFF_SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'dtf_tiff.py')
TIFF_ICC = os.path.join(DIR_DATI, 'fogra39.icc')
# File sciolti raggruppati: parole che non dicono di chi è il file (non bastano per fare una cartella)
GENERICHE = {'fronte', 'retro', 'dietro', 'davanti', 'lato', 'cuore', 'manica', 'maniche', 'petto', 'spalla', 'logo',
             'dtf', 'stampa', 'stampare', 'file', 'copia', 'nuovo', 'nuova', 'front', 'back', 'left', 'right', 'sx', 'dx',
             'bianco', 'nero', 'colore', 'pz', 'pezzi', 'pezzo', 'tif', 'tiff', 'pdf', 'png', 'jpg', 'def', 'definitivo', 'ok',
             'ordine', 'ordini', 'sito', 'siti', 'shop', 'shopify', 'negozio', 'negozi'}
# Lavorazioni per i negozi (file o cartelle "ordine-bienjugado", "ordini-boxfactorylab", "ordini-sito"…):
# prima di tutto nella coda, anche del conto terzi. Il confronto è sul nome senza spazi né segni.
NEGOZI = [
    ('Bienjugado', re.compile(r'bienjugado')),
    ('Box Factory Lab', re.compile(r'boxfactory|\bbfl\b')),
    ('Ciucciami il Calzino', re.compile(r'ciucciami|calzino')),
    ('Asteroidi Store', re.compile(r'asteroidi')),
    ('Live Printing', re.compile(r'liveprinting')),
    ('Negozi', re.compile(r'ordin[ei](?:dal)?(?:sit[oi]|shop|shopify|negozi[oi]?)|^(?:sit[oi]|shop|shopify|negozi[oi]?)(?:ordin[ei])? ')),
]
SCIOLTI_ATTESA = 120   # secondi senza modifiche prima di spostare un file sciolto
URGENZE = re.compile(r'urgenz[ae]', re.I)   # conto terzi: cartella letta anche se sta in radice
CT_DALLE, CT_ALLE = (6, 0), (17, 0)   # conto terzi: orario in cui si guarda il Drive (tutti i giorni)
NUMERO = re.compile(r'^\d{1,3}\s*-\s*')
# File da stampare con la colla nera: dalle cartelle degli ordini, sciolti, nella cartella "COLLA NERA"
COLLA_NERA = 'COLLA NERA'
COLLA_DIR = re.compile(r'colla\s*nera', re.I)
COLLA_FILE = re.compile(r'(?<![a-z])(colla\s*nera|leggings?|shorts?|soft\s*shell|k\s*way|wind\s*stopper|nylon)', re.I)
COLLA_ATTESA = 120   # secondi senza modifiche prima di spostare (file ancora in caricamento)
DPI_DEFAULT = 300
CM_INCH = 2.54


# ── Database ──

def rpc(cfg, funzione, dati):
    req = urllib.request.Request(
        f"{cfg['url']}/rest/v1/rpc/{funzione}", data=json.dumps(dati).encode(),
        headers={'apikey': cfg['anon'], 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


# ── Pezzi e metri (come DtfMisure) ──

def parse_pz(name):
    base = re.sub(r'\.[a-z0-9]{2,5}$', '', name, flags=re.I)
    m = (re.search(r'(\d+)\s*pz\b', base, re.I) or re.search(r'\bpz\s*(\d+)', base, re.I)
         or re.search(r'(\d+)\s*pz', base, re.I))
    n = int(m.group(1)) if m else 0
    return (n, True) if n > 0 else (1, False)


def layout(w, h, pz, roll, gap):
    if not (w and w > 0 and h and h > 0):
        return {'error': 'misura mancante'}
    pz = max(1, int(pz or 1))

    def prova(across, along, rotated):
        per_row = math.floor((roll + gap) / (across + gap))
        if per_row < 1:
            return None
        rows = math.ceil(pz / per_row)
        return {'cm': rows * along + (rows - 1) * gap, 'perRow': per_row, 'rows': rows, 'rotated': rotated}

    opts = [o for o in (prova(w, h, False), prova(h, w, True)) if o]
    if not opts:
        return {'error': f'più largo del rotolo ({roll:g} cm)'}
    best = min(opts, key=lambda o: o['cm'])
    # math.floor(+0.5) come Math.round del gestionale (round di Python arrotonda lo 0,5 al pari)
    return {'metri': math.floor(best['cm'] + 0.5) / 100, 'perRow': best['perRow'], 'rotated': best['rotated']}


def js_round1(x):
    return math.floor(x * 10 + 0.5) / 10


def da_pixel(w, h, dpi, fonte):
    ipot = not (dpi and dpi > 0)
    d = DPI_DEFAULT if ipot else dpi
    cm = lambda px: js_round1(px / d * CM_INCH)
    return {'w_cm': cm(w), 'h_cm': cm(h), 'fonte': fonte, 'dpi': round(d), 'dpi_ipotizzato': ipot}


# ── Misura di stampa dal file (solo intestazioni) ──

def leggi_tif(f):
    head = f.read(16)
    bo = {b'II': '<', b'MM': '>'}.get(head[:2])
    if not bo:
        raise ValueError('TIFF non valido')
    ver = struct.unpack(bo + 'H', head[2:4])[0]
    big = ver == 43
    if not big and ver != 42:
        raise ValueError('TIFF non valido')
    ifd = struct.unpack(bo + ('Q' if big else 'I'), head[8:16] if big else head[4:8])[0]
    f.seek(ifd)
    n = struct.unpack(bo + ('Q' if big else 'H'), f.read(8 if big else 2))[0]
    size = 20 if big else 12
    d = f.read(n * size)
    tags = {}
    for i in range(n):
        o = i * size
        tag, typ = struct.unpack(bo + 'HH', d[o:o + 4])
        val = o + (12 if big else 8)
        if tag not in (256, 257, 282, 283, 296):
            continue
        if typ == 3:
            tags[tag] = struct.unpack(bo + 'H', d[val:val + 2])[0]
        elif typ == 4:
            tags[tag] = struct.unpack(bo + 'I', d[val:val + 4])[0]
        elif typ == 16:
            tags[tag] = struct.unpack(bo + 'Q', d[val:val + 8])[0]
        elif typ == 5:
            off = struct.unpack(bo + ('Q' if big else 'I'), d[val:val + (8 if big else 4)])[0]
            pos = f.tell()
            f.seek(off)
            num, den = struct.unpack(bo + 'II', f.read(8))
            f.seek(pos)
            tags[tag] = num / den if den else 0
    w, h = tags.get(256), tags.get(257)
    if not w or not h:
        raise ValueError('dimensioni TIFF non trovate')
    unit = tags.get(296, 2)
    dpi = tags.get(282) or 0
    if unit == 3:
        dpi *= CM_INCH
    elif unit == 1:
        dpi = 0
    return da_pixel(w, h, dpi, 'tif')


def leggi_png(f):
    buf = f.read(4 * 1024 * 1024)
    if buf[:4] != b'\x89PNG':
        raise ValueError('PNG non valido')
    off, w, h, dpi = 8, 0, 0, 0
    while off + 8 <= len(buf):
        ln = struct.unpack('>I', buf[off:off + 4])[0]
        typ = buf[off + 4:off + 8]
        if typ == b'IHDR':
            w, h = struct.unpack('>II', buf[off + 8:off + 16])
        if typ == b'pHYs' and buf[off + 16] == 1:
            dpi = struct.unpack('>I', buf[off + 8:off + 12])[0] * 0.0254
        if typ in (b'IDAT', b'IEND'):
            break
        off += 12 + ln
    if not w or not h:
        raise ValueError('dimensioni PNG non trovate')
    return da_pixel(w, h, dpi, 'png')


def leggi_jpg(f):
    buf = f.read(1024 * 1024)
    if buf[:2] != b'\xff\xd8':
        raise ValueError('JPG non valido')
    off, w, h, dpi = 2, 0, 0, 0
    while off + 4 <= len(buf):
        if buf[off] != 0xFF:
            off += 1
            continue
        marker = buf[off + 1]
        ln = struct.unpack('>H', buf[off + 2:off + 4])[0]
        if marker == 0xE0 and buf[off + 4:off + 8] == b'JFIF':
            unit, dens = buf[off + 11], struct.unpack('>H', buf[off + 12:off + 14])[0]
            dpi = dens if unit == 1 else dens * CM_INCH if unit == 2 else 0
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            h, w = struct.unpack('>HH', buf[off + 5:off + 9])
            break
        off += 2 + ln
    if not w or not h:
        raise ValueError('dimensioni JPG non trovate')
    return da_pixel(w, h, dpi, 'jpg')


def leggi_pdf(f):
    # Prima pagina: /MediaBox (o /CropBox) in chiaro; se è compressa la misura va messa a mano
    buf = f.read(2 * 1024 * 1024).decode('latin-1')
    num = r'(-?[\d.]+)'
    m = re.search(r'/(?:CropBox|MediaBox)\s*\[\s*' + r'\s+'.join([num] * 4) + r'\s*\]', buf)
    if not m:
        raise ValueError('misura PDF non trovata')
    x0, y0, x1, y1 = map(float, m.groups())
    cm = lambda pt: js_round1(abs(pt) / 72 * CM_INCH)
    return {'w_cm': cm(x1 - x0), 'h_cm': cm(y1 - y0), 'fonte': 'pdf'}


def misura_da(f, name):
    name = name.lower()
    try:
        if name.endswith('.pdf'):
            return leggi_pdf(f)
        if re.search(r'\.tiff?$', name):
            return leggi_tif(f)
        if name.endswith('.png'):
            return leggi_png(f)
        if re.search(r'\.jpe?g$', name):
            return leggi_jpg(f)
    except Exception as e:
        print(f'  illeggibile {name}: {e}', file=sys.stderr)
        return {'fonte': 'illeggibile'}
    return {'fonte': 'formato'}


def leggi_misura(path):
    try:
        with open(path, 'rb') as f:
            return misura_da(f, path)
    except OSError as e:
        print(f'  illeggibile {path}: {e}', file=sys.stderr)
        return {'fonte': 'illeggibile'}


def descrivi(path, name, roll, gap, misura=None):
    pz, trovati = parse_pz(name)
    f = {'name': name, 'pz': pz, 'pz_trovati': trovati, **(misura if misura is not None else leggi_misura(path))}
    r = layout(f.get('w_cm'), f.get('h_cm'), pz, roll, gap)
    f.update({'metri': None if 'error' in r else r['metri'], 'errore': r.get('error'),
              'per_riga': r.get('perRow'), 'ruotato': bool(r.get('rotated'))})
    return f


# ── Abbinamento cartella → ordine (come DtfCartella.abbina) ──

def tokens(s):
    s = unicodedata.normalize('NFD', str(s or ''))
    s = ''.join(c for c in s if not unicodedata.combining(c)).lower()
    return ['crossfit' if t == 'cf' else t for t in re.sub(r'[^a-z0-9]+', ' ', s).split()]


def core(s):
    return ''.join(t for t in tokens(s) if t != 'crossfit')


def abbina(nome, ordini):
    fc, ft = core(nome), set(tokens(nome))
    if len(fc) < 4:
        return None
    best, best_score, pari = None, 0, False
    for o in ordini:
        n = core(o.get('nome'))
        if len(n) < 4 or not (n in fc or fc in n):
            continue
        bonus = sum(1 for t in tokens(o.get('descr')) if len(t) >= 4 and t in ft)
        score = (20 if fc == n else 10) + bonus
        if score > best_score:
            best, best_score, pari = o, score, False
        elif score == best_score:
            pari = True
    return 'ambiguo' if pari else best


def abbina_descr(nome, ordini):
    """Nessun ordine col nome della cartella: si guarda la descrizione dell'ordine
    (ordine CARMELO, descrizione DELFINO → cartella "delfino"). None, ordine o 'ambiguo'."""
    fc, ft = core(nome), [t for t in tokens(nome) if t != 'crossfit']
    if len(fc) < 4:
        return None
    best, best_score, pari = None, 0, False
    for o in ordini:
        dc, dt = core(o.get('descr')), set(tokens(o.get('descr')))
        if len(dc) < 4:
            continue
        if fc == dc:
            score = 3
        elif dc in fc:                                   # "delfino felpe" ↔ descrizione "Delfino"
            score = 2
        elif all(t in dt for t in ft):                   # "delfino" ↔ descrizione "Felpe Delfino 2026"
            score = 1
        else:
            continue
        if score > best_score:
            best, best_score, pari = o, score, False
        elif score == best_score:
            pari = True
    return 'ambiguo' if pari else best


def nome_con_ordine(dir_name, nome_ordine):
    """Nome corretto della cartella abbinata con la descrizione: "delfino" → "CARMELO - delfino"."""
    return f"{nome_ordine.replace('/', '-').strip()} - {base(dir_name).strip()}"


def rinomina_cartella(cartella, g, nome_ordine, prova):
    """Mette il nome dell'ordine davanti alla cartella abbinata con la descrizione, così dopo si abbina
    per nome. Solo con file fermi da 2 minuti e se il nome nuovo è libero. Ritorna 'vecchio → nuovo' o None."""
    vecchio, nuovo = g['dir'], nome_con_ordine(g['dir'], nome_ordine)
    src, dest = os.path.join(cartella, vecchio), os.path.join(cartella, nuovo)
    if nuovo == vecchio or os.path.exists(dest):
        return None
    if any(time.time() - os.stat(fl['abs']).st_mtime < 120 for fl in g['files']):
        return None
    if not prova:
        os.rename(src, dest)
        g.update({'dir': nuovo, 'nome': base(nuovo), 'files': files_di(dest, nuovo)})
    return f'{vecchio} → {nuovo}'


def proprietario(nome_cartella, ordini, items_db, preparati):
    """Più ordini con lo stesso nome (es. due CROSSFIT MONZA): la cartella è dell'ordine per cui
    l'ha creata l'automazione, oppure di quello che ha già i suoi file. None se non si capisce."""
    ids = {o['id'] for o in ordini}
    oid = (preparati or {}).get(nome_cartella)
    if oid in ids:
        return oid
    k = base(nome_cartella).strip().lower()
    con_file = [o['id'] for o in ordini if any(x.get('cartella') and base(x['cartella'].split('/')[0]).strip().lower() == k
                                                for x in (items_db.get(o['id']) or []))]
    return con_file[0] if len(con_file) == 1 else None


def negozio(nome):
    """Nome del negozio se la cartella o il file sciolto è una lavorazione per i negozi, altrimenti None."""
    tk = tokens(base(nome))
    t = ''.join(tk) + ' ' + ' '.join(tk)   # unito ("ordinesito") e a parole ("bfl" solo da solo)
    return next((label for label, rx in NEGOZI if rx.search(t)), None)


def base(nome):
    return NUMERO.sub('', nome)


def chiave(path):
    a, _, r = path.partition('/')
    return base(a) + ('/' + r if r else '')


# ── Cartella ──

def salta(name):
    return name.startswith('.') or name.lower() in ('thumbs.db', 'desktop.ini')


def files_di(dir_path, rel):
    out = []
    for name in sorted(os.listdir(dir_path)):
        if salta(name):
            continue
        p = os.path.join(dir_path, name)
        if os.path.isdir(p):
            if not SALTA_DIR.search(name):
                out += files_di(p, f'{rel}/{name}')
        elif EXT.search(name):
            out.append({'abs': p, 'path': f'{rel}/{name}', 'name': name})
    return out


def gruppi_di(cartella):
    gruppi = []
    for name in sorted(os.listdir(cartella)):
        if salta(name):
            continue
        p = os.path.join(cartella, name)
        if os.path.isdir(p):
            if not SALTA_DIR.search(name):
                gruppi.append({'nome': base(name), 'dir': name, 'files': files_di(p, name)})
        elif EXT.search(name):
            gruppi.append({'nome': re.sub(r'\.[a-z0-9]{2,5}$', '', name, flags=re.I),
                           'files': [{'abs': p, 'path': name, 'name': name}], 'sciolto': True})
    return gruppi


def cartella_colla(cartella):
    return next((n for n in sorted(os.listdir(cartella)) if os.path.isdir(os.path.join(cartella, n))
                 and COLLA_DIR.fullmatch(base(n).strip())), None)


def sposta_colla_nera(cartella, prova, escluse=()):
    """File con "colla nera", "leggings", "short", "soft shell", "kway", "windstopper" o "nylon" nel nome (o in una sottocartella) dentro le
    cartelle degli ordini → sciolti in COLLA NERA, col nome dell'ordine davanti se non c'è già
    ("cf pavia/Leggings_5pz.tif" → "COLLA NERA/cf pavia - Leggings_5pz.tif"). Solo file fermi da 2 minuti;
    le cartelle dei clienti conto terzi (K1) restano come sono."""
    colla = cartella_colla(cartella) or COLLA_NERA
    spostati, errori, ora = [], [], time.time()
    for name in sorted(os.listdir(cartella)):
        p = os.path.join(cartella, name)
        if (salta(name) or not os.path.isdir(p) or SALTA_DIR.search(name) or COLLA_DIR.fullmatch(base(name).strip())
                or base(name).strip().lower() in escluse):
            continue
        ordine = base(name).strip()
        for fl in files_di(p, name):
            if not COLLA_FILE.search(re.sub(r'[_.\-]+', ' ', fl['path'].split('/', 1)[1])):
                continue
            st = os.stat(fl['abs'])
            if ora - st.st_mtime < COLLA_ATTESA:
                continue
            nome = fl['name'] if core(ordine) in core(fl['name']) else f"{ordine} - {fl['name']}"
            gia = os.path.join(cartella, colla, nome)
            if os.path.exists(gia) and filecmp.cmp(gia, fl['abs'], shallow=False):
                continue   # già messo a mano in COLLA NERA: non si fa un doppione
            dest = nome_libero(os.path.join(cartella, colla), nome, -1)
            if prova:
                spostati.append(f"{fl['path']} → {colla}/{os.path.basename(dest)}")
                continue
            try:
                os.makedirs(os.path.join(cartella, colla), exist_ok=True)
                os.rename(fl['abs'], dest)
                spostati.append(f"{fl['path']} → {colla}/{os.path.basename(dest)}")
            except OSError as e:
                errori.append(f"{fl['path']} → {colla}: {e.strerror}")
    return spostati, errori


def _parole(stem):
    """Parole del nome del file, con la loro forma per il confronto (come tokens: cf = crossfit)."""
    out = []
    for p in re.split(r'[^0-9A-Za-zÀ-ÿ]+', stem):
        t = tokens(p)
        if t:
            out.append((p, t[0]))
    return out


def _prefisso(parole, k):
    """Prime k parole senza quelle in coda che non dicono di chi è il file (fronte, retro, numeri…)."""
    p = parole[:k]
    while p and (p[-1][1] in GENERICHE or p[-1][1].isdigit() or re.fullmatch(r'\d+pz', p[-1][1])):
        p = p[:-1]
    return p


def raggruppa_sciolti(cartella, prova, escluse=()):
    """File sciolti in 1. Stampare palesemente dello stesso ordine: le prime parole del nome uguali
    ("House dietro 100 pezzi.pdf" e "House lato cuore 100 pezzi.pdf") → cartella "House".
    Ogni file va col gruppo più lungo che ha in comune con almeno un altro file; se c'è già una cartella
    con quel nome (anche numerata, "05 - House") vanno lì, e lì va anche un file da solo che inizia col
    suo nome. Il nome comune deve avere almeno 3 lettere che non siano parole generiche. Solo file fermi
    da 2 minuti. Ritorna (spostati, errori)."""
    ora, sciolti = time.time(), []
    for name in sorted(os.listdir(cartella)):
        p = os.path.join(cartella, name)
        if salta(name) or not EXT.search(name) or not os.path.isfile(p):
            continue
        if ora - os.stat(p).st_mtime < SCIOLTI_ATTESA:
            continue
        parole = _parole(re.sub(r'\.[a-z0-9]{2,5}$', '', name, flags=re.I))
        if parole and not parole[0][1].isdigit():
            sciolti.append({'name': name, 'abs': p, 'parole': parole})
    if not sciolti:
        return [], []
    cartelle = {}
    for n in os.listdir(cartella):
        if os.path.isdir(os.path.join(cartella, n)) and not salta(n) and not SALTA_DIR.search(n) \
                and base(n).strip().lower() not in escluse:
            cartelle.setdefault(core(base(n)), n)

    def chiave_di(parole):
        return core(' '.join(t for _, t in parole))

    gruppi = {}
    for f in sciolti:
        scelta = None
        # cartella che c'è già col nome delle prime parole (la più lunga)
        for k in range(len(f['parole']), 0, -1):
            pr = _prefisso(f['parole'], k)
            if pr and len(chiave_di(pr)) >= 3 and chiave_di(pr) in cartelle:
                scelta = (chiave_di(pr), cartelle[chiave_di(pr)])
                break
        if not scelta:
            # le prime parole più lunghe in comune con un altro file sciolto
            for k in range(len(f['parole']) - 1, 0, -1):
                pr = _prefisso(f['parole'], k)
                if not pr or len(chiave_di(pr)) < 3:
                    continue
                toks = [t for _, t in f['parole'][:k]]
                if any(g is not f and [t for _, t in g['parole'][:k]] == toks for g in sciolti):
                    scelta = (chiave_di(pr), ' '.join(w for w, _ in pr).strip())
                    break
        if scelta:
            gruppi.setdefault(scelta[0], {'dir': scelta[1], 'files': []})['files'].append(f)

    spostati, errori = [], []
    for k, g in gruppi.items():
        esiste = k in cartelle
        if not esiste and len(g['files']) < 2:
            continue
        dest_dir = os.path.join(cartella, g['dir'])
        for f in g['files']:
            dest = os.path.join(dest_dir, f['name'])
            if os.path.exists(dest):
                errori.append(f"{f['name']} → {g['dir']}: c'è già un file con questo nome")
                continue
            if prova:
                spostati.append(f"{f['name']} → {g['dir']}/")
                continue
            try:
                os.makedirs(dest_dir, exist_ok=True)
                os.rename(f['abs'], dest)
                spostati.append(f"{f['name']} → {g['dir']}/")
            except OSError as e:
                errori.append(f"{f['name']} → {g['dir']}: {e.strerror}")
    return spostati, errori


# ── PDF da trasformare in TIF ──

def _radice(nome):
    return os.path.splitext(nome)[0].strip().lower()


def pdf_senza_tif(files):
    """PDF di un gruppo che non hanno accanto il loro TIF (<nome>.tif o <nome> - pag N.tif)."""
    tif = {}
    for f in files:
        if re.search(r'\.tiff?$', f['name'], re.I):
            tif.setdefault(os.path.dirname(f['abs']), set()).add(re.sub(r'\s*-\s*pag\s*\d+$', '', _radice(f['name'])))
    return [f for f in files if f['name'].lower().endswith('.pdf')
            and _radice(f['name']) not in tif.get(os.path.dirname(f['abs']), set())]


def genera_tiff(richieste, gruppi, stato, prova):
    """Richieste dal task "Genera TIFF automatico" (app_settings dtf_tiff_richieste: {cartella: {riduzione, at}}):
    per ogni PDF senza TIF della cartella crea i TIF accanto (dtf_tiff.py) e mette il PDF in "PDF originali".
    Ogni richiesta si fa una volta sola; gli errori restano nell'esito finché non si riprova.
    Ritorna (righe per il registro, True se ha cambiato file)."""
    fatte = stato.setdefault('tiff_fatte', {})
    errori = stato.setdefault('tiff_errori', {})
    righe, cambiato = [], False
    for nome, r in (richieste or {}).items():
        if not isinstance(r, dict) or not r.get('at') or fatte.get(nome) == r['at']:
            continue
        g = next((x for x in gruppi if x['nome'].strip().lower() == nome.strip().lower()), None)
        pdf = pdf_senza_tif(g['files']) if g else []
        try:
            rid = max(0, min(3, int(r.get('riduzione') or 0)))
        except (TypeError, ValueError):
            rid = 0
        if prova:
            print(f"  tiff {nome}: convertirei {len(pdf)} PDF con riduzione {rid} px")
            continue
        errori.pop(nome, None)
        msg = []
        for f in pdf:
            try:
                if not os.path.exists(TIFF_PY) or not os.path.exists(TIFF_ICC):
                    raise RuntimeError('convertitore non installato sul Mac mini')
                out = subprocess.run([TIFF_PY, '-I', TIFF_SCRIPT, f['abs'], str(rid), '--icc', TIFF_ICC],
                                     capture_output=True, text=True, timeout=1200)
                if out.returncode != 0:
                    righe_err = (out.stderr or out.stdout or '').strip().splitlines()
                    raise RuntimeError(righe_err[-1] if righe_err else 'errore sconosciuto')
                scritti = json.loads(out.stdout.strip().splitlines()[-1])
                cartella_pdf = os.path.join(os.path.dirname(f['abs']), PDF_DIR)
                os.makedirs(cartella_pdf, exist_ok=True)
                os.rename(f['abs'], nome_libero(cartella_pdf, f['name'], os.path.getsize(f['abs'])))
                cambiato = True
                righe.append(f"tiff {nome}: {f['name']} → {', '.join(scritti)} (riduzione {rid} px)")
            except Exception as e:
                testo = 'tempo scaduto' if isinstance(e, subprocess.TimeoutExpired) else str(e)
                msg.append(f"{f['name']}: {testo}")
                righe.append(f"ERRORE tiff {nome}: {f['name']}: {testo}")
        if msg:
            errori[nome] = '; '.join(msg)[:500]
        fatte[nome] = r['at']
    # le cartelle che non ci sono più non tengono errori né richieste vecchie
    nomi = {x['nome'].strip().lower() for x in gruppi}
    for d in (fatte, errori):
        for k in [k for k in d if k.strip().lower() not in nomi]:
            d.pop(k)
    return righe, cambiato


# ── Nomi dei file fuori regola ──
# La regola di tutti i file: parti separate da "-", pezzi in fondo come "-<numero>pz"
#   cliente-posizione-colore-12pz.tif   (spazi dentro una parte vanno bene: "dark grey", "sweat now")
QTA = re.compile(r'(?<!\d)(\d+)\s*(pz|pezzi|pezzo|pcs|copie|copia)(?![a-z])', re.I)


def nome_fuori_regola(nome):
    """(motivi, nome giusto proposto) se il nome non segue la regola, altrimenti None."""
    radice, ext = os.path.splitext(nome)
    motivi = []
    parti = radice.split('-')
    if radice != radice.strip():
        motivi.append('spazi in fondo o all\'inizio')
    if '  ' in radice:
        motivi.append('spazi doppi')
    if any(p != p.strip() for p in parti[1:-1]) or (len(parti) > 1 and (parti[0] != parti[0].rstrip() or parti[-1] != parti[-1].lstrip())):
        motivi.append('spazi attorno ai trattini')
    if any(not p.strip() for p in parti[1:-1]):
        motivi.append('trattini doppi')
    if '_' in radice:
        motivi.append('trattino basso al posto del trattino')
    if len(parti) == 1 and ' ' in radice.strip():
        motivi.append('parole separate da spazi invece che da trattini')
    m = list(QTA.finditer(radice))
    if any(x.group(2).lower() != 'pz' for x in m):
        motivi.append('«' + next(x.group(2) for x in m if x.group(2).lower() != 'pz') + '» al posto di pz')
    ultima = re.split(r'[-_]', radice)
    if not (len(ultima) > 1 and re.fullmatch(r'[1-9]\d*pz', ultima[-1].strip())):
        if not m:
            motivi.append('manca «pz» dopo il numero di pezzi' if re.search(r'-\s*\d+\s*$', radice)
                          else 'manca il numero di pezzi (-<numero>pz in fondo)')
        elif all(x.group(2).lower() == 'pz' for x in m):
            motivi.append('i pezzi vanno in fondo, dopo un trattino')
    if not motivi:
        return None
    # Nome giusto: parti pulite, pezzi in fondo
    pz = m[-1].group(1) if m else None
    resto = QTA.sub('', radice) if m else radice
    if not pz:
        nudo = re.search(r'-\s*(\d+)\s*$', resto)
        if nudo:
            pz, resto = nudo.group(1), resto[:nudo.start()]
    resto = resto.replace('_', '-')
    if '-' not in resto.strip(' -'):
        resto = re.sub(r'\s+', '-', resto.strip())
    pezzi = [re.sub(r'\s+', ' ', p).strip() for p in resto.split('-')]
    pezzi = [p for p in pezzi if p]
    proposto = '-'.join(pezzi + [f'{int(pz)}pz' if pz else '<pezzi>pz']) + ext.lower()
    return motivi, proposto


def nomi_da_sistemare(gruppi, escluse=()):
    """Per cartella (o file sciolto): i file col nome fuori regola. Le cartelle conto terzi (K1) no:
    i nomi li dà il cliente."""
    out = []
    for g in gruppi:
        if g['nome'].strip().lower() in escluse:
            continue
        files = []
        for f in g['files']:
            r = nome_fuori_regola(f['name'])
            if r:
                files.append({'file': f['path'].split('/', 1)[-1] if g.get('dir') else f['name'], 'motivi': r[0], 'proposto': r[1]})
        if files:
            out.append({'nome': g['nome'], 'dir': g.get('dir'), 'files': files})
    return out


def stesso_file(fl, x, st):
    """Il file è quello già sull'ordine, spostato (anche col nome dell'ordine davanti): stessa misura e data."""
    return (x.get('name') and x.get('size') == st.st_size and x.get('mtime') == int(st.st_mtime * 1000)
            and (fl['name'] == x['name'] or fl['name'].endswith(' - ' + x['name'])))


# File dell'ordine: aggiunge i nuovi, rilegge i cambiati, non toglie niente (come DtfCartella._aggiorna)
def aggiorna_items(items, files, roll, gap):
    items = [dict(x) for x in (items or []) if x and x.get('name')]
    aggiunti, cambiati = 0, False
    presenti = {chiave(fl['path']) for fl in files}
    for fl in files:
        st = os.stat(fl['abs'])
        size, mtime = st.st_size, int(st.st_mtime * 1000)
        k = chiave(fl['path'])
        i = next((j for j, x in enumerate(items) if x.get('cartella') and chiave(x['cartella']) == k), -1)
        if i < 0:
            i = next((j for j, x in enumerate(items) if not x.get('cartella') and x['name'] == fl['name']), -1)
        if i < 0:   # spostato (es. in COLLA NERA)
            i = next((j for j, x in enumerate(items) if stesso_file(fl, x, st)), -1)
        rinominato = False
        if i < 0:   # rinominato nella sua cartella: stessa misura e data, il nome vecchio non c'è più → si rilegge (pezzi nuovi)
            i = next((j for j, x in enumerate(items) if x.get('cartella') and x.get('size') == size and x.get('mtime') == mtime
                      and chiave(x['cartella']) not in presenti
                      and os.path.dirname(chiave(x['cartella'])) == os.path.dirname(k)), -1)
            rinominato = i >= 0
        it = items[i] if i >= 0 else None
        if it and not rinominato and (not it.get('cartella') or (it.get('size') == size and it.get('mtime') == mtime)):
            if it.get('cartella') != fl['path']:
                it.update({'cartella': fl['path'], 'size': size, 'mtime': mtime})
                cambiati = True
            continue
        d = {**descrivi(fl['abs'], fl['name'], roll, gap), 'cartella': fl['path'], 'size': size, 'mtime': mtime}
        if it:
            items[i] = d
        else:
            items.append(d)
            aggiunti += 1
        cambiati = True
    # Lo stesso file due volte (spostato, es. in COLLA NERA: stesso nome, misura e data) conta una volta sola:
    # resta la voce col percorso che c'è adesso
    gruppi = {}
    for j, x in enumerate(items):
        if x.get('size') is not None and x.get('mtime') is not None:
            gruppi.setdefault((x['name'].rsplit('/', 1)[-1], x['size'], x['mtime']), []).append(j)
    via = set()
    for js in gruppi.values():
        if len(js) > 1:
            tieni = next((j for j in js if items[j].get('cartella') and chiave(items[j]['cartella']) in presenti), js[0])
            via |= {j for j in js if j != tieni}
    # Voce trascinata a mano (senza misura del file) doppia di un file letto dalla cartella: stesso nome e metri
    letti = {(k[0], items[js[0]].get('metri')) for k, js in gruppi.items()}
    via |= {j for j, x in enumerate(items) if x.get('size') is None and x.get('metri')
            and (x['name'].rsplit('/', 1)[-1], x.get('metri')) in letti}
    # PDF trasformato in TIF (il PDF è andato in "PDF originali"): conta solo il TIF
    tif = {re.sub(r'\s*-\s*pag\s*\d+$', '', _radice(chiave(fl['path']))) for fl in files if re.search(r'\.tiff?$', fl['name'], re.I)}
    via |= {j for j, x in enumerate(items) if x.get('cartella') and x['cartella'].lower().endswith('.pdf')
            and chiave(x['cartella']) not in presenti and _radice(chiave(x['cartella'])) in tif}
    if via:
        items = [x for j, x in enumerate(items) if j not in via]
        cambiati = True
    return items, aggiunti, cambiati


# Numeri automatici davanti alle cartelle ("01 - cf pavia"): tolti una volta sola (2026-11-26),
# poi le cartelle non si rinominano più (un numero messo a mano resta)
def togli_numeri(cartella, prova):
    fatte, errori = [], []
    for n in sorted(os.listdir(cartella)):
        p = os.path.join(cartella, n)
        if salta(n) or not os.path.isdir(p) or not NUMERO.match(n):
            continue
        nuovo = base(n).strip()
        if not nuovo:
            continue
        if prova:
            fatte.append(f'{n} → {nuovo}')
            continue
        dest = os.path.join(cartella, nuovo)
        if os.path.exists(dest):
            errori.append(f'{n} → {nuovo}: esiste già')
            continue
        try:
            os.rename(p, dest)
            fatte.append(f'{n} → {nuovo}')
        except OSError as e:
            errori.append(f'{n} → {nuovo}: {e.strerror}')
    return fatte, errori


# ── Conto terzi: cartelle Google Drive dei clienti (account robot, sola lettura) ──

GOOGLE = os.path.join(DIR_DATI, 'google.json')
DRIVE = 'https://www.googleapis.com/drive/v3'


def b64url(b):
    return base64.urlsafe_b64encode(b).rstrip(b'=')


def token_google(path=GOOGLE, scope='https://www.googleapis.com/auth/drive'):
    k = json.load(open(path))
    ora = int(time.time())
    msg = b64url(json.dumps({'alg': 'RS256', 'typ': 'JWT'}).encode()) + b'.' + b64url(json.dumps({
        'iss': k['client_email'], 'scope': scope,
        'aud': k['token_uri'], 'iat': ora, 'exp': ora + 3600}).encode())
    # Firma RS256 con l'openssl di sistema: la chiave sta solo un attimo in un file 600
    with tempfile.NamedTemporaryFile('w', dir=DIR_DATI, suffix='.pem', delete=False) as t:
        t.write(k['private_key'])
    try:
        firma = subprocess.run(['/usr/bin/openssl', 'dgst', '-sha256', '-sign', t.name],
                               input=msg, capture_output=True, check=True).stdout
    finally:
        os.unlink(t.name)
    dati = urllib.parse.urlencode({'grant_type': 'urn:ietf:params:oauth:grant-type:jwt-bearer',
                                   'assertion': (msg + b'.' + b64url(firma)).decode()}).encode()
    with urllib.request.urlopen(urllib.request.Request(k['token_uri'], data=dati), timeout=20) as r:
        return json.load(r)['access_token']


def drive_get(tok, url, headers=None):
    req = urllib.request.Request(url, headers={'Authorization': f'Bearer {tok}', **(headers or {})})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def drive_id(url):
    m = re.search(r'/folders/([\w-]+)', url or '') or re.search(r'[?&]id=([\w-]+)', url or '')
    return m.group(1) if m else (url if re.fullmatch(r'[\w-]{20,}', url or '') else None)


def drive_figli(tok, cartella):
    out, pagina = [], None
    while True:
        q = urllib.parse.urlencode({'q': f"'{cartella}' in parents and trashed=false", 'pageSize': 1000,
                                    'fields': 'nextPageToken,files(id,name,mimeType,size,modifiedTime,md5Checksum)',
                                    'supportsAllDrives': 'true', 'includeItemsFromAllDrives': 'true',
                                    **({'pageToken': pagina} if pagina else {})})
        r = json.loads(drive_get(tok, f'{DRIVE}/files?{q}'))
        out += r.get('files', [])
        pagina = r.get('nextPageToken')
        if not pagina:
            return out


CARTELLA_DRIVE = 'application/vnd.google-apps.folder'


def drive_da_guardare(tok, radice):
    """Cartelle da leggere. Se la cartella del cliente è divisa per anni (2025, 2026…) e mesi
    ("11 - Novembre"), solo il mese corrente e il precedente (più una URGENZE in radice): il resto è storico, backup, lavori."""
    figli = drive_figli(tok, radice)
    anni = {f['name'].strip(): f for f in figli if f['mimeType'] == CARTELLA_DRIVE and re.fullmatch(r'20\d\d', f['name'].strip())}
    if not anni:
        return [(radice, '')]
    oggi = datetime.now()
    prima = (oggi.replace(day=1) - timedelta(days=1))
    out = [(f['id'], f['name']) for f in figli if f['mimeType'] == CARTELLA_DRIVE and URGENZE.fullmatch(f['name'].strip())]
    for anno, mese in {(oggi.year, oggi.month), (prima.year, prima.month)}:
        a = anni.get(str(anno))
        if not a:
            continue
        for m in drive_figli(tok, a['id']):
            n = re.match(r'\s*(\d{1,2})', m['name'])
            if m['mimeType'] == CARTELLA_DRIVE and n and int(n.group(1)) == mese:
                out.append((m['id'], f"{anno}/{m['name']}"))
    return out


def drive_files(tok, cartella, percorso='', mese=None):
    mese = mese or cartella   # cartella del mese: lì dentro c'è (o si crea) STAMPATO
    out, pagina = [], None
    while True:
        q = urllib.parse.urlencode({'q': f"'{cartella}' in parents and trashed=false", 'pageSize': 1000,
                                    'fields': 'nextPageToken,files(id,name,mimeType,size,modifiedTime,md5Checksum)',
                                    'supportsAllDrives': 'true', 'includeItemsFromAllDrives': 'true',
                                    **({'pageToken': pagina} if pagina else {})})
        r = json.loads(drive_get(tok, f'{DRIVE}/files?{q}'))
        for f in r.get('files', []):
            rel = f"{percorso}/{f['name']}" if percorso else f['name']
            if f['mimeType'] == 'application/vnd.google-apps.folder':
                if not SALTA_DIR.search(f['name']):
                    out += drive_files(tok, f['id'], rel, mese)
            elif EXT.search(f['name']) and not f['mimeType'].startswith('application/vnd.google-apps'):
                out.append({**f, 'percorso': rel, 'parent': cartella, 'mese': mese})
        pagina = r.get('nextPageToken')
        if not pagina:
            return out


class DriveFile:
    """File di Drive letto a pezzi (Range): per le intestazioni bastano pochi KB."""
    BLOCCO = 256 * 1024

    def __init__(self, tok, fid, size):
        self.tok, self.fid, self.size, self.pos, self.blocchi = tok, fid, int(size or 0), 0, {}

    def seek(self, p):
        self.pos = p

    def tell(self):
        return self.pos

    def _blocco(self, i):
        if i not in self.blocchi:
            da = i * self.BLOCCO
            a = min(da + self.BLOCCO, self.size) - 1
            self.blocchi[i] = drive_get(self.tok, f'{DRIVE}/files/{self.fid}?alt=media&supportsAllDrives=true',
                                        {'Range': f'bytes={da}-{a}'}) if a >= da else b''
        return self.blocchi[i]

    def read(self, n=-1):
        fine = self.size if n is None or n < 0 else min(self.size, self.pos + n)
        out = b''
        while self.pos < fine:
            i, off = divmod(self.pos, self.BLOCCO)
            pezzo = self._blocco(i)[off:off + fine - self.pos]
            if not pezzo:
                break
            out += pezzo
            self.pos += len(pezzo)
        return out


def stessa_ora(a, b):
    try:
        # Python 3.9 legge solo 3 o 6 decimali e il database toglie gli zeri in fondo ("59.39")
        dec = lambda x: re.sub(r'\.(\d+)', lambda m: '.' + m.group(1)[:6].ljust(6, '0'), str(x))
        p = lambda x: datetime.fromisoformat(dec(x).replace('Z', '+00:00')).timestamp()
        return abs(p(a) - p(b)) < 1
    except Exception:
        return False


def drive_scarica(tok, fid, dest):
    """Scarica il file intero in dest (prima .part, poi rinomina: sul NAS non resta mai un file a metà)."""
    tmp = dest + '.part'
    req = urllib.request.Request(f'{DRIVE}/files/{fid}?alt=media&supportsAllDrives=true', headers={'Authorization': f'Bearer {tok}'})
    with urllib.request.urlopen(req, timeout=600) as r, open(tmp, 'wb') as out:
        while True:
            pezzo = r.read(1024 * 1024)
            if not pezzo:
                break
            out.write(pezzo)
    os.replace(tmp, dest)


def drive_stampato(tok, mese, cache):
    """Id della cartella STAMPATO dentro la cartella del mese (la crea se manca)."""
    if mese in cache:
        return cache[mese]
    for f in drive_figli(tok, mese):
        if f['mimeType'] == CARTELLA_DRIVE and SALTA_DIR.search(f['name']):
            cache[mese] = f['id']
            return f['id']
    req = urllib.request.Request(f'{DRIVE}/files?supportsAllDrives=true', method='POST',
                                 data=json.dumps({'name': 'STAMPATO', 'mimeType': CARTELLA_DRIVE, 'parents': [mese]}).encode(),
                                 headers={'Authorization': f'Bearer {tok}', 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as r:
        cache[mese] = json.load(r)['id']
    return cache[mese]


def cartella_cliente(cartella_nas, nome):
    """Cartella del cliente in 1. Stampare (anche col numero davanti); se manca la crea come "1 - K1"
    (le cartelle conto terzi e Ordini sito hanno l'1 davanti, le altre nessun numero)."""
    for n in os.listdir(cartella_nas):
        if os.path.isdir(os.path.join(cartella_nas, n)) and base(n).strip().lower() == nome.strip().lower():
            return os.path.join(cartella_nas, n)
    p = os.path.join(cartella_nas, f'1 - {nome.strip()}')
    os.makedirs(p, exist_ok=True)
    return p


def nome_libero(cartella, nome, size):
    """Nome per la copia: se c'è già un file diverso con lo stesso nome, aggiunge (2), (3)…"""
    radice, ext = os.path.splitext(nome)
    p, k = os.path.join(cartella, nome), 2
    while os.path.exists(p) and os.path.getsize(p) != size:
        p, k = os.path.join(cartella, f'{radice} ({k}){ext}'), k + 1
    return p


# ── DTF caricati dal gestionale (tasto DTF rosso → scheda "Carica DTF", sql/dtf-caricati.sql) ──

def file_mattino(cfg, dati):
    req = urllib.request.Request(
        f"{cfg['url']}/functions/v1/file-mattino", data=json.dumps({'chiave': cfg['chiave'], **dati}).encode(),
        headers={'apikey': cfg['anon'], 'Authorization': f"Bearer {cfg['anon']}", 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=60) as r:
        out = json.load(r)
    if not out.get('success'):
        raise RuntimeError(out.get('error') or 'file-mattino: errore')
    return out


def nome_sicuro(s):
    """Nome di cartella o file valido anche su Windows: niente / \\ : * ? " < > | né punti/spazi ai bordi."""
    s = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', ' ', str(s or ''))
    return re.sub(r'\s+', ' ', s).strip(' .')


BOZZA_DIR = re.compile(r'^(Clienti|CrossFit)/[^/]+(/[^/]+){0,3}$')


def scarica_caricati(cfg, cartella, prova):
    """File caricati dal gestionale. DTF → 1. Stampare/<cliente-descrizione>/<file>;
    bozze (popup «Cosa manca») → DATI/<cartella del cliente>/<nome bozza>.pdf. Ritorna le righe del giro."""
    elenco = file_mattino(cfg, {'azione': 'dtf-caricati'}).get('file') or []
    if not elenco:
        return []
    dati_root = os.path.normpath(os.path.join(cartella, '..', '..', '..'))
    righe, fatti, errori = [], {}, {}
    for c in elenco:
        bozza = c.get('tipo') == 'bozza'
        nome = nome_sicuro(os.path.basename(c.get('file') or ''))
        if bozza:
            rel = '/'.join(nome_sicuro(x) for x in str(c.get('cartella') or '').split('/') if x.strip())
            if not BOZZA_DIR.match(rel) or not re.search(r'\.pdf$', nome, re.I):
                errori[c['id']] = f'percorso della bozza non valido: {rel}/{nome}'
                continue
            nome_dir, base_dir = rel, dati_root
        else:
            nome_dir, base_dir = nome_sicuro(c.get('cartella')), cartella
            if not nome_dir or not nome or not EXT.search(nome) or SALTA_DIR.search(nome_dir):
                errori[c['id']] = f'nome non valido: {nome_dir}/{nome}'
                continue
        if not c.get('link'):
            errori[c['id']] = 'file non trovato nel gestionale'
            continue
        if prova:
            righe.append(f'{"bozza" if bozza else "DTF"} caricato da scaricare: {nome_dir}/{nome}')
            continue
        dest_dir = os.path.join(base_dir, nome_dir)
        tmp = None
        try:
            os.makedirs(dest_dir, exist_ok=True)
            fd, tmp = tempfile.mkstemp(prefix='dtf-caricato-', dir=DIR_DATI)
            with os.fdopen(fd, 'wb') as out, urllib.request.urlopen(c['link'], timeout=600) as r:
                shutil.copyfileobj(r, out, 1024 * 1024)
            peso = os.path.getsize(tmp)
            if c.get('peso') and peso != int(c['peso']):
                raise RuntimeError(f"scaricato a metà ({peso} di {c['peso']} byte)")
            dest = nome_libero(dest_dir, nome, peso)
            if not (os.path.exists(dest) and os.path.getsize(dest) == peso):
                shutil.copyfile(tmp, dest + '.part')
                os.replace(dest + '.part', dest)
            fatti[c['id']] = f'{nome_dir}/{os.path.basename(dest)}'
            righe.append(f'{"bozza" if bozza else "DTF"} caricato dal gestionale: {fatti[c["id"]]}')
        except Exception as e:
            errori[c['id']] = str(e)
            righe.append(f'ERRORE caricato {nome_dir}/{nome}: {e}')
        finally:
            if tmp and os.path.exists(tmp):
                os.remove(tmp)
    if (fatti or errori) and not prova:
        file_mattino(cfg, {'azione': 'dtf-caricati-esito', 'fatti': fatti, 'errori': errori})
    return righe


def conto_terzi(cfg, roll, gap, prova, cartella_nas, stato, forza=False):
    """A ogni giro (ogni 10 minuti dal 2026-12-18), tutti i giorni dalle 6:00 alle 17:00 (Riccardo, 2026-12-15): i file nuovi della cartella
    Drive del cliente vanno in 1. Stampare/1 - <cliente> sul NAS e si registrano (senza contarli). Si contano nel
    conto terzi, e su Drive vanno in STAMPATO, quando in sede si spostano in <cliente>/stampato (vedi ct_stampato)."""
    if not os.path.exists(GOOGLE) or not os.path.isdir(cartella_nas):
        return
    ora = datetime.now()
    if not forza and not (CT_DALLE <= (ora.hour, ora.minute) <= CT_ALLE):
        return
    dati = rpc(cfg, 'tc_dtf_ct_dati', {'p_chiave': cfg['chiave']})
    if not dati.get('success') or not dati.get('clienti'):
        return
    noti = dati.get('files') or {}
    stato.pop('ct_ore', None)   # prima del 2026-12-15 si passava una volta all'ora
    tok = None
    for c in dati['clienti']:
        cartella = drive_id(c.get('drive_url'))
        if not cartella:
            print(f"  conto terzi {c['nome']}: link della cartella non valido", file=sys.stderr)
            continue
        tok = tok or token_google()
        try:
            files = [f for cid, rel in drive_da_guardare(tok, cartella) for f in drive_files(tok, cid, rel)]
        except urllib.error.HTTPError as e:
            print(f"  conto terzi {c['nome']}: cartella non leggibile ({e.code}): è condivisa con l'account robot?", file=sys.stderr)
            continue

        # Da copiare: i file mai copiati (o cambiati dopo la copia)
        def contato(f):
            n = noti.get(f['id'])
            return bool(n and (n.get('copiato') or n.get('contato')) and int(n.get('size') or -1) == int(f.get('size') or 0)
                        and stessa_ora(n.get('modificato'), f['modifiedTime']))
        ct_allinea(cfg, c, files, contato, tok, cartella, cartella_nas, roll, gap, prova)


def ct_urgente(percorso):
    """Il file sta in una cartella URGENZE di Drive (nel mese o in radice)?"""
    return any(URGENZE.search(p) for p in percorso.split('/')[:-1])


def ct_file_nas(dest):
    """File nella cartella del cliente: (da stampare {nome: percorso}, in stampato {nomi}), nomi in minuscolo."""
    vivi, stampati = {}, set()
    for d, _, nomi in os.walk(dest):
        rel = os.path.relpath(d, dest)
        stampato = rel != '.' and any(SALTA_DIR.search(x) for x in rel.split(os.sep))
        for n in nomi:
            if salta(n):
                continue
            if stampato:
                stampati.add(n.lower())
            else:
                vivi.setdefault(n.lower(), os.path.join(d, n))
    return vivi, stampati


def md5_di(path):
    h = hashlib.md5()
    with open(path, 'rb') as f:
        for pezzo in iter(lambda: f.read(1024 * 1024), b''):
            h.update(pezzo)
    return h.hexdigest()


def drive_eliminato(tok, fid):
    """Il file non c'è più: nel cestino, o non più raggiungibile. Se è solo stato spostato (STAMPATO, altri mesi) no."""
    try:
        return bool(json.loads(drive_get(tok, f'{DRIVE}/files/{fid}?fields=trashed&supportsAllDrives=true')).get('trashed'))
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return True
        raise


def ct_allinea(cfg, c, files, contato, tok, radice, cartella_nas, roll, gap, prova):
    """1. Stampare/1 - <cliente> uguale al Drive del cliente (Riccardo, 2026-12-16): file nuovi copiati (quelli di
    URGENZE in <cliente>/URGENZE), eliminati e rinominati su Drive anche qui. I file già in "stampato" non si toccano.
    I nomi sono unici in tutta la cartella del cliente: dal nome si risale al file di Drive (ct_copie.json)."""
    chi = f"  conto terzi {c['nome']}:"
    if prova:
        dest = next((os.path.join(cartella_nas, n) for n in os.listdir(cartella_nas)
                     if base(n).strip().lower() == c['nome'].strip().lower()), os.path.join(cartella_nas, f"1 - {c['nome']}"))
    else:
        dest = cartella_cliente(cartella_nas, c['nome'])
    copie = leggi_copie()
    prefisso = copia_chiave(c['id'], '')
    mie = lambda: [k for k in copie if k.startswith(prefisso)]
    vivi, stampati = ct_file_nas(dest)

    # 1. Eliminati su Drive
    visti = {f['id'] for f in files}
    mancano = [k for k in mie() if copie[k]['id'] not in visti and k[len(prefisso):].lower() not in stampati]
    if mancano and drive_eliminato(tok, radice):   # non si vede più la cartella intera: non si cancella niente
        print(f'{chi} cartella di Drive non raggiungibile, nessun file eliminato', file=sys.stderr)
        mancano = []
    for k in mancano:
        nome = k[len(prefisso):]
        try:
            if not drive_eliminato(tok, copie[k]['id']):
                continue
            if prova:
                print(f'{chi} eliminerei {nome} (eliminato su Drive)')
                continue
            if nome.lower() in vivi:
                os.remove(vivi[nome.lower()])
                del vivi[nome.lower()]
                print(f'{chi} eliminato {nome} (eliminato su Drive)')
            r = rpc(cfg, 'tc_dtf_ct_eliminati', {'p_chiave': cfg['chiave'], 'p_client': c['id'], 'p_drive_ids': [copie[k]['id']]})
            if not r.get('success'):
                raise RuntimeError(r.get('error'))
            del copie[k]
            salva_copie(copie)
        except Exception as e:
            print(f'{chi} {nome} non eliminato: {e}', file=sys.stderr)

    def libero(nome, mio=None):
        """Nome non usato da nessun altro file del cliente, stampati compresi: se serve (2), (3)…"""
        usati = (set(vivi) | stampati | {k[len(prefisso):].lower() for k in mie()}) - {(mio or '').lower()}
        stem, ext = os.path.splitext(nome)
        n, i = nome, 2
        while n.lower() in usati:
            n, i = f'{stem} ({i}){ext}', i + 1
        return n

    # 2. Rinominati, spostati dentro/fuori da URGENZE o cambiati su Drive; 3. nuovi
    per_id = {copie[k]['id']: k for k in mie()}
    copiati = []
    for f in files:
        k = per_id.get(f['id'])
        info = copie.get(k) or {}
        nome_drive = f['name'].replace('/', '-')
        vecchio = k[len(prefisso):] if k else None
        if vecchio and vecchio.lower() in stampati:
            continue   # già stampato: ci pensa ct_stampato
        urgente = ct_urgente(f['percorso'])
        rinominato = bool(k) and os.path.basename(info['percorso']) != f['name'] and os.path.basename(info['percorso']) != nome_drive
        spostato = bool(k) and ct_urgente(info['percorso']) != urgente
        if contato(f) and not rinominato and not spostato:
            continue
        p = vivi.get(vecchio.lower()) if vecchio else None
        if k and not p and (contato(f) or (info.get('md5') and info['md5'] == f.get('md5Checksum'))):
            continue   # in sede l'hanno tolto: non si rimette
        sub = os.path.join(dest, 'URGENZE') if urgente else dest
        try:
            if p:
                nome = libero(nome_drive, vecchio) if rinominato else os.path.basename(p)
                nuovo = os.path.join(sub if spostato else os.path.dirname(p), nome)
                uguale = contato(f) or md5_di(p) == f.get('md5Checksum')
            else:
                # Messo a mano in sede, identico: si tiene quello
                c_e = vivi.get(nome_drive.lower())
                if c_e and copia_chiave(c['id'], os.path.basename(c_e)) not in copie and md5_di(c_e) == f.get('md5Checksum'):
                    nome, nuovo, uguale = os.path.basename(c_e), c_e, True
                else:
                    nome = libero(nome_drive)
                    nuovo, uguale = os.path.join(sub, nome), False
            rel = os.path.relpath(nuovo, dest)
            if prova:
                print(f"{chi} {'sistemerei' if p else 'copierei'} {f['percorso']} in {os.path.basename(dest)}/{rel}")
                continue
            os.makedirs(os.path.dirname(nuovo), exist_ok=True)
            if p and p != nuovo:
                os.rename(p, nuovo)
                print(f'{chi} {os.path.relpath(p, dest)} → {rel} (come su Drive)')
            if p:
                vivi.pop(vecchio.lower(), None)
                vivi[nome.lower()] = nuovo
            if k and copia_chiave(c['id'], nome) != k:
                copie.pop(k, None)
            # Quale file di Drive è ogni copia: quando in sede va in <cliente>/stampato, su Drive va in STAMPATO
            info = {'id': f['id'], 'mese': f['mese'], 'percorso': f['percorso'], 'md5': f.get('md5Checksum')}
            if uguale:
                copie[copia_chiave(c['id'], nome)] = info
                salva_copie(copie)
            elif p:   # il nome nuovo si segna subito, così non si perde se lo scarico non riesce
                copie[copia_chiave(c['id'], nome)] = {**info, 'md5': None}
                salva_copie(copie)
            if not uguale:
                drive_scarica(tok, f['id'], nuovo)
                copie[copia_chiave(c['id'], nome)] = info
                salva_copie(copie)
            vivi[nome.lower()] = nuovo
        except Exception as e:
            print(f"{chi} {f['percorso']} non copiato: {e}", file=sys.stderr)
            continue
        item = descrivi(nuovo, nome, roll, gap)
        copiati.append({'drive_id': f['id'], 'nome': f['name'], 'percorso': f['percorso'],
                        'size': int(f.get('size') or 0), 'modificato': f['modifiedTime'], 'item': item})
        if not uguale:
            print(f"{chi} copiato {f['percorso']} in {rel} ({item.get('metri')} m)")
    if copiati:
        r = rpc(cfg, 'tc_dtf_ct_copiati', {'p_chiave': cfg['chiave'], 'p_client': c['id'], 'p_files': copiati})
        if not r.get('success'):
            print(f"{chi} copia non registrata: {r.get('error')}", file=sys.stderr)   # al prossimo giro si riprova
        else:
            print(f"{chi} {r.get('copiati')} file registrati, {r.get('metri')} m (si contano da stampati)")


# ── "Fatto" dalla coda DTF-STAMPA: i file stampati escono da 1. Stampare ──

STAMPATO_DIR = re.compile(r'^\s*\d*\s*-?\s*stampato\s*$', re.I)   # "00-Stampato", "00 - Stampato"


def sposta_dentro(src_dir, dest_dir, rel, righe):
    """Sposta i file di src_dir (sottocartelle comprese, tranne Stampato/PDF originali) in dest_dir,
    tenendo le sottocartelle; un file diverso con lo stesso nome già lì prende (2), (3)…"""
    os.makedirs(dest_dir, exist_ok=True)
    n = 0
    for name in sorted(os.listdir(src_dir)):
        p = os.path.join(src_dir, name)
        if salta(name):
            continue
        if os.path.isdir(p):
            if SALTA_DIR.search(name):
                continue
            n += sposta_dentro(p, os.path.join(dest_dir, name), f'{rel}/{name}', righe)
            try:
                rimasti = [x for x in os.listdir(p) if not salta(x)]
                if not rimasti:
                    shutil.rmtree(p)
            except OSError:
                pass
        elif os.path.isfile(p):
            os.rename(p, nome_libero(dest_dir, name, os.path.getsize(p)))
            n += 1
    return n


def sposta_stampati(richieste, cartella, ct_clienti, stato, prova):
    """Richieste dal pulsante Fatto della coda DTF-STAMPA (app_settings dtf_stampato_richieste:
    {nome cartella: {at}}), una volta sola ciascuna:
      • conto terzi (K1): i file vanno in <cliente>/stampato (poi ct_stampato li conta e li sposta su Drive);
      • cartella o file sciolto (ordine, senza ordine, negozi): in 00-Stampato; le cartelle fisse
        dei negozi (1 - Ordini sito) restano, si svuotano.
    Ritorna le righe per il registro."""
    fatte = stato.setdefault('stampato_fatte', {})
    righe = []
    if not richieste or not os.path.isdir(cartella):
        return righe
    st_dir = next((os.path.join(cartella, n) for n in sorted(os.listdir(cartella))
                   if os.path.isdir(os.path.join(cartella, n)) and STAMPATO_DIR.match(n)), None)
    ct_nomi = {c['nome'].strip().lower() for c in ct_clienti or []}
    for nome, r in richieste.items():
        if not isinstance(r, dict) or not r.get('at') or fatte.get(nome) == r['at']:
            continue
        chiave_n = nome.strip().lower()
        voci = [n for n in sorted(os.listdir(cartella)) if not salta(n) and not STAMPATO_DIR.match(n)]
        cart = next((n for n in voci if os.path.isdir(os.path.join(cartella, n)) and base(n).strip().lower() == chiave_n), None)
        sciolto = None if cart else next((n for n in voci if os.path.isfile(os.path.join(cartella, n))
                                          and re.sub(r'\.[a-z0-9]{2,5}$', '', n, flags=re.I).strip().lower() == chiave_n), None)
        if prova:
            righe.append(f"stampato {nome}: sposterei {cart or sciolto or '(non trovato)'}")
            continue
        try:
            if not cart and not sciolto:
                righe.append(f"stampato {nome}: già fuori da 1. Stampare")
            elif cart and chiave_n in ct_nomi:
                dest = os.path.join(cartella, cart)
                sub = next((os.path.join(dest, n) for n in os.listdir(dest)
                            if os.path.isdir(os.path.join(dest, n)) and n.strip().lower() == STAMPATO_NAS), os.path.join(dest, STAMPATO_NAS))
                os.makedirs(sub, exist_ok=True)
                k = 0
                urg = [os.path.join(dest, n) for n in sorted(os.listdir(dest))
                       if URGENZE.fullmatch(n.strip()) and os.path.isdir(os.path.join(dest, n))]
                for d in [dest] + urg:   # conto terzi: i file sciolti e quelli di URGENZE, come li copia lo script
                    for n in sorted(os.listdir(d)):
                        p = os.path.join(d, n)
                        if not salta(n) and os.path.isfile(p) and EXT.search(n):
                            os.rename(p, nome_libero(sub, n, os.path.getsize(p)))
                            k += 1
                righe.append(f"conto terzi {nome}: {k} file in {cart}/{os.path.basename(sub)}")
            else:
                if not st_dir:
                    st_dir = os.path.join(cartella, '00-Stampato')
                    os.makedirs(st_dir, exist_ok=True)
                if sciolto:
                    p = os.path.join(cartella, sciolto)
                    os.rename(p, nome_libero(st_dir, sciolto, os.path.getsize(p)))
                    righe.append(f"stampato {nome}: {sciolto} in {os.path.basename(st_dir)}")
                else:
                    src = os.path.join(cartella, cart)
                    fissa = base(cart).strip().lower() in NOMI_ORDINI_SITI
                    if not fissa and not os.path.exists(os.path.join(st_dir, cart)):
                        os.rename(src, os.path.join(st_dir, cart))
                    else:
                        sposta_dentro(src, os.path.join(st_dir, cart), cart, righe)
                        if not fissa and not [x for x in os.listdir(src) if not salta(x)]:
                            shutil.rmtree(src)
                    righe.append(f"stampato {nome}: cartella {cart} in {os.path.basename(st_dir)}")
        except OSError as e:
            righe.append(f"ERRORE stampato {nome}: {e.strerror or e} (file aperto?)")
            continue   # al prossimo giro si riprova
        fatte[nome] = r['at']
    for k in [k for k in fatte if k not in richieste]:
        fatte.pop(k)
    return righe


# ── Conto terzi stampato: <cliente>/stampato sul NAS → STAMPATO su Drive, svuotata il venerdì alle 23:30 ──

# ── Stampati e ristampe (2026-12-13) ──
# 00-Stampato letto per il gestionale (DTF → Stampati): voci dalla più recente, coi loro file.
# Un file si ristampa dal gestionale (app_settings dtf_ristampa_richieste {id: {dir, file, pz, at}}):
# copia in 1. Stampare/Ristampare come «<cartella>-<file>» coi pezzi chiesti, misura e metri al Report.
RISTAMPARE = 'Ristampare'
RISTAMPA_DIR = re.compile(r'^\s*ristampar[ei]\s*$', re.I)
STAMPATO_MAX = 150


def dir_stampato(cartella):
    return next((os.path.join(cartella, n) for n in sorted(os.listdir(cartella))
                 if os.path.isdir(os.path.join(cartella, n)) and STAMPATO_DIR.match(n)), None)


def leggi_stampato(cartella):
    st_dir = dir_stampato(cartella)
    if not st_dir:
        return []
    voci = []
    for n in os.listdir(st_dir):
        if salta(n):
            continue
        p = os.path.join(st_dir, n)
        try:
            st = os.stat(p)
        except OSError:
            continue
        if os.path.isdir(p) or EXT.search(n):
            voci.append((max(st.st_ctime, st.st_mtime), n, p))
    voci.sort(reverse=True)
    out = []
    for t, n, p in voci[:STAMPATO_MAX]:
        at = datetime.fromtimestamp(t, timezone.utc).isoformat()
        if os.path.isdir(p):
            try:
                files = [f['path'].lstrip('/') for f in files_di(p, '')]
            except OSError:
                files = []
            out.append({'nome': base(n), 'dir': n, 'at': at, 'files': files})
        else:
            out.append({'nome': re.sub(r'\.[a-z0-9]{2,5}$', '', n, flags=re.I), 'dir': None, 'at': at, 'files': [n]})
    return out


def ristampa_file(cfg, richieste, cartella, roll, gap, stato, prova):
    fatte = stato.setdefault('ristampa_fatte', {})
    righe = []
    if not richieste:
        return righe
    st_dir = dir_stampato(cartella)
    for rid, r in richieste.items():
        if not isinstance(r, dict) or r.get('fatto') or r.get('errore') or fatte.get(rid):
            continue
        rel = str(r.get('file') or '')
        if not rel or '..' in rel.split('/') or (r.get('dir') and ('/' in r['dir'] or r['dir'] in ('.', '..'))):
            continue
        src = os.path.join(st_dir, r['dir'], rel) if st_dir and r.get('dir') else os.path.join(st_dir, rel) if st_dir else ''
        pz = max(1, int(r.get('pz') or 1))
        nome = os.path.basename(rel)
        pref = base(r['dir']).strip() if r.get('dir') else ''
        if pref and not nome.lower().startswith(pref.lower()):
            nome = f'{pref}-{nome}'
        nome = nome_con_pz(nome, pz)
        if prova:
            righe.append(f'ristampa {rel}: copierei in {RISTAMPARE}/{nome}')
            continue
        try:
            if not src or not os.path.isfile(src):
                rpc(cfg, 'tc_dtf_ristampa_fatta', {'p_chiave': cfg['chiave'], 'p_id': rid, 'p_nome': nome, 'p_metri': None,
                                                   'p_errore': 'file non più in 00-Stampato'})
                fatte[rid] = True
                righe.append(f'ERRORE ristampa {rel}: file non trovato')
                continue
            dest_dir = next((os.path.join(cartella, n) for n in os.listdir(cartella)
                             if os.path.isdir(os.path.join(cartella, n)) and RISTAMPA_DIR.match(n)), os.path.join(cartella, RISTAMPARE))
            os.makedirs(dest_dir, exist_ok=True)
            dest = nome_libero(dest_dir, nome, -1)
            shutil.copy2(src, dest)
            metri = descrivi(dest, os.path.basename(dest), roll, gap).get('metri')
            res = rpc(cfg, 'tc_dtf_ristampa_fatta', {'p_chiave': cfg['chiave'], 'p_id': rid, 'p_nome': os.path.basename(dest),
                                                     'p_metri': metri})
            if res.get('success'):
                fatte[rid] = True
            righe.append(f'ristampa {rel}: {os.path.basename(dest)} ({pz} pz, {metri or 0} m)')
        except OSError as e:
            righe.append(f'ERRORE ristampa {rel}: {e.strerror or e}')
    return righe


COPIE = os.path.join(DIR_DATI, 'ct_copie.json')   # file copiato sul NAS → file di Drive (id, cartella del mese)
STAMPATO_NAS = 'stampato'


def copia_chiave(cliente, nome):
    return f'{cliente}/{nome}'


def leggi_copie():
    try:
        with open(COPIE) as f:
            return json.load(f)
    except Exception:
        return {}


def salva_copie(copie):
    os.makedirs(DIR_DATI, exist_ok=True)
    tmp = COPIE + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(copie, f)
    os.replace(tmp, COPIE)


def drive_in_stampato(tok, info, cache):
    """Sposta il file di Drive nella STAMPATO del suo mese, da dovunque sia adesso."""
    stampato = drive_stampato(tok, info['mese'], cache)
    try:
        f = json.loads(drive_get(tok, f"{DRIVE}/files/{info['id']}?fields=parents,trashed&supportsAllDrives=true"))
    except urllib.error.HTTPError as e:
        if e.code == 404:   # eliminato su Drive dopo la stampa: niente da spostare
            return
        raise
    if f.get('trashed') or stampato in (f.get('parents') or []):
        return
    req = urllib.request.Request(
        f"{DRIVE}/files/{info['id']}?addParents={stampato}&removeParents={','.join(f.get('parents') or [])}&supportsAllDrives=true&fields=id",
        method='PATCH', data=b'{}', headers={'Authorization': f'Bearer {tok}', 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=30):
        pass


def ct_stampato(cfg, cartella_nas, ct_clienti, prova, stato):
    """Ogni giro: in 1. Stampare/1 - <cliente> c'è la sottocartella "stampato"; i file copiati da Drive che
    in sede si spostano lì si contano nel calendario del conto terzi di oggi (tc_dtf_ct_stampati, una volta
    sola) e vanno anche su Drive nella STAMPATO del loro mese. Ogni venerdì dalle 23:30
    i file di "stampato" si cancellano (solo quelli già spostati anche su Drive)."""
    if not ct_clienti or not os.path.isdir(cartella_nas):
        return []
    righe, copie, cambiate, tok, cache = [], leggi_copie(), False, None, {}
    ora = datetime.now()
    oggi = ora.strftime('%Y-%m-%d')
    pulizia = ora.isoweekday() == 5 and (ora.hour, ora.minute) >= (23, 30) and stato.get('ct_pulito') != oggi
    for c in ct_clienti:
        if prova and not any(os.path.isdir(os.path.join(cartella_nas, n)) and base(n).strip().lower() == c['nome'].strip().lower()
                             for n in os.listdir(cartella_nas)):
            continue
        dest = cartella_cliente(cartella_nas, c['nome']) if not prova else next(
            os.path.join(cartella_nas, n) for n in os.listdir(cartella_nas) if base(n).strip().lower() == c['nome'].strip().lower())
        st_dir = next((os.path.join(dest, n) for n in os.listdir(dest)
                       if os.path.isdir(os.path.join(dest, n)) and n.strip().lower() == STAMPATO_NAS), None)
        if not st_dir:
            st_dir = os.path.join(dest, STAMPATO_NAS)
            if prova:
                righe.append(f"conto terzi {c['nome']}: creerei la cartella {STAMPATO_NAS}")
                continue
            os.makedirs(st_dir, exist_ok=True)
        if not prova:   # cartella URGENZE trascinata intera in stampato: i suoi file si portano al primo livello
            for d in [n for n in os.listdir(st_dir) if URGENZE.fullmatch(n.strip()) and os.path.isdir(os.path.join(st_dir, n))]:
                try:
                    sposta_dentro(os.path.join(st_dir, d), st_dir, d, righe)
                    if not [x for x in os.listdir(os.path.join(st_dir, d)) if not salta(x)]:
                        shutil.rmtree(os.path.join(st_dir, d))
                except OSError as e:
                    righe.append(f"ERRORE conto terzi {c['nome']}: {STAMPATO_NAS}/{d}: {e.strerror or e}")
        nomi = [n for n in sorted(os.listdir(st_dir)) if not salta(n) and os.path.isfile(os.path.join(st_dir, n))]
        in_attesa = set()
        pronti = [(n, copia_chiave(c['id'], n)) for n in nomi if copia_chiave(c['id'], n) in copie]
        # (gli altri: copiati prima del 2026-11-26, già contati e in STAMPATO su Drive, o non da Drive)
        if pronti and not prova:
            r = rpc(cfg, 'tc_dtf_ct_stampati', {'p_chiave': cfg['chiave'], 'p_client': c['id'],
                                                'p_drive_ids': [copie[k]['id'] for _, k in pronti]})
            if not r.get('success'):
                righe.append(f"ERRORE conto terzi {c['nome']}: conteggio degli stampati non salvato: {r.get('error')}")
                in_attesa |= {n for n, _ in pronti}
                pronti = []
            elif r.get('contati'):
                righe.append(f"conto terzi {c['nome']}: {r.get('contati')} file stampati, {r.get('metri')} m nel conto terzi di oggi")
        for n, k in pronti:
            info = copie[k]
            if prova:
                righe.append(f"conto terzi {c['nome']}: conterei e sposterei su Drive {info['percorso']} in STAMPATO")
                continue
            try:
                tok = tok or token_google()
                drive_in_stampato(tok, info, cache)
                del copie[k]
                cambiate = True
                righe.append(f"conto terzi {c['nome']}: {info['percorso']} in STAMPATO su Drive")
            except Exception as e:
                in_attesa.add(n)
                righe.append(f"ERRORE conto terzi {c['nome']}: {info['percorso']} non spostato in STAMPATO su Drive: {e}")
        if pulizia:
            for n in nomi:
                if n in in_attesa:
                    continue
                if prova:
                    righe.append(f"conto terzi {c['nome']}: cancellerei {STAMPATO_NAS}/{n}")
                    continue
                try:
                    os.remove(os.path.join(st_dir, n))
                    righe.append(f"conto terzi {c['nome']}: cancellato {STAMPATO_NAS}/{n}")
                except OSError as e:
                    righe.append(f"ERRORE conto terzi {c['nome']}: {STAMPATO_NAS}/{n} non cancellato: {e.strerror}")
    if cambiate:
        salva_copie(copie)
    if pulizia and not prova:
        stato['ct_pulito'] = oggi
    return righe


# ── Ordini nuovi con DTF: file dalla cartella del cliente a 1. Stampare ──

def cartelle_clienti(dati_root):
    """(nome, percorso) delle cartelle cliente: DATI/Clienti/<iniziale>/<cliente> e DATI/CrossFit/<box>."""
    out = []
    clienti = os.path.join(dati_root, 'Clienti')
    if os.path.isdir(clienti):
        for lettera in os.listdir(clienti):
            pl = os.path.join(clienti, lettera)
            if len(lettera) <= 2 and os.path.isdir(pl):
                out += [(n, os.path.join(pl, n)) for n in os.listdir(pl) if not salta(n) and os.path.isdir(os.path.join(pl, n))]
    box = os.path.join(dati_root, 'CrossFit')
    if os.path.isdir(box):
        out += [(n, os.path.join(box, n)) for n in os.listdir(box) if not salta(n) and os.path.isdir(os.path.join(box, n))]
    return out


def trova_cliente(o, cartelle):
    """Cartella del cliente dell'ordine: nome uguale (cliente, poi ordine), altrimenti una sola molto simile."""
    nomi = [n for n in (o.get('cliente'), o.get('nome')) if n]
    for nome in nomi:
        k = core(nome)
        uguali = [p for n, p in cartelle if len(k) >= 3 and core(n) == k]
        if len(uguali) == 1:
            return uguali[0]
    for nome in nomi:
        k = core(nome)
        # il più corto deve coprire almeno due terzi del più lungo ("Padel" non è "Padel Hero")
        simili = [p for n, p in cartelle if len(k) >= 4 and len(core(n)) >= 4 and (core(n) in k or k in core(n))
                  and min(len(k), len(core(n))) * 3 >= max(len(k), len(core(n))) * 2]
        if len(simili) == 1:
            return simili[0]
    return None


def _cartella_dtf_tiff(cartella):
    """<cartella>/dtf/tiff (va bene anche "01-dtf", "tif"); None se non c'è."""
    for d in sorted(os.listdir(cartella)):
        pd = os.path.join(cartella, d)
        if os.path.isdir(pd) and re.search(r'dtf', d, re.I) and not SALTA_DIR.search(d):
            for t in sorted(os.listdir(pd)):
                pt = os.path.join(pd, t)
                if os.path.isdir(pt) and re.fullmatch(r'tiff?', t.strip(), re.I):
                    return pt
    return None


def _lavorazione(anno, descr):
    """Sottocartella dell'anno che corrisponde alla descrizione dell'ordine (es. "Torino Challenge"), o None."""
    if not (descr and descr.strip()) or not os.path.isdir(anno):
        return None
    sotto = [(d, os.path.join(anno, d)) for d in os.listdir(anno)
             if os.path.isdir(os.path.join(anno, d)) and not salta(d) and not re.search(r'dtf', d, re.I) and not SALTA_DIR.search(d)]
    k = core(descr)
    uguali = [p for d, p in sotto if core(d) == k]
    simili = [p for d, p in sotto if len(k) >= 4 and len(core(d)) >= 4 and (core(d) in k or k in core(d))
              and min(len(k), len(core(d))) * 3 >= max(len(k), len(core(d))) * 2]
    scelta = uguali if len(uguali) == 1 else simili if len(simili) == 1 else []
    return scelta[0] if scelta else None


def cartella_archivio(o, cartelle, dati_root, sorgente=None):
    """Dove salvare sul NAS i file pronti (TIF creati, file rinominati), con lo schema delle cartelle cliente:
    <cliente>/<anno>/[<lavorazione>]/dtf/tiff. In ordine: la cartella da cui l'automazione ha preso i file
    dell'ordine; la cartella del cliente che c'è già (con la sua dtf/tiff se esiste); se il cliente non c'è,
    Clienti/<iniziale>/<cliente> o CrossFit/<box>. Ritorna {percorso (da DATI), esiste, cliente}."""
    anno = str(datetime.now().year)
    descr = (o.get('descr') or '').strip()
    if sorgente and os.path.isdir(os.path.join(dati_root, sorgente)):
        return {'percorso': sorgente, 'esiste': True, 'cliente': True}
    cli = trova_cliente(o, cartelle)
    if cli:
        base = os.path.join(cli, anno)
        lav = _lavorazione(base, descr)
        if lav:
            base = lav
        elif descr:
            base = os.path.join(base, descr.replace('/', '-'))
        p = (_cartella_dtf_tiff(base) if os.path.isdir(base) else None) or os.path.join(base, 'dtf', 'tiff')
    else:
        nome = re.sub(r'\s+', ' ', (o.get('cliente') or o.get('nome') or '').replace('/', '-')).strip()
        if not nome:
            return None
        if 'crossfit' in tokens(nome):   # box: CrossFit/<nome senza "crossfit">
            box = ' '.join(w for w in nome.split() if tokens(w) != ['crossfit']) or nome
            radice = os.path.join(dati_root, 'CrossFit', box.title() if box.isupper() else box)
        else:
            nome = nome.title() if nome.isupper() else nome
            radice = os.path.join(dati_root, 'Clienti', nome[0].upper(), nome)
        p = os.path.join(radice, anno, *([descr.replace('/', '-')] if descr else []), 'dtf', 'tiff')
    return {'percorso': os.path.relpath(p, dati_root), 'esiste': os.path.isdir(p), 'cliente': bool(cli)}


def file_dtf_cliente(cartella, descr=None):
    """Schema delle cartelle (deciso 2026-11-19):
         <cliente>/<anno>/dtf/tiff/                → ordine senza descrizione
         <cliente>/<anno>/<lavorazione>/dtf/tiff/  → ordine con descrizione = <lavorazione>
    Anno corrente; solo i file direttamente in tiff (pronti da stampare). Se la descrizione non
    corrisponde a nessuna sottocartella si usa <anno>/dtf/tiff. Ritorna (file, cartella usata)."""
    anno = os.path.join(cartella, str(datetime.now().year))
    if not os.path.isdir(anno):
        return [], None
    tiff = None
    lav = _lavorazione(anno, descr)
    if lav:
        tiff = _cartella_dtf_tiff(lav)
    tiff = tiff or _cartella_dtf_tiff(anno)
    if not tiff:
        return [], None
    files = [os.path.join(tiff, n) for n in sorted(os.listdir(tiff))
             if not salta(n) and EXT.search(n) and os.path.isfile(os.path.join(tiff, n))]
    return files, tiff


def nome_con_pz(nome, pz):
    """Nome del file in 1. Stampare: "<nome>-<pz>pz"; se il nome ha già i pezzi, li sostituisce."""
    if not pz or pz < 1:
        return nome
    if parse_pz(nome)[1]:
        return re.sub(r'(\d+)(\s*pz)', lambda m: f'{pz}{m.group(2)}', nome, count=1, flags=re.I)
    radice, ext = os.path.splitext(nome)
    return f'{radice}-{pz}pz{ext}'


def copia_ordine(cartella_nas, dati_root, nome_ordine, files):
    """files: [{src (relativo a DATI), pz}] → 1. Stampare/<NOME ORDINE>. Ritorna la cartella."""
    dest = os.path.join(cartella_nas, nome_ordine.replace('/', '-').strip())
    os.makedirs(dest, exist_ok=True)
    for f in files:
        src = os.path.normpath(os.path.join(dati_root, f['src']))
        if not src.startswith(dati_root + os.sep):   # solo file dentro DATI
            raise ValueError(f"percorso non valido: {f['src']}")
        fin = os.path.join(dest, nome_con_pz(os.path.basename(src), int(f.get('pz') or 0)))
        if not os.path.exists(fin):
            shutil.copyfile(src, fin + '.part')
            os.replace(fin + '.part', fin)
    return dest


def prepara_ordini(cfg, dati, cartella_nas, prova, stato):
    """Ordini nuovi con DTF. In modalità 'prova' (default) salva solo una PROPOSTA da riscontrare
    in DTF interno e copia le proposte approvate; in 'automatica' copia subito.
    Il modo lo cambia una persona (app_settings dtf_prepara_modo), mai lo script."""
    modo = dati.get('prepara_modo') or 'prova'
    da, approvati = dati.get('da_preparare') or [], dati.get('approvati') or []
    if not da and not approvati:
        return
    dati_root = os.path.normpath(os.path.join(cartella_nas, '..', '..', '..'))

    def registra(o, esito, dest=None, sorgente=None, n=0, proposta=None):
        if not prova:
            rpc(cfg, 'tc_dtf_preparato', {'p_chiave': cfg['chiave'], 'p_order': o['id'], 'p_esito': esito, 'p_cartella': dest,
                                          'p_sorgente': sorgente, 'p_files': n, 'p_proposta': proposta})

    # Proposte approvate in DTF interno: si copiano i file scelti (con i pezzi corretti)
    for o in approvati:
        if prova:
            print(f"  ordine {o['nome']}: copierei i {len(o['files'] or [])} file approvati")
            continue
        try:
            dest = copia_ordine(cartella_nas, dati_root, o['nome'], o['files'] or [])
            registra(o, 'copiato', dest, None, len(o['files'] or []))
            print(f"  ordine {o['nome']}: {len(o['files'] or [])} file approvati copiati")
        except Exception as e:
            print(f"  ordine {o['nome']}: file approvati non copiati: {e}", file=sys.stderr)

    if not da:
        return
    cartelle = cartelle_clienti(dati_root)
    avvisati = stato.setdefault('prepara_avvisi', {})
    for o in da:
        # Cartella già in 1. Stampare (messa a mano): non si tocca
        def di_altri(n):
            oid = proprietario(n, [x for x in (dati.get('lista') or []) if not x.get('cartella')], dati.get('items') or {}, dati.get('preparati'))
            return oid is not None and oid != o['id']
        if any(os.path.isdir(os.path.join(cartella_nas, n)) and core(base(n)) == core(o['nome']) and not di_altri(n)
               for n in os.listdir(cartella_nas)):
            registra(o, 'gia_presente')
            continue
        cli = trova_cliente(o, cartelle)
        files, da_dove = file_dtf_cliente(cli, o.get('descr')) if cli else ([], None)
        if not files:
            motivo = 'cliente_non_trovato' if not cli else 'nessun_file'
            if avvisati.get(o['id']) != motivo:   # si riprova ogni giro (il file può arrivare dopo), avviso una volta
                print(f"  ordine {o['nome']}: {'cartella cliente non trovata' if not cli else 'nessun file in ' + os.path.relpath(cli, dati_root) + '/<anno>/…/dtf/tiff'}")
                avvisati[o['id']] = motivo
            continue
        capi = int(o.get('capi') or 0)
        # pezzi: quelli scritti nel nome del file dal grafico, altrimenti il totale capi dell'ordine
        def pz_di(f):
            n, scritti = parse_pz(os.path.basename(f))
            return n if scritti else capi
        proposta = [{'src': os.path.relpath(f, dati_root), 'nome': nome_con_pz(os.path.basename(f), pz_di(f)), 'pz': pz_di(f)} for f in files]
        sorgente = os.path.relpath(da_dove, dati_root)
        if modo == 'automatica':
            if prova:
                print(f"  ordine {o['nome']}: copierei {len(files)} file da {sorgente}")
                continue
            dest = copia_ordine(cartella_nas, dati_root, o['nome'], proposta)
            registra(o, 'copiato', dest, sorgente, len(files), proposta)
            print(f"  ordine {o['nome']}: {len(files)} file DTF copiati da {sorgente}")
        else:
            registra(o, 'proposta', None, sorgente, len(files), proposta)
            print(f"  ordine {o['nome']}: proposta di {len(files)} file da {sorgente}, da approvare in DTF interno")
        avvisati.pop(o['id'], None)


ORDINI_SITI = '1 - Ordini sito'   # unica cartella col numero davanti, insieme al conto terzi (K1)
NOMI_ORDINI_SITI = ('ordini sito', 'ordini siti')


def cartella_ordini_siti(cartella, prova):
    """La cartellina dei negozi in 1. Stampare (anche con un numero davanti); se manca la crea."""
    for n in os.listdir(cartella):
        if os.path.isdir(os.path.join(cartella, n)) and base(n).strip().lower() in NOMI_ORDINI_SITI:
            return os.path.join(cartella, n)
    p = os.path.join(cartella, ORDINI_SITI)
    if not prova:
        os.makedirs(p, exist_ok=True)
    return p


# Copie dei file dei negozi sul Mac mini: se il NAS non ha il file (o non risponde) si prende da qui
COPIE_LOCALI = {'DTF/1. Stampa/2. Bienjugado/': '/Users/Shared/Creative System/Bienjugado DTF/'}


def file_scorta(dati_root, rel):
    """Il file di una scorta: sul NAS (percorso dentro DATI), altrimenti nella copia sul Mac mini."""
    src = os.path.join(dati_root, rel)
    if os.path.isfile(src):
        return src
    for pref, locale in COPIE_LOCALI.items():
        if rel.startswith(pref) and os.path.isfile(os.path.join(locale, rel[len(pref):])):
            return os.path.join(locale, rel[len(pref):])
    return None


def copia_in(dest_dir, nome, src, nuovo):
    """Copia src in dest_dir/nome; nuovo=True non riusa un file già lì (aggiunge " (2)", " (3)"...)."""
    dest = os.path.join(dest_dir, nome)
    if os.path.exists(dest) and not nuovo:
        return dest   # già lì e non ancora stampato: basta quello
    radice, est = os.path.splitext(nome)
    n = 2
    while os.path.exists(dest):
        dest = os.path.join(dest_dir, f'{radice} ({n}){est}')
        n += 1
    tmp = dest + '.part'
    shutil.copyfile(src, tmp)
    os.rename(tmp, dest)
    return dest


def ristampa_stampe(cfg, cartella, prova, stato):
    """Scorte delle stampe dei negozi (Task → coda SCORTE, sql/stampe-scorte.sql): controlla che i file ci siano
    (NAS, percorso dentro DATI, o la copia sul Mac mini) e copia in "1 - Ordini sito":
    - le stampe scese alla soglia, una volta sola (il gestionale segna ristampa_at e lo azzera quando i pezzi
      tornano sopra la soglia);
    - le stampe "su richiesta" (bandierine): una copia per ogni pezzo ordinato che mancava (copie), che il
      gestionale rimette in scorta come stampato per quell'ordine."""
    d = rpc(cfg, 'tc_stampe_ristampa_dati', {'p_chiave': cfg['chiave']})
    if not d.get('success'):
        return [f"ERRORE scorte stampe: {d.get('error')}"]
    dati_root = os.path.normpath(os.path.join(cartella, '..', '..', '..'))
    controllati, caricati, coperti, righe = {}, [], {}, []
    for s in d.get('stampe') or []:
        rel = s['file'].strip().lstrip('/').replace('\\', '/')
        rel = re.sub(r'^(?:Volumes/)?DATI/', '', rel)   # anche se incollato con /Volumes/DATI davanti
        src = file_scorta(dati_root, rel)
        controllati[s['id']] = bool(src)
        copie = int(s.get('copie') or 0)
        if not src or not (s.get('da_caricare') or copie > 0):
            continue
        dest_dir = cartella_ordini_siti(cartella, prova)
        nome = re.sub(r'[\\/:*?"<>|]+', ' ', f"scorta {s['nome']} - {os.path.basename(src)}")
        if prova:
            righe.append(f"scorta (prova): {rel} → {os.path.basename(dest_dir)}/{nome}" + (f' x{copie}' if copie else ''))
            continue
        try:
            if copie > 0:
                for _ in range(copie):
                    copia_in(dest_dir, nome, src, True)
                coperti[s['id']] = copie
                righe.append(f'scorta mancante x{copie}: {rel} → {os.path.basename(dest_dir)}/{nome}')
            else:
                copia_in(dest_dir, nome, src, False)
                caricati.append(s['id'])
                righe.append(f'scorta sotto soglia: {rel} → {os.path.basename(dest_dir)}/{nome}')
        except OSError as e:
            righe.append(f'ERRORE scorta {rel}: {e.strerror}')
    if not prova and (caricati or coperti or controllati != stato.get('stampe_file')):
        r = rpc(cfg, 'tc_stampe_ristampa_salva', {'p_chiave': cfg['chiave'], 'p_caricati': caricati,
                                                  'p_controllati': controllati, 'p_coperti': coperti})
        if r.get('success'):
            stato['stampe_file'] = controllati
        else:
            righe.append(f"ERRORE scorte stampe non salvate: {r.get('error')}")
    return righe


def leggi_config():
    """config.json: url/anon/chiave, oppure "env" = file .env con CS_SUPABASE_URL, CS_ANON_KEY,
    CS_AUTOMAZIONE_KEY (sul Mac mini quello dello script del mattino: la chiave non si copia).
    Facoltativi: "cartella" (1. Stampare), "nas" (collegamento), "conto_terzi" (false = spento)."""
    with open(CONFIG) as f:
        cfg = json.load(f)
    if cfg.get('env'):
        env = {}
        with open(os.path.expanduser(cfg['env'])) as f:
            for riga in f:
                if '=' in riga and not riga.lstrip().startswith('#'):
                    k, v = riga.split('=', 1)
                    env[k.strip()] = v.strip().strip('"').strip("'")
        cfg.setdefault('url', env.get('CS_SUPABASE_URL'))
        cfg.setdefault('anon', env.get('CS_ANON_KEY'))
        cfg.setdefault('chiave', env.get('CS_AUTOMAZIONE_KEY'))
    return cfg


def monta_nas(nas):
    """Collega la condivisione del NAS per questo utente (es. ~/NAS/DATI) se non è già collegata.
    nas: { server, share, mount, credenziali } — credenziali = file con utente e password (600).
    Un collegamento solo (2026-12-18): dtf_cartella.py e bozze_nas.py partono insieme ogni 5 minuti e, trovato il NAS
    staccato, lo collegavano tutti e due (stessa cartella montata due volte). Ora chi collega tiene nas.lock e l'altro
    aspetta e riusa il collegamento; un collegamento rimasto ma che non risponde si stacca prima di rifarlo."""
    mount = os.path.expanduser(nas['mount'])
    if nas_vivo(mount):
        return
    os.makedirs(DIR_DATI, exist_ok=True)
    with open(os.path.join(DIR_DATI, 'nas.lock'), 'w') as blocco:
        fcntl.flock(blocco, fcntl.LOCK_EX)   # l'altro script, se sta collegando, finisce in pochi secondi
        if nas_vivo(mount):
            return
        if os.path.ismount(mount):   # collegato ma non risponde: si stacca, poi si ricollega
            subprocess.run(['/sbin/umount', '-f', mount], capture_output=True)
        os.makedirs(mount, exist_ok=True)
        with open(os.path.expanduser(nas['credenziali'])) as f:
            utente, _, password = f.read().partition('\n')
        url = f"//{urllib.parse.quote(utente.strip(), safe='')}:{urllib.parse.quote(password.strip(), safe='')}@{nas['server']}/{nas['share']}"
        r = subprocess.run(['/sbin/mount_smbfs', '-N', url, mount], capture_output=True, text=True)
        if r.returncode != 0:
            print('NAS non collegato:', (r.stderr or '').replace(password.strip(), '***').strip(), file=sys.stderr)
        else:   # quante volte si ricollega: se succede spesso, la causa è da cercare sul NAS
            print(datetime.now().isoformat(timespec='seconds'), 'NAS ricollegato', file=sys.stderr)


def turno_giri(attesa=240):
    """Un giro alla volta tra dtf_cartella.py e bozze_nas.py (Riccardo, 2026-12-18: mai insieme).
    Il cron li fa partire sfalsati (DTF ai minuti 0, 10, 20…, bozze ai 5, 15, 25…); se uno sta ancora lavorando
    l'altro aspetta fino a `attesa` secondi, poi salta e riprova al suo giro dopo. Torna il file da tenere aperto
    per tutto il giro, o None."""
    os.makedirs(DIR_DATI, exist_ok=True)
    blocco = open(os.path.join(DIR_DATI, 'giri.lock'), 'w')
    fine = time.time() + attesa
    while True:
        try:
            fcntl.flock(blocco, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return blocco
        except OSError:
            if time.time() >= fine:
                blocco.close()
                return None
            time.sleep(5)


def nas_vivo(mount):
    """Collegato e risponde (un collegamento caduto resta come cartella ma non si legge)."""
    if not os.path.ismount(mount):
        return False
    try:
        os.listdir(mount)
        return True
    except OSError:
        return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--prova', action='store_true')
    ap.add_argument('--cartella', default=CARTELLA)
    ap.add_argument('--conto-terzi-ora', action='store_true',
                    help='conto terzi subito, anche fuori orario')
    a = ap.parse_args()

    cfg = leggi_config()

    # Un giro alla volta, anche rispetto alle bozze: se l'altro sta ancora lavorando si aspetta, poi si salta
    blocco = turno_giri()
    if blocco is None:
        print(datetime.now().isoformat(timespec='seconds'), 'giro saltato: il precedente lavora ancora', file=sys.stderr)
        return 0

    if cfg.get('nas'):
        monta_nas(cfg['nas'])
    if cfg.get('cartella') and a.cartella == CARTELLA:
        a.cartella = cfg['cartella']

    dati = rpc(cfg, 'tc_dtf_cartella_dati', {'p_chiave': cfg['chiave']})
    if not dati.get('success'):
        print('dati non letti:', dati.get('error'), file=sys.stderr)
        return 1
    lista = dati.get('lista') or []
    items_db = dati.get('items') or {}
    roll = float(dati.get('roll_cm') or 57)
    gap = float(dati.get('margin_cm') if dati.get('margin_cm') is not None else 0.5)

    if not os.path.isdir(a.cartella):
        return 0   # NAS non montato: si riprova al prossimo giro

    try:
        with open(STATO) as f:
            stato = json.load(f)
    except Exception:
        stato = {}

    # Conto terzi: dal Drive del cliente alla sua cartella in 1. Stampare (prima di leggere la cartella)
    try:
        if cfg.get('conto_terzi', True) or a.conto_terzi_ora:
            conto_terzi(cfg, roll, gap, a.prova, a.cartella, stato, a.conto_terzi_ora)
    except Exception as e:
        print('conto terzi:', e, file=sys.stderr)

    # Fatto dalla coda DTF-STAMPA: file stampati fuori da 1. Stampare (prima del conteggio del conto terzi)
    try:
        stampato_righe = sposta_stampati(dati.get('stampato_richieste'), a.cartella, dati.get('ct_clienti') or [], stato, a.prova)
    except Exception as e:
        stampato_righe = [f'ERRORE stampato: {e}']

    # Ristampe chieste da DTF → Stampati: file da 00-Stampato a Ristampare
    try:
        stampato_righe += ristampa_file(cfg, dati.get('ristampa_richieste'), a.cartella, roll, gap, stato, a.prova)
    except Exception as e:
        stampato_righe.append(f'ERRORE ristampa: {e}')

    # Conto terzi: <cliente>/stampato → STAMPATO su Drive; il venerdì dalle 23:30 si svuota
    try:
        ct_righe = ct_stampato(cfg, a.cartella, dati.get('ct_clienti') or [], a.prova, stato)
    except Exception as e:
        ct_righe = [f'ERRORE conto terzi stampato: {e}']
    ct_righe = stampato_righe + ct_righe

    # Ordini nuovi con DTF: file dalla cartella del cliente
    try:
        prepara_ordini(cfg, dati, a.cartella, a.prova, stato)
    except Exception as e:
        print('ordini da preparare:', e, file=sys.stderr)

    # File caricati dal gestionale (scheda "Carica DTF"): nella cartella cliente-descrizione, letti subito sotto
    try:
        for r in scarica_caricati(cfg, a.cartella, a.prova):
            print(' ', r)
    except Exception as e:
        print('DTF caricati:', e, file=sys.stderr)

    escluse = {c['nome'].strip().lower() for c in dati.get('ct_clienti') or []}

    # Numeri automatici davanti alle cartelle: si tolgono una volta sola
    rinominate, numeri_errori = [], []
    if not stato.get('numeri_tolti'):
        try:
            rinominate, numeri_errori = togli_numeri(a.cartella, a.prova)
            # si riprova al giro dopo solo per gli errori passeggeri (file aperto), non per i doppioni
            if not a.prova and all(e.endswith('esiste già') for e in numeri_errori):
                stato['numeri_tolti'] = True
        except Exception as e:
            numeri_errori.append(f'numeri cartelle: {e}')

    # File sciolti dello stesso ordine in una cartella
    sciolti_spostati, sciolti_errori = [], []
    try:
        sciolti_spostati, sciolti_errori = raggruppa_sciolti(a.cartella, a.prova, escluse)
    except Exception as e:
        sciolti_errori.append(f'file sciolti: {e}')

    # File con la colla nera (leggings, short, soft shell) nella cartella COLLA NERA
    colla_spostati, colla_errori = [], []
    try:
        colla_spostati, colla_errori = sposta_colla_nera(a.cartella, a.prova, escluse)
    except Exception as e:
        colla_errori.append(f'colla nera: {e}')

    # La lista ha gli ordini e, al loro posto, le cartelle senza ordine ({id: 'cartella:<nome>', cartella: true})
    pos = {o['id']: i for i, o in enumerate(lista)}
    ordini_lista = [o for o in lista if not o.get('cartella')]

    # Scorte delle stampe dei negozi scese alla soglia: il file va in "1 - Ordini sito" (letto subito sotto)
    try:
        scorte_righe = ristampa_stampe(cfg, a.cartella, a.prova, stato)
    except Exception as e:
        scorte_righe = [f'ERRORE scorte stampe: {e}']

    gruppi = gruppi_di(a.cartella)
    # PDF → TIF chiesti dal task "Creare il file TIF"
    tiff_righe = []
    try:
        tiff_righe, cambiato = genera_tiff(dati.get('tiff_richieste'), gruppi, stato, a.prova)
        if cambiato:
            gruppi = gruppi_di(a.cartella)
    except Exception as e:
        tiff_righe.append(f'ERRORE tiff: {e}')
    per_ordine, senza, ambigue = {}, [], []
    descr_rinominate, descr_errori = [], []   # cartelle abbinate con la descrizione: nome dell'ordine davanti
    misure = stato.get('misure') or {}   # cache delle misure dei file senza ordine: percorso → [size, mtime, metri]
    ct_clienti = dati.get('ct_clienti') or []
    for g in gruppi:
        # Cartella di un cliente conto terzi (es. "K1", copiata da Drive): in cima, niente task
        ct = next((c for c in ct_clienti if g.get('dir') and g['nome'].strip().lower() == c['nome'].strip().lower()), None)
        if ct:
            g.update({'ordine': None, 'ct': ct['id'], 'pos': pos.get('ct:' + ct['id'], -1)})
            continue
        # Ristampare (file ristampati da Stampati): riga sua, niente task "senza ordine"
        if g.get('dir') and RISTAMPA_DIR.match(g['nome']):
            g.update({'ordine': None, 'ristampa': True, 'pos': -1})
            continue
        # Lavorazione per i negozi: in cima a tutto, niente task "senza ordine"
        neg = negozio(g['nome'])
        if neg:
            g.update({'ordine': None, 'negozio': neg, 'pos': pos.get('negozio:' + g['nome'], -1)})
            continue
        o = abbina(g['nome'], ordini_lista)
        if o == 'ambiguo':   # ordini con lo stesso nome: decide chi ha già la cartella
            fc = core(g['nome'])
            pari = [x for x in ordini_lista if len(core(x.get('nome'))) >= 4 and (core(x.get('nome')) in fc or fc in core(x.get('nome')))]
            oid = proprietario(g.get('dir') or g['nome'], pari, items_db, dati.get('preparati'))
            o = next((x for x in ordini_lista if x['id'] == oid), 'ambiguo')
        if not o:   # nessun ordine con quel nome: la descrizione dell'ordine (CARMELO / DELFINO → "delfino")
            o = abbina_descr(g['nome'], ordini_lista)
            if o and o != 'ambiguo' and g.get('dir'):
                try:
                    r = rinomina_cartella(a.cartella, g, o['nome'], a.prova)
                    if r:
                        descr_rinominate.append(r)
                        print(f'  cartella rinominata: {r}')
                except OSError as e:
                    descr_errori.append(f"{g['dir']} → {nome_con_ordine(g['dir'], o['nome'])}: {e.strerror}")
        g['ordine'] = o['id'] if o and o != 'ambiguo' else None
        g['pos'] = pos[o['id']] if g['ordine'] else pos.get('cartella:' + g['nome'])
        if o == 'ambiguo':
            ambigue.append(g['nome'])
        elif not o:
            if g['files']:
                senza.append(g['nome'])
        elif g['files']:
            per_ordine.setdefault(o['id'], []).extend(g['files'])

    # COLLA NERA resta una riga sua nella coda (si stampa tutta insieme), ma i file spostati dagli ordini
    # restano anche sui loro ordini: il percorso segue il file e l'ordine non va in "controllare se stampato"
    # metriOrdini: metri di quei file per ordine, che il gestionale toglie dal totale (contati una volta sola)
    for g in gruppi:
        if g.get('dir') and not g['ordine'] and COLLA_DIR.fullmatch(g['nome'].strip()):
            g['metriOrdini'] = {}
            for fl in g['files']:
                st = os.stat(fl['abs'])
                oid, it = next(((o['id'], x) for o in ordini_lista for x in (items_db.get(o['id']) or [])
                                if stesso_file(fl, x, st)), (None, None))
                if oid:
                    per_ordine.setdefault(oid, []).append(fl)
                    g['metriOrdini'][oid] = round(g['metriOrdini'].get(oid, 0) + (it.get('metri') or 0), 2)

    # Metri delle cartelle senza ordine (per la coda DTF), riletti solo se il file cambia
    nuove_misure = {}
    for g in gruppi:
        if g['ordine'] or not g['files']:
            continue
        tot = 0
        for fl in g['files']:
            st = os.stat(fl['abs'])
            k, firma = chiave(fl['path']), [st.st_size, int(st.st_mtime * 1000)]
            m = misure.get(k)
            metri = m[2] if m and m[:2] == firma else descrivi(fl['abs'], fl['name'], roll, gap).get('metri')
            nuove_misure[k] = firma + [metri]
            tot += metri or 0
        g['metri'] = round(tot, 2)
    stato['misure'] = nuove_misure

    # File e metri sugli ordini
    ordini, aggiunti = [], 0
    for oid, files in per_ordine.items():
        items, n, cambiati = aggiorna_items(items_db.get(oid) or [], files, roll, gap)
        aggiunti += n
        if cambiati:
            ordini.append({'id': oid, 'items': items})
            nome = next(o['nome'] for o in lista if o['id'] == oid)
            print(f"  {nome}: {len(items)} file, {round(sum(x.get('metri') or 0 for x in items), 2)} m"
                  + (f', {n} nuovi' if n else ''))

    errori = list(numeri_errori) + list(sciolti_errori) + list(colla_errori) + descr_errori

    # Ordini che avevano la cartella (file con 'cartella') e ora non ce l'hanno più: controllare se stampati
    mancanti = [o['id'] for o in ordini_lista if o['id'] not in per_ordine
                and any(x.get('cartella') for x in (items_db.get(o['id']) or []))]
    cartelle = [{'nome': g['nome'], 'dir': g.get('dir'), 'ordine': g['ordine'], 'files': len(g['files']),
                 **({'ct': g['ct']} if g.get('ct') else {}),
                 **({'negozio': g['negozio']} if g.get('negozio') else {}),
                 **({'ristampa': True} if g.get('ristampa') else {}),
                 **({'metriOrdini': g['metriOrdini']} if g.get('metriOrdini') else {}),
                 **({'metri': g.get('metri', 0)} if not g['ordine'] else {})} for g in gruppi if g['files'] or g.get('dir')]
    # Dove salvare sul NAS i file pronti, per le cartelle con PDF o nomi da sistemare
    nomi = nomi_da_sistemare([g for g in gruppi if not g.get('negozio')], escluse)
    archivi = {}
    da_arch = {x['nome'] for x in nomi} | {g['nome'] for g in gruppi if pdf_senza_tif(g['files'])}
    if da_arch:
        try:
            dati_root = os.path.normpath(os.path.join(a.cartella, '..', '..', '..'))
            # elenco delle cartelle clienti riletto ogni 30 minuti (sul NAS ci vuole qualche secondo)
            cc = stato.get('clienti_dir') or {}
            if not cc.get('lista') or time.time() - (cc.get('at') or 0) > 1800:
                cc = {'at': time.time(), 'lista': cartelle_clienti(dati_root)}
                stato['clienti_dir'] = cc
            clienti_dir = [tuple(x) for x in cc['lista']]
            info = {o['id']: o for o in ordini_lista}
            for g in gruppi:
                # COLLA NERA no: ogni file è di un ordine diverso
                if g['nome'] in da_arch and not g.get('ct') and not g.get('negozio') and not COLLA_DIR.fullmatch(g['nome'].strip()):
                    o = info.get(g['ordine']) or {'nome': g['nome']}
                    o = {**o, 'cliente': (dati.get('clienti') or {}).get(g['ordine'] or '')}
                    archivi[g['nome']] = cartella_archivio(o, clienti_dir, dati_root, (dati.get('sorgenti') or {}).get(g['ordine'] or ''))
        except Exception as e:
            print('  percorso archivio:', e, file=sys.stderr)
    for x in nomi:
        if archivi.get(x['nome']):
            x['archivio'] = archivi[x['nome']]
    # PDF senza TIF per cartella (task "Creare il file TIF"), con l'errore dell'ultima conversione
    pdf = [{'nome': g['nome'], 'dir': g.get('dir'), 'files': [f['path'].split('/', 1)[-1] for f in ps],
            **({'errore': stato['tiff_errori'][g['nome']]} if (stato.get('tiff_errori') or {}).get(g['nome']) else {}),
            **({'archivio': archivi[g['nome']]} if archivi.get(g['nome']) else {})}
           for g in gruppi for ps in [pdf_senza_tif(g['files'])] if ps]
    esito = {'at': datetime.now(timezone.utc).isoformat(), 'abbinate': len(per_ordine), 'aggiunti': aggiunti,
             'collaNera': len(colla_spostati), 'raggruppati': len(sciolti_spostati), 'pdf': pdf,
             'nomi': nomi,
             'senzaOrdine': senza, 'ambigue': ambigue, 'rinominate': len(rinominate) + len(descr_rinominate),
             'errori': errori, 'cartelle': cartelle, 'mancanti': mancanti}
    try:
        esito['stampato'] = leggi_stampato(a.cartella)
    except Exception as e:
        print('  00-Stampato:', e, file=sys.stderr)
    for r in sciolti_spostati:
        print('  raggruppa', r)
    for r in tiff_righe + scorte_righe + ct_righe:
        print(' ', r)
    for r in colla_spostati:
        print('  colla nera', r)
    for r in rinominate:
        print('  rinomina', r)
    for e in errori:
        print('  ERRORE', e, file=sys.stderr)
    if a.prova:
        print(json.dumps({**esito, 'ordini_da_salvare': len(ordini)},
                         ensure_ascii=False, indent=1))
        return 0

    # Esito al gestionale solo se cambia qualcosa, o a ogni giro (ogni 10 minuti) per dire "sono attivo"
    # (ogni salvataggio ridisegna i gestionali aperti); 9 minuti perché i giri distano 10 minuti scarsi
    firma = json.dumps({k: v for k, v in esito.items() if k != 'at'}, sort_keys=True, ensure_ascii=False)
    ora = datetime.now(timezone.utc).timestamp()
    if ordini or firma != stato.get('firma') or ora - (stato.get('salvato') or 0) >= 540:
        r = rpc(cfg, 'tc_dtf_cartella_salva', {'p_chiave': cfg['chiave'], 'p_ordini': ordini, 'p_stato': esito})
        if not r.get('success'):
            print('non salvato:', r.get('error'), file=sys.stderr)
            return 1
        stato.update({'firma': firma, 'salvato': ora})
    os.makedirs(DIR_DATI, exist_ok=True)
    with open(STATO, 'w') as f:
        json.dump({k: v for k, v in stato.items() if k not in ('visti', 'richiesta')}, f)

    if rinominate or errori or aggiunti or colla_spostati or sciolti_spostati or tiff_righe or scorte_righe or ct_righe:   # registro del Centro di controllo solo quando cambia qualcosa
        try:
            ini = rpc(cfg, 'tc_automazione_inizio', {'p_chiave': cfg['chiave'], 'p_nome': 'dtf-cartella'})
            if ini.get('success'):
                righe = ([f'{aggiunti} file nuovi su {len(ordini)} ordini'] + [f'raggruppato: {r}' for r in sciolti_spostati]
                         + tiff_righe + scorte_righe + ct_righe + [f'colla nera: {r}' for r in colla_spostati]
                         + rinominate + [f'ERRORE {e}' for e in errori])
                rpc(cfg, 'tc_automazione_fine', {
                    'p_chiave': cfg['chiave'], 'p_id': ini['id'], 'p_stato': 'errore' if errori or any(r.startswith('ERRORE') for r in tiff_righe + scorte_righe + ct_righe) else 'ok',
                    'p_riepilogo': {'file_nuovi': aggiunti, 'colla_nera': len(colla_spostati), 'raggruppati': len(sciolti_spostati),
                                    'tiff': sum(1 for r in tiff_righe if not r.startswith('ERRORE')), 'rinominate': len(rinominate),
                                    'errori': len(errori)},
                    'p_output': '\n'.join(righe)})
        except Exception as e:
            print('registro non scritto:', e, file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
