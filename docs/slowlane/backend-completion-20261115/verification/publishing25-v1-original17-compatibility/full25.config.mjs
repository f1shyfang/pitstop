import {readFileSync} from 'node:fs';
const base='/home/micha/dev/fastlane-backend-acceptance-20261115/apps/web';
const target=base+'/src/modules/publishing/infrastructure/pilot-publication.postgres.integration.test.ts';
const journal=JSON.parse(readFileSync(base+'/drizzle/meta/_journal.json','utf8'));
if(journal.entries.length!==25||journal.entries.at(-1).tag!=='0032_provider_aware_publication_v2')throw new Error('actual25_journal_required');
export default {root:base,resolve:{alias:{'@':base+'/src','server-only':base+'/src/test/server-only.ts'}},plugins:[{name:'unchanged-original17-full25-bootstrap-only',enforce:'pre',transform(code,id){if(id.split('?')[0]!==target)return;const anchor='h = await openResearchFixture(url, 22);';if(code.split(anchor).length!==2)throw new Error('original_bootstrap_anchor_changed');return code.replace(anchor,'h = await openResearchFixture(url);');}}],test:{environment:'node',maxWorkers:1,include:['src/modules/publishing/infrastructure/pilot-publication.postgres.integration.test.ts'],testTimeout:15000,hookTimeout:120000}};
