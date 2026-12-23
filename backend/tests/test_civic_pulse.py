from types import SimpleNamespace
from concurrent.futures import ThreadPoolExecutor
import time
import pytest
from fastapi.testclient import TestClient
from app import main
from app.providers import civic
from app.providers.hazards import HazardService


@pytest.fixture
def api(tmp_path, monkeypatch):
    store = HazardService(str(tmp_path / 'hazards.json'))
    now = [time.time()]
    async def offline(*args):
        return None
    monkeypatch.setattr(main, 'get_weather', offline)
    monkeypatch.setattr(main, 'hazards_svc', store)
    monkeypatch.setattr(main.safety, 'hazards', store)
    monkeypatch.setattr(civic, 'time', SimpleNamespace(time=lambda: now[0]))
    monkeypatch.setattr(main, '_civic_join', main.RateLimiter(3, 3600, 'test_join'))
    monkeypatch.setattr(main, '_civic_write', main.RateLimiter(12, 60, 'test_write'))
    return TestClient(main.app), now


def enroll(c):
    token = c.post('/api/hazards/participant').json()['token']
    return {'Authorization': 'Bearer ' + token}


def draft(c, now, text):
    result = c.post('/api/assist/turn', json=dict(text=text, gps=[19, 72], journey={},
                    location_timestamp=now[0]*1000, location_accuracy_m=8))
    assert result.status_code == 200, result.text
    return result.json()['civic']


def test_voice_to_route(api, tmp_path):
    c, now = api
    a, b = enroll(c), enroll(c)
    geometry = dict(geometry=[[19, 71.995], [19, 72.005]])
    def score():
        return c.post('/api/safety-score', json=geometry).json()
    report = draft(c, now, "There's a huge pothole here.")
    assert report['severity'] == 'high'
    assert not main.hazards_svc.user_hazards()
    baseline = score()
    assert c.post('/api/hazards', json=report).status_code == 401
    h = c.post('/api/hazards', headers=a, json=report).json()
    assert h['status'] == 'unverified' and 'reporter' not in h
    assert c.post('/api/hazards', headers=a, json=report).json()['confirmations'] == 0
    vote = draft(c, now, 'Confirm this pothole')
    url = '/api/hazards/' + vote.pop('id') + '/vote'
    for _ in range(2):
        updated = c.post(url, headers=b, json=vote).json()
        assert updated['confirmations'] == 1 and updated['status'] == 'corroborated'
        assert updated['confidence'] > h['confidence']
    assert c.post('/api/hazards', headers=b, json=dict(report, lat=19.0001)).json()['id'] == h['id']
    assert len(HazardService(str(tmp_path / 'hazards.json')).user_hazards()) == 1
    summary = c.get('/api/civic/summary').text
    assert 'pothole' in summary and h['id'] not in summary and report['description'] not in summary
    changed = score()
    assert changed['overall_score'] < baseline['overall_score']
    assert 'Civic Pulse' in str(changed['segments'])
    now[0] += civic.lifetime('pothole') / 2
    assert main.hazards_svc.user_hazards()[0].confidence < updated['confidence']
    now[0] += civic.lifetime('pothole')
    assert c.post('/api/hazards/corridor', json=geometry).json() == []
    assert score()['overall_score'] == baseline['overall_score']


def test_errors_and_resolution(api):
    c, now = api
    a, b, d = [enroll(c) for _ in range(3)]
    assert c.post('/api/hazards/participant').status_code == 429
    assert not c.post('/api/assist/turn', json={'text':'This road is waterlogged', 'journey':{}}).json().get('civic')
    report = draft(c, now, 'This road is waterlogged')
    for change in [dict(lat=100), dict(accuracy_m=500), dict(location_timestamp=1)]:
        assert c.post('/api/hazards', headers=a, json={**report, **change}).status_code == 422
    c.post('/api/hazards', headers=a, json=report).raise_for_status()
    vote = draft(c, now, 'Dispute this hazard')
    url = '/api/hazards/' + vote.pop('id') + '/vote'
    assert c.post(url, headers=b, json=dict(vote, lon=73)).status_code == 422
    assert c.post(url, headers=b, json=vote).json()['disputes'] == 1
    assert c.post(url, headers=d, json=vote).json()['status'] == 'resolved'
    assert not main.hazards_svc.user_hazards()


def test_categories(api):
    for phrase, category in [("The streetlights aren't working", 'poor_lighting'),
                             ('This road is damaged', 'poor_road'), ('Traffic signal failure', 'signal_failure'),
                             ('Report an obstruction', 'road_blockage'), ('Report an accident', 'accident')]:
        assert draft(*api, phrase)['type'] == category


def test_unavailable_store_and_fatigue(api, tmp_path, monkeypatch):
    c, now = api
    response = c.post('/api/assist/turn', json={'text': 'Suggest a less demanding route',
                       'journey': {'fatigue': {'state': 'HIGH_CONCERN'}}})
    assert 'rest' in response.json()['reply'] and not response.json()['proposal']
    a = enroll(c)
    report = draft(c, now, 'Deep pothole in the left lane')
    assert 'left lane' in report['description']
    monkeypatch.setattr(main.hazards_svc.civic, 'path', tmp_path / 'missing' / 'db')
    assert c.post('/api/hazards', headers=a, json=report).status_code == 503


