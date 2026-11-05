"""Pure validator checks only. Never invokes lifecycle/SQL/process functions."""
import copy
import importlib.util
from pathlib import Path
import sys
import unittest

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
spec = importlib.util.spec_from_file_location('session_lifecycle_pure', HERE / 'identity-session-lifecycle.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
ACTORS = [{'userId': 'a', 'actorId': 'aa', 'email': 'a+clerk_test@example.com'}, {'userId': 'b', 'actorId': 'bb', 'email': 'b+clerk_test@example.com'}]

def proof():
    zeros = ['identity_workspaces', 'identity_memberships', 'identity_workspace_preferences', 'identity_member_preferences', 'identity_operations', 'identity_audit_events', 'billing_pilot_grants', 'billing_pilot_actor_slots']
    counters = ['observerLosses', 'unsupportedTargetsSeen', 'workersSeen', 'workersClosed', 'dedicatedTargetsSeen', 'dedicatedTargetsClosed', 'livePageWorkers', 'liveServiceWorkers', 'liveDedicatedTargets', 'liveSharedServiceTargets', 'liveIframeTargets']
    return {'status': 'verified-while-stopped', 'revision': 'pin', 'actors': ACTORS,
            'freeze': {'pages': 2, 'contexts': 2, 'page': 'about:blank', 'dedicatedWorkers': 0, 'serviceWorkers': 0},
            'surfaceObserver': dict.fromkeys(counters, 0) | {'protocol': 'owned-dedicated-workers-v1', 'startedBeforeNavigation': True, 'discoveryHealthy': True, 'inventoryMatch': True},
            'requests': [{'origin': 'http://owned', 'method': 'POST', 'path': '/api/identity/bootstrap', 'validEmptyBody': True, 'state': 'settled', 'status': 200, 'surface': 'signup-A', 'transport': 'finished'}],
            'authEffects': [{'state': 'known'}],
            'database': {'actors': [{'id': a['actorId'], 'clerk_user_id': a['userId'], 'email': a['email']} for a in ACTORS], 'preferences': [{'user_id': a['actorId'], 'selected_workspace_id': None, 'version': 1} for a in ACTORS], 'counts': dict.fromkeys(zeros, 0)}}

class PureChecks(unittest.TestCase):
    def test_good(self):
        module.validate_proof(proof(), {'revision': 'pin', 'url': 'http://owned'})

    def test_exact_local_auth_requires_finished_observation(self):
        for path in ('/sign-in/client-trust', '/__clerk/v1/client'):
            p = proof()
            entry = {'origin': 'http://owned', 'method': 'POST', 'path': path, 'validEmptyBody': False, 'state': 'settled', 'status': 200, 'transport': 'finished', 'surface': 'signup-A'}
            p['requests'].append(entry)
            module.validate_proof(p, {'revision':'pin','url':'http://owned'})
            for change in ({'transport':'awaiting-finish'}, {'status':500}, {'state':'unobserved','status':None}, {'method':'DELETE'}, {'path':path+'/other'}, {'surface':'unowned'}):
                invalid = copy.deepcopy(p)
                invalid['requests'][-1].update(change)
                with self.assertRaises((AssertionError, KeyError)):
                    module.validate_proof(invalid, {'revision':'pin','url':'http://owned'})

    def test_negatives(self):
        variants = [
            lambda p: p.update(revision='other'),
            lambda p: p['freeze'].update(contexts=1),
            lambda p: p['surfaceObserver'].update(discoveryHealthy=False),
            lambda p: p['surfaceObserver'].update(observerLosses=1),
            lambda p: p['surfaceObserver'].update(unsupportedTargetsSeen=1),
            lambda p: p['surfaceObserver'].update(workersSeen=1),
            lambda p: p['surfaceObserver'].update(livePageWorkers=1),
            lambda p: p['surfaceObserver'].update(inventoryMatch=False),
            lambda p: p['requests'][0].update(state='unknown', status=500),
            lambda p: p['requests'][0].update(validEmptyBody=False),
            lambda p: p['requests'][0].update(origin='external-auth', path='auth-request', state='unobserved', status=None, transport='awaiting-finish'),
            lambda p: p['authEffects'][0].update(state='pending'),
            lambda p: p['database']['actors'][0].update(clerk_user_id='b'),
            lambda p: p['database']['counts'].update(identity_workspaces=1),
            lambda p: p['database']['counts'].update(billing_pilot_grants=1),
            lambda p: p['database']['preferences'][0].update(selected_workspace_id='foreign'),
        ]
        for change in variants:
            p=copy.deepcopy(proof());change(p)
            with self.assertRaises((AssertionError, KeyError)):
                module.validate_proof(p, {'revision':'pin','url':'http://owned'})

class ProtectChecks(unittest.TestCase):
    def candidate(self):
        p = proof()
        cid = '1-' + 'a'*26 + '-' + 'b'*26
        instance = 'ins_synthetic'
        p['protectConfiguration'] = {'protocol':'owned-clerk-protect-v1','frontendOrigin':'https://owned.clerk.accounts.dev','publishableKeySha256':'a'*64,'instanceId':instance,'loader':{'target':'head','type':'script','attributes':{'src':'https://cdn.protect.clerk.com/'+instance+'/c/{cid}/bootstrap.js?v={sdkver}','type':'module'}}}
        p['protectLoaders'] = [{'surface':'signup-A','cid':cid,'sdkVersion':'6.40.0','externalOrigin':'https://cdn.protect.clerk.com','externalPathSha256':module.digest(('/'+instance+'/c/'+cid+'/bootstrap.js').encode()),'status':200,'transport':'finished'}]
        p['requests'].append({'surface':'signup-A','origin':'external-auth','path':'auth-request','method':'POST','foreignOriginMatched':False,'validEmptyBody':False,'protect':{'protocol':'owned-clerk-protect-report-v1','cid':cid,'scheme':'https:','port':'','hasCredentials':False,'hasQuery':False,'hasFragment':False},'endpointCategory':'owned-clerk-protect-report','externalOrigin':'https://'+cid+'-p.client.protect.clerk.com','externalPathSha256':module.digest(('/'+instance+'/c/'+cid+'/probe').encode()),'status':204,'state':'settled','transport':'finished'})
        return p

    def test_bound_report(self):
        module.validate_proof(self.candidate(), {'revision':'pin','url':'http://owned'})

    def test_forged_binding_and_failed_transport(self):
        changes = [
            lambda p:p['protectConfiguration'].update(instanceId='ins_other'),
            lambda p:p['protectConfiguration']['loader']['attributes'].update(type='classic'),
            lambda p:p['protectConfiguration'].update(frontendOrigin='https://foreign.example'),
            lambda p:p['requests'][-1]['protect'].update(cid='1-'+'c'*26+'-'+'d'*26),
            lambda p:p['requests'][-1]['protect'].update(hasQuery=True),
            lambda p:p['requests'][-1]['protect'].update(hasCredentials=True),
            lambda p:p['requests'][-1]['protect'].update(hasFragment=True),
            lambda p:p['requests'][-1]['protect'].update(port='444'),
            lambda p:p['requests'][-1]['protect'].update(scheme='http:'),
            lambda p:p['requests'][-1].update(externalPathSha256='a'*64),
            lambda p:p['requests'][-1].update(externalOrigin='https://foreign.example'),
            lambda p:p['requests'][-1].update(status=403),
            lambda p:p['requests'][-1].update(status=None),
            lambda p:p['requests'][-1].update(transport='awaiting-finish'),
            lambda p:p['requests'][-1].update(transport='failed'),
            lambda p:p['requests'][-1].update(method='DELETE'),
            lambda p:p['protectLoaders'][0].update(surface='second-B'),
            lambda p:p['protectLoaders'][0].update(status=403),
            lambda p:p['protectLoaders'][0].update(externalPathSha256='a'*64),
            lambda p:p['protectLoaders'][0].update(transport='failed'),
            lambda p:p['authEffects'][0].update(state='pending'),
        ]
        for edit in changes:
            p=self.candidate();edit(p)
            with self.assertRaises((AssertionError, KeyError)):
                module.validate_proof(p, {'revision':'pin','url':'http://owned'})

if __name__ == '__main__':
    unittest.main()
