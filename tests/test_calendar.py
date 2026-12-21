import csv
import re
import subprocess
import sys
from datetime import date, timedelta
import importlib.util
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('generate', ROOT / 'scripts/generate.py')
gen = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gen)

class CalendarTests(unittest.TestCase):
    def test_two_year_schedule(self):
        rows = [{'event_id': f'test-{i}@example.com', 'date': (gen.START + timedelta(weeks=i)).isoformat(), 'collection': 'Black bins' if i % 2 == 0 else 'Recycling'} for i in range(105)]
        self.assertEqual(len(rows), 105)
        self.assertEqual(rows[0]['date'], '2026-10-21')
        self.assertEqual(rows[-1]['date'], '2028-10-18')
        for i, row in enumerate(rows):
            self.assertEqual(date.fromisoformat(row['date']), gen.START + timedelta(weeks=i))
            self.assertEqual(row['collection'], 'Black bins' if i % 2 == 0 else 'Recycling')
        data = gen.calendar(rows, '20261017T000000Z')
        self.assertEqual(data.count(b'BEGIN:VEVENT\r\n'), 105)
        self.assertIn(b'DTSTART;VALUE=DATE:20261021\r\nDTEND;VALUE=DATE:20261022', data)
        self.assertNotIn(b'\n', data.replace(b'\r\n', b''))
        self.assertTrue(all(len(line) <= 75 for line in data.split(b'\r\n')))

    def test_published_csv(self):
        rows = gen.load_events(ROOT / 'collections.csv')
        data = gen.calendar(rows, '20261017T000000Z')
        self.assertEqual(data.count(b'BEGIN:VEVENT\r\n'), len(rows))
        self.assertEqual(len(rows), 105)
        for event in data.split(b'BEGIN:VEVENT\r\n')[1:]:
            self.assertEqual(event.count(b'BEGIN:VALARM\r\n'), 1)
            self.assertIn(b'ACTION:DISPLAY\r\nTRIGGER:-P1D\r\n', event)
            self.assertIn(b'END:VALARM\r\nEND:VEVENT', event)

    def test_exception_preserves_uid(self):
        rows = gen.load_events(ROOT / 'collections.csv')
        uid = rows[0]['event_id']
        rows[0]['date'] = '2026-10-22'
        data = gen.calendar(rows, '20261017T000000Z').decode()
        self.assertIn('UID:' + uid, data)
        self.assertIn('DTSTART;VALUE=DATE:20261022', data)

    def test_festive_changes_and_all_stable_ids(self):
        rows = gen.load_events(ROOT / 'collections.csv')
        by_id = {r['event_id']: r for r in rows}
        for i in range(105):
            day = gen.START + timedelta(weeks=i)
            uid = f'brookvale-{day:%Y%m%d}@patonar.github.io'
            expected = {'2026-12-30': '2026-12-31', '2027-01-06': '2027-01-07'}.get(day.isoformat(), day.isoformat())
            self.assertEqual(by_id[uid]['date'], expected)
            self.assertEqual(by_id[uid]['collection'], 'Black bins' if i % 2 == 0 else 'Recycling')

    def test_shell_assets_and_service_worker_match(self):
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run([sys.executable, str(ROOT / 'scripts/generate.py'), '--output', tmp], check=True, capture_output=True)
            output = Path(tmp)
            html = (output / 'index.html').read_text()
            worker = (output / 'sw.js').read_text()
            assets = [re.search(r'src="(app\.[a-f0-9]+\.js)"', html).group(1),
                      re.search(r'href="(style\.[a-f0-9]+\.css)"', html).group(1)]
            for name, original in zip(assets, ['app.js', 'style.css']):
                self.assertEqual((output / name).read_bytes(), (ROOT / 'web' / original).read_bytes())
                self.assertIn(f"'./{name}'", worker)
            self.assertIn('brookvale-' + assets[0].split('.')[1], worker)
            self.assertNotIn('__BUILD_ID__', worker)

    def test_duplicate_ids_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'bad.csv'
            path.write_text('event_id,date,collection\nx,2026-10-21,Black bins\nx,2026-10-28,Recycling\n')
            with self.assertRaisesRegex(ValueError, 'Duplicate'):
                gen.load_events(path)

if __name__ == '__main__':
    unittest.main()
