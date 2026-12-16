const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root='/home/micha/dev/fastlane-backend-acceptance-20261115';
const out='/home/micha/.cache/slowlane-backend-acceptance-20261116/evidence/instagram-runtime-main-adoption-01';
const ts=require(path.join(root,'apps/web/node_modules/typescript'));
const manifest=JSON.parse(fs.readFileSync(path.join(out,'source-adoption.json'),'utf8'));
function normalize(text,filename){
 const emitted=ts.transpileModule(text,{fileName:filename,compilerOptions:{target:ts.ScriptTarget.ESNext,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX,removeComments:true,verbatimModuleSyntax:true}}).outputText;
 const file=ts.createSourceFile(filename+'.js',emitted,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 function node(n){
  if(ts.isParenthesizedExpression(n))return node(n.expression);
  const fields={kind:ts.SyntaxKind[n.kind]};
  if(ts.isIdentifier(n))fields.text=String(n.escapedText);
  else if(typeof n.text==='string')fields.text=n.text;
  if(typeof n.rawText==='string')fields.rawText=n.rawText;
  const children=[];ts.forEachChild(n,c=>{children.push(node(c));});
  if(n.kind===ts.SyntaxKind.NamedImports||n.kind===ts.SyntaxKind.NamedExports)children.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if(children.length)fields.children=children;return fields;
 }
 const imports=file.statements.filter(ts.isImportDeclaration);
 return {body:file.statements.filter(n=>!ts.isImportDeclaration(n)).map(node),imports:imports.map(node).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),sideEffects:imports.filter(n=>!n.importClause).map(n=>n.moduleSpecifier.text)};
}
const mismatches=[],entries=[];
for(const item of manifest.files){
 const before=fs.readFileSync(path.join(out,'exact-proposal-before-format',item.path),'utf8');const after=fs.readFileSync(path.join(root,item.path),'utf8');
 const a=normalize(before,item.path),b=normalize(after,item.path);const equal=JSON.stringify(a)===JSON.stringify(b);
 if(!equal)mismatches.push({path:item.path,body:JSON.stringify(a.body)===JSON.stringify(b.body),imports:JSON.stringify(a.imports)===JSON.stringify(b.imports),sideEffects:JSON.stringify(a.sideEffects)===JSON.stringify(b.sideEffects)});
 entries.push({path:item.path,before:crypto.createHash('sha256').update(before).digest('hex'),after:crypto.createHash('sha256').update(after).digest('hex'),runtimeBodyAndBindingSetUnchanged:equal});
}
const receipt={scope:'TypeScript actual ESNext emitted AST; normalize harmless parentheses/named-import order; compare runtime body, full import binding set, and ordered side-effect imports. This is a mechanical comparison, not native or whole-behavior proof.',entries,mismatches};fs.writeFileSync(path.join(out,'format-runtime-ast-comparison.json'),JSON.stringify(receipt,null,2)+'\n');console.log(JSON.stringify({files:entries.length,mismatches}));if(mismatches.length)process.exitCode=1;
