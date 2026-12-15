"""Calzini Bienjugado "Calzini Padel - <modello>" (Grid, Bolt, Madrid...) con "Stampa Nome": non sono su Customily,
il nome del cliente si scrive qui sulla base senza logo, come nel livello "Nome" di 3-all-custom.ai.

Nella libreria dei calzini (solo sul Mac in sede, non nel repository):
  bienjugado/senza-logo/<handle>.png        base 23x43 senza il logo nel posto del nome
  bienjugado/font/Compacta BT Italic.ttf
  bienjugado/con-nome/                      file composti

E togli_riga(): la riga bianca a metà del file Customily di "Chiquita" nero.
Python 3.9: niente sintassi 3.10+.
"""
import io
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFont

import libreria_calzini

LARGHEZZA_MM = 230
LUNGO_MAX = 99.7   # mm: i nomi lunghi si rimpiccioliscono, come nei Fun
BIANCO, NERO, ARANCIO = '#ffffff', '#1d1d1b', '#ff804e'
# handle: (colore, punti, centro x mm, centro y mm) dal file AI, confrontati con le foto del sito
MODELLI = {
    'calzini-pade-faber': (BIANCO, 106, 61.6, 320),
    'calzini-padel-faber': (BIANCO, 106, 61.6, 320),
    'calzini-pade-grid': (BIANCO, 106, 61.8, 320),
    'copia-del-calzini-pade-type': (BIANCO, 106, 60.8, 320),
    'calzini-pade-spot': (BIANCO, 106, 61, 320),
    'calzini-padel-all-court': (NERO, 106, 62.4, 320),
    'calzini-padel-bog': ('#ff7b00', 106, 61.6, 322.4),
    'calzini-padel-bolt': (ARANCIO, 106, 61.8, 322.4),
    'calzini-padel-kant': (BIANCO, 106, 60.8, 322.4),
    'copia-del-calzini-padel-leaf': ('#fe0088', 106, 61, 322.4),
    'calzini-padel-type': (BIANCO, 106, 62.4, 322.4),
    'calzini-padel-madrid': (BIANCO, 110, 60.5, 320.7),
    'calzini-padel-vigo': (BIANCO, 110, 60.8, 320),
    'calzini-padel-alicante': (BIANCO, 110, 59.4, 320.2),
    'calzini-padel-cascais': (BIANCO, 110, 59.3, 319.8),
}
CAMPO_NOME = 'testo da stampare'
CAMPO_SCELTA = 'stampa nome'


def nome_cliente(l):
    """Il nome da stampare, None se la riga non è un modello nostro col nome (o ha altri campi: si guarda a mano)."""
    if (l.get('product') or {}).get('handle') not in MODELLI:
        return None
    campi = {a['key'].strip().lower(): ' '.join((a.get('value') or '').split())
             for a in l.get('customAttributes') or [] if not a['key'].startswith('_')}
    campi = {k: v for k, v in campi.items() if v}
    if not campi.get(CAMPO_NOME) or set(campi) - {CAMPO_NOME, CAMPO_SCELTA}:
        return None
    return campi[CAMPO_NOME].upper()


def _manca(f, c):
    """Il font non ha la lettera: esce il rettangolo vuoto, o niente."""
    if c == ' ':
        return False
    m, vuoto = f.getmask(c), f.getmask('￿')
    return m.getbbox() is None or (m.size == vuoto.size and bytes(m) == bytes(vuoto))


def componi(l, cartella=None):
    """Il PNG 23x43 col nome. ValueError (col motivo) se non si può fare."""
    nome = nome_cliente(l)
    handle = l['product']['handle']
    cartella = Path(cartella or libreria_calzini.CARTELLA) / 'bienjugado'
    base, font = cartella / 'senza-logo' / f'{handle}.png', cartella / 'font' / 'Compacta BT Italic.ttf'
    for p in (base, font):
        if not p.is_file():
            raise ValueError(f'manca {p.name} nella libreria')
    colore, punti, cx, cy = MODELLI[handle]
    with Image.open(base) as im:
        im = im.convert('RGB')
    px = im.width / LARGHEZZA_MM
    f = ImageFont.truetype(str(font), round(punti / 72 * 25.4 * px))
    mancanti = sorted({c for c in nome if _manca(f, c)})
    if mancanti:
        raise ValueError(f"il font non ha {' '.join(mancanti)}")
    b = f.getbbox(nome)
    m = Image.new('L', (b[2] - b[0] + 40, b[3] - b[1] + 40), 0)
    ImageDraw.Draw(m).text((20 - b[0], 20 - b[1]), nome, font=f, fill=255)
    m = m.crop(m.getbbox())
    if m.width > LUNGO_MAX * px:
        s = LUNGO_MAX * px / m.width
        m = m.resize((round(m.width * s), round(m.height * s)), Image.LANCZOS)
    m = m.rotate(-90, expand=True)
    im.paste(colore, (int(cx * px - m.width / 2), int(cy * px - m.height / 2)), m)
    dest = cartella / 'con-nome' / f'{handle}__{libreria_calzini._slug(nome)}.png'
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix('.part')
    im.save(tmp, 'PNG', dpi=(300, 300), compress_level=1)
    tmp.replace(dest)
    return dest


def togli_riga(dati):
    """Toglie la riga chiara (meno di 2 mm) che attraversa tutto il calzino a metà altezza, se c'è: si copia il fondo
    che ha sopra. Solo se sopra e sotto il fondo è lo stesso e in tinta unita; altrimenti i byte tornano com'erano."""
    with Image.open(io.BytesIO(dati)) as im:
        im.load()
        dpi = im.info.get('dpi')
    w, h = im.size
    raggio = round(h * 3 / 430)
    su, giu = h // 2 - raggio, h // 2 + raggio
    fascia = im.convert('RGB').crop((5, su, w - 5, giu))
    fondo = fascia.getpixel((0, 0))
    tinta = Image.new('RGB', fascia.size, fondo)
    diff = ImageChops.difference(fascia, tinta)
    righe = [y for y in range(diff.height) if max(e[1] for e in diff.crop((0, y, diff.width, y + 1)).getextrema()) > 5]
    if not righe or righe[0] == 0 or righe[-1] == diff.height - 1 or (righe[-1] - righe[0] + 1) > h * 2 / 430:
        return dati
    # Una riga vera va da parte a parte: un disegno che passa di lì non si tocca
    centro = diff.crop((0, (righe[0] + righe[-1]) // 2, diff.width, (righe[0] + righe[-1]) // 2 + 1)).convert('L')
    if centro.getextrema()[0] <= 100:
        return dati
    im.paste(im.crop((0, su, w, su + 1)).resize((w, righe[-1] - righe[0] + 3)), (0, su + righe[0] - 1))
    out = io.BytesIO()
    im.save(out, 'PNG', compress_level=1, **({'dpi': dpi} if dpi else {}))
    return out.getvalue()