def test_photo_sharing(api):
    from io import BytesIO
    from PIL import Image

    c, now = api
    a, b = enroll(c), enroll(c)
    content = BytesIO()
    exif = Image.Exif()
    exif[270] = 'private metadata'
    Image.new('RGB', (1800, 900), 'blue').save(content, format='JPEG', exif=exif)
    photo = ('photos', ('road.jpg', content.getvalue(), 'image/jpeg'))
    data = dict(type='pothole', severity='medium', lat=19, lon=72, description='Left lane damaged')
    url = '/api/hazards/photos'
    assert c.post(url, data=data, files=[photo]).status_code == 401
    assert c.post(url, data=data, headers=a, files=[photo]*4).status_code == 422
    assert c.post(url, data=data, headers=a, files=[('photos', ('bad.jpg', b'bad', 'image/jpeg'))]).status_code == 422
    assert not main.hazards_svc.user_hazards()
    first = c.post(url, headers=a, data=data, files=[photo])
    assert first.status_code == 201, first.text
    for _ in range(2):
        result = c.post('/api/hazards', json=dict(data, description='Water collecting'), headers=b)
        assert result.json()['id'] == first.json()['id']
    rows = c.get('/api/hazards?lat=19&lon=72&community_only=true').json()
    assert len(rows) == 1 and rows[0]['description'] == data['description']
    obs = rows[0]['observations']
    assert len(obs) == 2 and obs[1]['description'] == 'Water collecting'
    image_url = url + '/' + obs[0]['photos'][0]
    image = c.get(image_url)
    assert image.headers['content-type'] == 'image/jpeg'
    with Image.open(BytesIO(image.content)) as cleaned:
        assert not cleaned.getexif() and cleaned.width == 1600
    now[0] += civic.lifetime('pothole') + 1
    assert c.get(image_url).status_code == 200


def test_vote_can_change_and_evidence_stays_on_report(api, tmp_path):
    c, now = api
    owner, voter, contributor = [enroll(c) for _ in range(3)]
    report = draft(c, now, 'Deep pothole in the left lane')
    hazard = c.post('/api/hazards', headers=owner, json=report).json()
    vote = draft(c, now, 'Confirm this pothole')
    vote['id'] = hazard['id']
    assert c.post('/api/hazards/' + hazard['id'] + '/vote', headers=owner, json=vote).status_code == 403
    vote['lat'] += 0.001
    url = '/api/hazards/' + hazard['id'] + '/vote'

    confirmed = c.post(url, headers=voter, json=vote).json()
    assert confirmed['confirmations'] == 1
    vote['action'] = 'dispute'
    disputed = c.post(url, headers=voter, json=vote).json()
    assert disputed['confirmations'] == 0
    assert disputed['disputes'] == 1
    assert disputed['status'] == 'disputed'

    evidence = c.post('/api/hazards/' + hazard['id'] + '/evidence', headers=contributor,
        data={'description': 'Water collects beside the pothole', 'lat': report['lat'],
              'lon': report['lon'], 'accuracy_m': 8,
              'location_timestamp': now[0] * 1000})
    assert evidence.status_code == 200, evidence.text
    updates = evidence.json()['observations']
    assert updates[-1]['description'] == 'Water collects beside the pothole'
    restored = HazardService(str(tmp_path / 'hazards.json')).user_hazards()
    assert len(restored) == 1
    assert restored[0].id == hazard['id']
    assert restored[0].disputes == 1 and restored[0].status == 'disputed'


def test_concurrent_duplicate_reports_share_one_hazard(api, tmp_path):
    c, _ = api
    actors = [enroll(c) for _ in range(2)]
    report = dict(type='pothole', severity='high', lat=19, lon=72, description='Road surface damaged')
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda auth: c.post('/api/hazards', headers=auth, json=report), actors))
    assert all(response.status_code == 201 for response in responses)
    assert responses[0].json()['id'] == responses[1].json()['id']
    assert len(HazardService(str(tmp_path / 'hazards.json')).user_hazards()) == 1


def test_road_segment_matching_avoids_nearby_parallel_road(api):
    c, _ = api
    actor = enroll(c)
    base = dict(type='pothole', severity='medium', description='Damaged surface')
    first = c.post('/api/hazards', headers=actor,
        json={**base, 'lat': 19, 'lon': 72, 'road_segment_id': 'Central Road'}).json()
    same_road = c.post('/api/hazards', headers=enroll(c),
        json={**base, 'lat': 19.001, 'lon': 72, 'road_segment_id': 'central road'}).json()
    parallel = c.post('/api/hazards', headers=enroll(c),
        json={**base, 'lat': 19.001, 'lon': 72, 'road_segment_id': 'Parallel Road'}).json()
    assert same_road['id'] == first['id']
    assert parallel['id'] != first['id']
