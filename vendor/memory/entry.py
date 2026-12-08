"""Run the original SDK engine using the managed interpreter and caller config."""
import json
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8')
sys.stderr.reconfigure(encoding='utf-8')
sys.stdin.reconfigure(encoding='utf-8')
sys.path.insert(0, str(Path(__file__).resolve().parent))
from memory_addon.service import handle

request = json.loads(sys.stdin.read())
if request['op'] == 'inspect':
    import sqlite3
    from memory_addon.configuration import Config, digest
    config = Config(sys.argv[1])
    identity = request['identity']
    key = digest([identity['user_id'], identity['session_id'], identity['turn_id']])
    database = config.data_dir / 'memory_state.db'
    row = None
    if database.exists():
        with sqlite3.connect(database) as connection:
            row = connection.execute('SELECT phase,response FROM events WHERE event_key=?', (key,)).fetchone()
    response = {'ok': True, 'data': {'event_key': key, 'phase': row[0] if row else 'not_found',
        'settled': bool(row and row[0] == 'done'), 'receipt': json.loads(row[1]) if row and row[1] else None,
        'note': 'Original local SDK event lookup only. Missing event does not prove absence; no observation was replayed.'}}
else:
    response = handle(request, sys.argv[1])
print(json.dumps(response, ensure_ascii=False))
