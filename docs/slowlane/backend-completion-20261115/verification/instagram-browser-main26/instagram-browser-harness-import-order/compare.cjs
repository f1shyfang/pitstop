const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=process.cwd(),out=__dirname;
const ts=require(path.join(root,'apps/web/node_modules/typescript'));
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
 const bindings=[];for(const declaration of imports){const clause=declaration.importClause;if(!clause)continue;const module=declaration.moduleSpecifier.text;if(clause.name)bindings.push({module,type:'default',local:clause.name.text});if(clause.namedBindings){const b=clause.namedBindings;if(ts.isNamespaceImport(b))bindings.push({module,type:'namespace',local:b.name.text});else for(const e of b.elements)bindings.push({module,type:'named',imported:e.propertyName?.text??e.name.text,local:e.name.text});}}
 return {body:file.statements.filter(n=>!ts.isImportDeclaration(n)).map(node),imports:bindings.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),sideEffects:imports.filter(n=>!n.importClause).map(n=>n.moduleSpecifier.text)};
}

const inputs=JSON.parse(fs.readFileSync(path.join(out,'inputs.json')));const entries=[];
for(const p of inputs.paths){let before=fs.readFileSync(path.join(out,'before',p),'utf8');const after=fs.readFileSync(path.join(root,p),'utf8');const original=before;
if(p.endsWith('/controlled-meta.mjs')){const old='new Headers(init.headers).forEach((value, key) => headers.set(key, value));';const replacement='new Headers(init.headers).forEach((value, key) => { headers.set(key, value); });';if(!before.includes(old))throw Error('known callback missing');before=before.replace(old,replacement);}
const equal=JSON.stringify(normalize(before,p))===JSON.stringify(normalize(after,p));if(!equal)throw Error(p);entries.push({path:p,beforeSha256:crypto.createHash('sha256').update(original).digest('hex'),afterSha256:crypto.createHash('sha256').update(after).digest('hex'),changed:original!==after,equalAfterDeclaredNormalization:equal});}
fs.writeFileSync(path.join(out,'comparison.json'),JSON.stringify({scope:'Post-browser mechanical import ordering plus one Headers.forEach callback block; Headers.set returns undefined and forEach ignores callback return. Normalized emitted executable AST, import binding sets, and ordered side-effect imports match after this declared single replacement. Does not claim browser rerun on changed bytes.',entries},null,2)+'\n');process.stdout.write(JSON.stringify({checked:entries.length,changed:entries.filter(x=>x.changed).length,equal:true})+'\n');
