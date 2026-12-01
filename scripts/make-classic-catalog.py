"""Build all playable normal monsters and supported spells from a CDB export.

Usage: python3 scripts/import-cdb.py cards.cdb /tmp/cards.json
       python3 scripts/make-classic-catalog.py /tmp/cards.json
"""
import json
from pathlib import Path
import sys
source=json.loads(Path(sys.argv[1]).read_text())
starter=[89631139,46986414,70781052,6368038,15025844,91152256,5053103,97590747,13039848,48305365,23771716,14898066]
spells=[84257639,19523799,66788016,53129443]
by_id={card['code']:card for card in source}
# All normal monsters can use the Classic combat rules without card-specific scripts.
chosen=list(starter)+[card['code'] for card in source if card['type']==17 and card['code'] not in starter and card['attack']>=0 and card['defense']>=0 and 1<=card['level']<=12 and card['code']>0]
attrs={1:'EARTH',2:'WATER',4:'FIRE',8:'WIND',16:'LIGHT',32:'DARK',64:'DIVINE'}
output=[]
for code in chosen+spells:
    card=by_id[code]
    spell=code in spells
    output.append({'id':code,'name':card['name'],'type':'Spell Card' if spell else 'Normal Monster',
        'desc':card['desc'],'atk':None if spell else card['attack'],'def':None if spell else card['defense'],
        'level':None if spell else card['level'],'attribute':None if spell else attrs.get(card['attribute'],'UNKNOWN'),
        'race':None if spell else str(card['race']),
        'card_images':[{'image_url':f'https://images.ygoprodeck.com/images/cards_small/{code}.jpg'}]})
Path('cards-data.json').write_text(json.dumps(output,ensure_ascii=False,separators=(',',':')),encoding='utf-8')
print(f'{len(output)} real cards ({len(chosen)} normal monsters, {len(spells)} supported spells)')
