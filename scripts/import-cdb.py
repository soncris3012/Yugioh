"""Convert a local EDOPro SQLite database into lossless browser/core JSON.
Usage: python3 scripts/import-cdb.py /path/cards.cdb /path/output.json
"""
import json
import sqlite3
import sys
from pathlib import Path

source, destination = map(Path, sys.argv[1:3])
connection = sqlite3.connect(source.resolve().as_uri() + '?mode=ro', uri=True)
connection.row_factory = sqlite3.Row
cards = []
for row in connection.execute('SELECT datas.*, texts.name, texts.desc FROM datas JOIN texts ON datas.id=texts.id ORDER BY datas.id'):
    d = dict(row)
    packed_sets = d['setcode'] & ((1 << 64) - 1)
    level = d['level'] & 0xffffffff
    is_link = bool(d['type'] & 0x4000000)
    cards.append({
        'code': d['id'], 'alias': d['alias'],
        'setcodes': [(packed_sets >> offset) & 0xffff for offset in range(0, 64, 16) if (packed_sets >> offset) & 0xffff],
        'type': d['type'], 'level': level & 0xff,
        'attribute': d['attribute'], 'race': str(d['race']),
        'attack': d['atk'], 'defense': 0 if is_link else d['def'],
        'lscale': (level >> 24) & 0xff, 'rscale': (level >> 16) & 0xff,
        'link_marker': d['def'] if is_link else 0,
        'name': d['name'], 'desc': d['desc'], 'ot': d['ot'],
    })
if not cards:
    raise ValueError('Database contains no joined card records')
destination.parent.mkdir(parents=True, exist_ok=True)
destination.write_text(json.dumps(cards, ensure_ascii=False, separators=(',', ':')), encoding='utf8')
print(f'Exported {len(cards)} cards to {destination}')
