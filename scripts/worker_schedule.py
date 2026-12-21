from generate import load_events, ROOT
import json
(ROOT / 'worker/collections.json').write_text(json.dumps(load_events(ROOT / 'collections.csv')), encoding='utf-8')
