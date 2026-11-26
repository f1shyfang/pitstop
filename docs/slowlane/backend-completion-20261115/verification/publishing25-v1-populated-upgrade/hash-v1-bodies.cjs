const fs=require('node:fs'),crypto=require('node:crypto'),{createRequire}=require('node:module');
const base='/home/micha/dev/fastlane-backend-acceptance-20261115/apps/web';
const ts=createRequire(base+'/package.json')('typescript');
const target=base+'/src/modules/publishing/infrastructure/pilot-publication.postgres.integration.test.ts';
const code=fs.readFileSync(target,'utf8');
function hashes(text){const file=ts.createSourceFile(target,text,ts.ScriptTarget.Latest,true),out={};function visit(n){if(ts.isCallExpression(n)&&n.expression.getText(file)==='it'&&ts.isStringLiteral(n.arguments[0])&&n.arguments[1])out[n.arguments[0].text]=crypto.createHash('sha256').update(n.arguments[1].getText(file)).digest('hex');ts.forEachChild(n,visit)}visit(file);return out}
const before=hashes(code),after=hashes(code.replace('h = await openResearchFixture(url, 22);','h = await openResearchFixture(url);'));
if(Object.keys(before).length!==17||JSON.stringify(before)!==JSON.stringify(after))throw new Error('original17_callback_bytes_changed');
console.log(JSON.stringify({sourceSha256:crypto.createHash('sha256').update(code).digest('hex'),original17Callbacks:before,bootstrapOnlyTransformationPreservesAll17CallbackHashes:true},null,2));
