import {mkdir,copyFile,writeFile,access} from 'node:fs/promises';
import {MONSTERS,SPELLS} from './duel-core.js';
await mkdir('dist/cards',{recursive:true});
await mkdir('dist/shared',{recursive:true});
await mkdir('dist/transports',{recursive:true});
for(const f of ['index.html','src.js','engine.js','duel-core.js','duel-app.js','deck.js','catalog.js','catalog-data.json','style.css','duel.css','card-back.svg','card-back.webp','hero-duelist.webp','avatar-hero.webp','avatar-rival.webp','shared/contracts.js','shared/types.d.ts','transports/game-transport.js','transports/local-bot-adapter.js'])await copyFile(f,`dist/${f}`);
await copyFile('46986414.jpg','dist/46986414.jpg');
const ids=[...MONSTERS,...Object.keys(SPELLS).map(Number)];
async function get(url){for(let i=0;i<3;i++){try{const r=await fetch(url,{signal:AbortSignal.timeout(45000)});if(!r.ok)throw Error(`${r.status} ${url}`);return r}catch(e){if(String(e).startsWith('Error: 404 ')||i===2)throw e;await new Promise(resolve=>setTimeout(resolve,1500))}}}
let data;try{await access('cards-data.json');data=JSON.parse(await (await import('node:fs/promises')).readFile('cards-data.json','utf8'))}catch{data=(await (await get(`https://db.ygoprodeck.com/api/v7/cardinfo.php?id=${ids.join(',')}`)).json()).data}
for(const id of ids)if(!data.find(c=>c.id===id))throw Error(`Missing starter card ${id}`);
// Some records in the upstream database have no matching published artwork.
// Include only cards whose real image is available, so the catalog never shows a broken card.
const available=[];
for(let i=0;i<data.length;i+=10){
  const batch=await Promise.all(data.slice(i,i+10).map(async c=>{
    try{
      const r=await get(c.card_images[0].image_url);
      await writeFile(`dist/cards/${c.id}.jpg`,new Uint8Array(await r.arrayBuffer()));
      return c;
    }catch(e){
      if(String(e).startsWith('Error: 404 ')){console.warn(`Artwork unavailable for ${c.id}: ${c.name}`);return null;}
      throw e;
    }
  }));
  available.push(...batch.filter(Boolean));
}
for(const id of ids)if(!available.find(c=>c.id===id))throw Error(`Missing starter artwork ${id}`);
if(available.length<200)throw Error(`Only ${available.length} cards have real artwork; expected at least 200`);
await writeFile('dist/cards-data.json',JSON.stringify(available));
console.log(`Built duel with ${available.length} real cards and self-hosted artworks.`);
