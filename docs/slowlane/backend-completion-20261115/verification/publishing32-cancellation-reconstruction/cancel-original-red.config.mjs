import {readFileSync} from 'node:fs';
import config from './native.config.mjs';
const original=readFileSync(new URL('./cancellation-backup-c7850ef8.ts.txt',import.meta.url),'utf8');
export default {...config,plugins:[{name:'controlled-original-cancel-producer',enforce:'pre',transform(code,id){if(id.endsWith('/publishing/infrastructure/pilot-publication-cancellation.ts')){const name='export async function releaseUnusedPilotPost(';return {code:code.slice(0,code.indexOf(name))+original.slice(original.indexOf(name)),map:null};}}}]};
