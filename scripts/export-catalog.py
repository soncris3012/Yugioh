"""Export all Project Ignis cards.cdb records for the browser catalog.

Usage: python3 scripts/export-catalog.py /path/to/cards.cdb
"""
import json
import sqlite3
import sys
from pathlib import Path

db = Path(sys.argv[1])
con = sqlite3.connect(db.resolve().as_uri() + '?mode=ro', uri=True)
types = [(1, 'Monster'), (2, 'Spell'), (4, 'Trap'), (16, 'Normal'), (32, 'Effect'), (64, 'Fusion'), (128, 'Ritual'), (512, 'Spirit'), (1024, 'Union'), (2048, 'Gemini'), (4096, 'Tuner'), (8192, 'Synchro'), (16384, 'Token'), (65536, 'Quick-Play'), (131072, 'Continuous'), (262144, 'Equip'), (524288, 'Field'), (1048576, 'Counter'), (2097152, 'Flip'), (4194304, 'Toon'), (8388608, 'Xyz'), (16777216, 'Pendulum'), (67108864, 'Link')]
attrs = {1: 'EARTH', 2: 'WATER', 4: 'FIRE', 8: 'WIND', 16: 'LIGHT', 32: 'DARK', 64: 'DIVINE'}
rows = con.execute('SELECT d.id,t.name,t.desc,d.type,d.level,d.attribute,d.race,d.atk,d.def FROM datas d JOIN texts t ON t.id=d.id ORDER BY d.id').fetchall()
cards = []
for id, name, desc, flags, packed_level, attr, race, atk, defense in rows:
    if id <= 0 or not name:
        continue
    kind = ' / '.join(label for bit, label in types if flags & bit)
    cards.append({'id': id, 'name': name, 'desc': desc or '', 'type': kind,
                  'level': packed_level & 255, 'attribute': attrs.get(attr, ''),
                  'race': str(race), 'atk': atk if flags & 1 else None,
                  'def': defense if flags & 1 and not flags & 67108864 else None})
Path('catalog-data.json').write_text(json.dumps(cards, ensure_ascii=False, separators=(',', ':')), encoding='utf8')
print(f'Exported {len(cards)} cards')
