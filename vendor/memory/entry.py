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
    import portalocker
    from memory_addon.configuration import Config, digest
    config = Config(sys.argv[1])
    identity = request['identity']
    key = digest([identity['user_id'], identity['session_id'], identity['turn_id']])
    database = config.data_dir / 'memory_state.db'
    data = {'event_key': key, 'phase': 'not_found', 'settled': False,
            'execution_ended': False, 'formal_effects': 'unknown', 'receipt': None}
    if database.exists():
        try:
            # The same component lock excludes a live SDK writer. Do not infer
            # nonoccurrence from an empty query or inspect a changing event.
            with portalocker.Lock(str(config.data_dir / 'component.lock'), timeout=0):
                with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as connection:
                    row = connection.execute('SELECT phase,response FROM events WHERE event_key=?', (key,)).fetchone()
                if row:
                    data.update(phase=row[0], execution_ended=True, settled=row[0] == 'done',
                                receipt=json.loads(row[1]) if row[1] else None)
                    # Engine.observe persists 'planned' before apply_plan can
                    # write formal vectors/facts. Earlier phases can only have
                    # extraction candidates and model usage, never active facts.
                    if row[0] in {'received', 'extracted'}:
                        data['formal_effects'] = 'not_committed'
                    elif row[0] == 'done':
                        data['formal_effects'] = 'settled'
        except portalocker.exceptions.LockException:
            data['phase'] = 'busy'
    data['note'] = 'Original event lookup under the SDK writer lock. No model or observation was replayed. Extraction candidates and model usage are not active memory; missing/planned events do not prove nonoccurrence.'
    response = {'ok': True, 'data': data}
else:
    response = handle(request, sys.argv[1])
print(json.dumps(response, ensure_ascii=False))
