"""Conservative evidence gates shared by all memory types."""
import re

from .configuration import digest

VERSION = 3
TYPES = {"global_preference", "conditional_preference", "project_fact", "historical_fact"}
LONG_TERM = re.compile(r"以后|今后|长期|默认|一贯|始终|每次|一直|通常|习惯|always|by default|from now on|long.term|usually", re.I)
PREFERENCE = re.compile(r"偏好|喜欢|习惯|更倾向|prefer|I like|usually|always", re.I)
TEMPORARY = re.compile(r"仅这次|仅本次|只这次|只在本次|这次请|这篇|本文|本轮|临时|this time|this article|this turn", re.I)
UNCERTAIN = re.compile(r'可能|也许|大概|或许|暂时|试试|maybe|might|perhaps|probably|temporarily', re.I)


def remember_messages(db, request):
    identity = request['identity']
    for message in request['messages']:
        if message['role'] != 'user':
            continue
        record_id = digest([identity['user_id'], identity['session_id'], identity['turn_id'], message['id']])
        db.execute('INSERT OR IGNORE INTO observation_messages VALUES (?,?,?,?,?,?,?,?)', (
            record_id, identity['user_id'], identity.get('project_id'), identity['session_id'],
            identity['turn_id'], message['id'], message['content'], request.get('_received_at', '')))
    db.commit()


def evidence_history(db, identity, limit=60):
    rows = db.execute('''SELECT * FROM observation_messages WHERE owner=?
        AND (project_id IS NULL OR project_id=?) ORDER BY rowid DESC LIMIT ?''',
        (identity['user_id'], identity.get('project_id'), limit)).fetchall()
    return [dict(row) for row in reversed(rows)]


def gate(item, request, history, minimum):
    if item['action'] not in {'activate', 'unresolved'}:
        return
    def reject(reason):
        item['action'] = 'reject'
        item['policy_reason'] = reason
    if item.get('memory_type') not in TYPES:
        reject('missing_memory_type')
        return
    if item.get('durable') is not True or item.get('user_confirmed') is not True:
        reject('not_confirmed_durable')
        return
    support = item.get('support', [])
    records = {r['record_id']: r for r in history}
    current = {m['id']: m for m in request['messages'] if m['role'] == 'user'}
    verified = []
    for proof in support:
        if not isinstance(proof, dict):
            reject('invalid_support')
            return
        record = records.get(proof.get('record_id'))
        quote = proof.get('quote')
        if not record or not isinstance(quote, str) or len(quote.strip()) < 4 or quote not in record['content']:
            reject('unverified_quote')
            return
        verified.append(record)
    identity = request['identity']
    if not verified or not any(r['session_id'] == identity['session_id'] and r['turn_id'] == identity['turn_id']
        and r['message_id'] in item['evidence_ids'] and r['message_id'] in current for r in verified):
        reject('missing_current_user_support')
        return
    kind = item['memory_type']
    preference = kind in {'global_preference', 'conditional_preference'}
    if preference:
        if re.search(r'已移除|已忘记|不再保留|删除.*偏好|忘记.*偏好|removed.*preference|forgotten.*preference', item.get('text', ''), re.I):
            reject('forget_operation_is_not_a_preference')
            return
        if item['scope_ref'] != 'personal' or not item.get('slot'):
            reject('preference_requires_personal_slot')
            return
        basis = item.get('retention_basis')
        if basis == 'explicit_long_term':
            current_quotes = [p['quote'] for p, r in zip(support, verified)
                if r['session_id'] == identity['session_id'] and r['turn_id'] == identity['turn_id']]
            if not any(LONG_TERM.search(q) and not TEMPORARY.search(q) and not UNCERTAIN.search(q) for q in current_quotes):
                reject('no_explicit_long_term_wording')
                return
        elif basis == 'repeated_tendency':
            qualifying = [(p, r) for p, r in zip(support, verified)
                if PREFERENCE.search(p['quote']) and not TEMPORARY.search(p['quote']) and not UNCERTAIN.search(p['quote'])]
            distinct_turns = {(r['session_id'], r['turn_id']) for _, r in qualifying}
            distinct_inputs = {r['content'].strip() for _, r in qualifying}
            if min(len(distinct_turns), len(distinct_inputs)) < minimum or len({r['session_id'] for _, r in qualifying}) < 2:
                reject('insufficient_independent_preference_evidence')
                return
        else:
            reject('preference_basis_not_allowed')
            return
    elif kind == 'project_fact':
        if not item['scope_ref'].startswith('project:') or item.get('retention_basis') != 'confirmed_fact':
            reject('project_fact_requires_project_and_confirmation')
            return
    elif item.get('slot') or item.get('retention_basis') not in {'explicit_remember', 'confirmed_fact'}:
        reject('historical_fact_not_profile')
        return
    item['support'] = [{**proof, 'session_id': r['session_id'], 'turn_id': r['turn_id'],
        'message_id': r['message_id']} for proof, r in zip(support, verified)]
    item['policy_version'] = VERSION


def loading_mode(fact):
    return {'global_preference': 'always', 'conditional_preference': 'conditional'}.get(fact.get('memory_type'), 'retrieval')
