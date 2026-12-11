from pathlib import Path
import json,hashlib
web=Path('/Users/mf/.codex/worktrees/existing-account-workflow-20261211/fastlane-proj/apps/web')
folder=Path('/tmp/w04-routing-history35-20261211')
h=lambda b:hashlib.sha256(b).hexdigest()
jraw=(web/'drizzle/meta/_journal.json').read_bytes();journal=json.loads(jraw)
p=folder/'prefix-summary.json';summary=json.loads(p.read_text());assert summary['journalSha256']==h(jraw)
assert len(summary['prefixes'])==len(journal['entries'])==35
for i,(prefix,entry) in enumerate(zip(summary['prefixes'],journal['entries'])):
 assert prefix['index']==entry['idx']==i and prefix['tag']==entry['tag']
 assert prefix['status']=='representable-prefix-parity'
 assert prefix['failedStatements']==prefix['semanticDifferences']==0
 assert prefix['nativeTables']==prefix['storedModelTables']
 report=json.loads((folder/prefix['report']).read_text())
 assert report['index']==i and report['tag']==entry['tag'] and report['status']=='representable-prefix-parity'
 assert not report['failures'] and not report['semanticDifferences']
 sql=(web/'drizzle'/f"{entry['tag']}.sql").read_bytes();snap=(web/'drizzle/meta'/f'{i:04d}_snapshot.json').read_bytes();stored=(folder/f'{i:04d}-stored-snapshot.json').read_bytes()
 assert h(sql)==prefix['sourceSha256']==report['sourceSha256']
 assert h(snap)==h(stored)==prefix['snapshotSha256']==prefix['originalSnapshotSha256']==report['snapshotSha256']==report['originalSnapshotSha256']
 assert len(report['applied'])==i+1
 for row,prior in zip(report['applied'],journal['entries'][:i+1]):assert str(row['created_at'])==str(prior['when'])
summary['status']='all-registered-prefixes-native-parity'
summary['summaryQualification']='Computed only after all35 raw native prefix reports, table counts, source hashes, journal hash, stored snapshot hashes and applied-ledger timestamps passed; raw prefix-summary.json retained. Namespace-projected migration hashes remain in individual reports.'
(folder/'all-prefixes-verified.json').write_text(json.dumps(summary,indent=2)+'\n')
print('Verified all35 native historical prefix reports and immutable inputs')
