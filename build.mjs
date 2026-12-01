import {mkdir,copyFile,writeFile,access} from 'node:fs/promises';
import {MONSTERS,SPELLS} from './duel-core.js';
await mkdir('dist/cards',{recursive:true});
for(const f of ['index.html','src.js','engine.js','duel-core.js','duel-app.js','deck.js','style.css','duel.css','card-back.svg'])await copyFile(f,`dist/${f}`);
await copyFile('46986414.jpg','dist/46986414.jpg');
const ids=[...MONSTERS,...Object.keys(SPELLS).map(Number)];
async function get(url){for(let i=0;i<3;i++){try{const r=await fetch(url,{signal:AbortSignal.timeout(45000)});if(!r.ok)throw Error(`${r.status} ${url}`);return r}catch(e){if(i===2)throw e;await new Promise(resolve=>setTimeout(resolve,1500))}}}
let data;try{await access('cards-data.json');data=JSON.parse(await (await import('node:fs/promises')).readFile('cards-data.json','utf8'))}catch{data=(await (await get(`https://db.ygoprodeck.com/api/v7/cardinfo.php?id=${ids.join(',')}`)).json()).data}
for(const id of ids)if(!data.find(c=>c.id===id))throw Error(`Missing starter card ${id}`);
await writeFile('dist/cards-data.json',JSON.stringify(data));
// Download each starter artwork once per deployment; browsers use our own static hosting.
for(let i=0;i<data.length;i+=10){await Promise.all(data.slice(i,i+10).map(async c=>{const r=await get(c.card_images[0].image_url);await writeFile(`dist/cards/${c.id}.jpg`,new Uint8Array(await r.arrayBuffer()))}));}
console.log(`Built duel with ${data.length} real cards and self-hosted artworks.`);
